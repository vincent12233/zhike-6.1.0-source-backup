// Request just the group directory over the dedicated linked device's socket.
// Baileys correlates the reply to this IQ request and decodes its binary nodes.
export async function readDedicatedGroups(session) {
  if (session?.purpose !== 'group-monitor' || !session.accountId || !session.socket?.user?.id) {
    throw new Error('A connected dedicated account is required');
  }
  const { accountId, socket } = session;
  const login = socket.user.id;
  const started = performance.now();
  const trace = (phase, details = {}) => session.onPacket?.({ phase, elapsedMs: Math.round(performance.now() - started), ...details });
  trace('requested');
  let reply;
  try {
    reply = await socket.query({
    tag: 'iq',
    attrs: { type: 'get', to: '@g.us', xmlns: 'w:g2' },
    content: [{ tag: 'participating', attrs: {}, content: [] }],
    });
  } catch (error) {
    trace('request-failed');
    throw error;
  }
  if (session.accountId !== accountId || session.socket !== socket || socket.user?.id !== login
      || session.purpose !== 'group-monitor') throw new Error('Account changed during discovery');
  trace('received');
  const lists = Array.isArray(reply?.content) ? reply.content.filter(n => n.tag === 'groups') : [];
  if (reply?.tag !== 'iq' || reply.attrs?.type !== 'result' || lists.length !== 1) {
    trace('invalid');
    throw new Error('Missing group directory response');
  }
  const items = lists[0].content ?? [];
  if (!Array.isArray(items)) {
    trace('invalid');
    throw new Error('Invalid group directory response');
  }
  let invalid = 0, duplicates = 0;
  const groups = new Map();
  for (const item of items) {
    if (item?.tag !== 'group') continue;
    const id = item.attrs?.id;
    if (typeof id !== 'string' || !/^\d{5,20}(?:-\d{1,20})?(?:@g\.us)?$/.test(id)) { invalid++; continue; }
    const jid = id.endsWith('@g.us') ? id : id + '@g.us';
    if (groups.has(jid)) duplicates++;
    groups.set(jid, { accountId, groupJid: jid, name: String(item.attrs.subject ?? '').trim() });
  }
  trace('decoded', { groups: groups.size, invalid, duplicates });
  return [...groups.values()];
}

// One watcher per dedicated login. A missing row is an observation, not proof of departure.
export function watchDedicatedGroups(session, onDirectory, onError, intervalMs = 60000) {
  const { socket, accountId } = session;
  const login = socket?.user?.id;
  if (!login || !accountId || session.purpose !== 'group-monitor') throw new Error('Dedicated login required');
  const known = new Map();
  let stopped = false;
  let pending = false;
  let running = false;
  const current = () => !stopped && session.socket === socket && socket.user?.id === login
    && session.accountId === accountId && session.purpose === 'group-monitor';
  async function refresh() {
    if (!current()) return stop();
    if (running) { pending = true; return; }
    running = true;
    try {
      do {
        pending = false;
        const rows = await readDedicatedGroups(session);
        if (!current()) return stop();
        const visible = new Set(rows.map(row => row.groupJid));
        for (const [id, previous] of known) {
          if (!visible.has(id)) known.set(id, { ...previous, observed: false });
        }
        for (const row of rows) {
          known.set(row.groupJid, { ...row, name: row.name || known.get(row.groupJid)?.name || '', observed: true });
        }
        onDirectory(Array.from(known.values(), row => ({ ...row })));
      } while (pending && current());
    } catch (error) {
      if (current()) onError(error);
    } finally {
      running = false;
    }
  }
  const events = ['groups.upsert', 'groups.update', 'group-participants.update'];
  const timer = setInterval(refresh, intervalMs);
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const event of events) socket.ev.off(event, refresh);
  }
  for (const event of events) socket.ev.on(event, refresh);
  void refresh();
  return stop;
}
// A LID is an opaque identity. Only an explicit, unambiguous participant
// mapping in this group's response can associate it with a phone number.
export function memberDisplayName(value) {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  if (!name || name.length > 120 || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)
    || /^[+\d\s().-]+$/u.test(name) || /@(lid|s\.whatsapp\.net|c\.us)$/i.test(name)) return '';
  return name;
}
export function recognizeParticipants(groupJid, metadata, contactName = () => '') {
  if (metadata?.id !== groupJid || !Array.isArray(metadata.participants)) {
    throw new Error('未收到当前群组的成员列表');
  }
  function identity(value) {
    const match = /^(\d{1,20})(?::\d+)?@(lid|s\.whatsapp\.net)$/.exec(value || '');
    if (!match || (match[2] !== 'lid' && !/^[1-9]\d{5,14}$/.test(match[1]))) return '';
    return match[1] + '@' + match[2];
  }
  const pairs = new Map();
  const observations = [];
  for (const row of metadata.participants) {
    const id = identity(row?.id);
    if (!id) continue;
    const isLid = id.endsWith('@lid');
    const alternate = identity(isLid ? row.phoneNumber : row.lid);
    if (alternate && alternate.endsWith('@lid') !== isLid) {
      for (const [key, value] of [[id, alternate], [alternate, id]]) {
        if (!pairs.has(key)) pairs.set(key, new Set());
        pairs.get(key).add(value);
      }
    }
    observations.push({id, name:memberDisplayName(row.name) || memberDisplayName(row.notify) || memberDisplayName(row.verifiedName),
      role:['admin','superadmin'].includes(row.admin) ? row.admin : 'member'});
  }
  const members = new Map();
  const rank = {member:0, admin:1, superadmin:2};
  function canonical(id) {
    const candidates = pairs.get(id);
    const other = candidates?.size === 1 ? [...candidates][0] : '';
    return id.endsWith('@lid') && pairs.get(other)?.size === 1 ? other : id;
  }
  for (const {id, role} of observations) {
    const key = canonical(id);
    if (!members.has(key) || rank[role] > rank[members.get(key)]) members.set(key, role);
  }
  const owners = new Set([metadata.owner, metadata.ownerPn].map(identity).filter(Boolean).map(canonical).filter(id => members.has(id)));
  const superadmins = [...members.values()].filter(role => role === 'superadmin').length;
  // creator can refer to a former member. Never invent a participant or promote a former admin.
  const [owner] = owners;
  if (!superadmins && owners.size === 1 && members.get(owner) === 'admin') members.set(owner, 'superadmin');
  const mappedPairs = [...pairs.keys()].filter(id => id.endsWith('@lid') && canonical(id) !== id).length;
  const primaryIds = new Set(observations.map(row => row.id));
  const names = new Map();
  for (const row of observations) {
    const key = canonical(row.id);
    if (row.name) {
      if (!names.has(key)) names.set(key,new Set());
      names.get(key).add(row.name);
    }
  }
  return {diagnostics:{rawRows:metadata.participants.length, mappedPairs,
    collapsedPairs:[...primaryIds].filter(id => canonical(id) !== id && primaryIds.has(canonical(id))).length,
    ownerProvided:Boolean(metadata.owner || metadata.ownerPn), ownerMatches:owners.size, explicitSuperadmins:superadmins},
    members:Array.from(members, ([id, role]) => {
      const aliases = pairs.get(id);
      const other = aliases?.size === 1 ? [...aliases][0] : '';
      const name = contactName(id) || (pairs.get(other)?.size === 1 && contactName(other))
        || (names.get(id)?.size === 1 && [...names.get(id)][0]);
      return name ? {id, role, name} : {id, role};
    }),
    unrecognized:metadata.participants.length - observations.length};
}

