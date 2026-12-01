import { DatabaseSync } from 'node:sqlite';
import { historyMessages } from './ordinary-history.mjs';

const direct = id => typeof id === 'string' && /^\d+@(lid|s\.whatsapp\.net)$/.test(id);
const phone = id => direct(id) && id.endsWith('@s.whatsapp.net');

// A LID can identify a private chat without a phone number. Keep unresolved
// rows visible but do not use them to authorize reading or paging.
export class AccountArchive {
  constructor(path, encode, {allPrivate=false,maxPending=1}={}) {
    this.db = new DatabaseSync(path,{timeout:1000});
    this.encode = encode;
    this.allPrivate = allPrivate;
    this.db.exec(`CREATE TABLE IF NOT EXISTS owner(account TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS chats(peer TEXT PRIMARY KEY, seq INTEGER UNIQUE);
      CREATE TABLE IF NOT EXISTS messages(peer TEXT, id TEXT, outgoing INTEGER, sent INTEGER, wire TEXT, body BLOB,
        PRIMARY KEY(peer,id,outgoing));
      CREATE INDEX IF NOT EXISTS messages_oldest ON messages(peer,sent);`);
    this.states = new Map();
    this.blocked = new Set();
    this.aliases = new Map();
    this.requests = new Map();
    this.activePages = new Map();
    this.pastTickets = new Map();
    this.pageEvents = {current:0,late:0,additional:0,unmatched:0};
    this.maxPending = allPrivate ? maxPending : 1;
    this.preferContinuation = true;
  }
  get pending() { return this.activePages.values().next().value; }
  bind(account) {
    if (!phone(account)) throw Error('Unknown account');
    const owner = this.db.prepare('SELECT account FROM owner').get();
    if (owner && owner.account !== account) throw Error('Account mismatch');
    this.db.prepare('INSERT OR IGNORE INTO owner VALUES (?)').run(account);
    this.account = account;
  }
  discover(peer) {
    if (!direct(peer)) return;
    this.db.prepare('INSERT OR IGNORE INTO chats VALUES (?,(SELECT COALESCE(MAX(seq),0)+1 FROM chats))').run(peer);
  }
  canonical(id) { return this.aliases.get(id) || id; }
  protect(id) {
    if (direct(id)) {
      this.blocked.add(id);
      this.blocked.add(this.canonical(id));
    }
  }
  readable(peer) {
    return !!this.account && phone(peer) && (this.allPrivate || this.states.get(peer)?.read === true) && !this.blocked.has(peer);
  }
  async resolveAliases(ids, keys) {
    const lids = [...ids].filter(id=>direct(id) && !phone(id));
    const reverseKeys = lids.map(id=>id.split('@')[0]+'_reverse');
    const reverse = reverseKeys.length ? await keys.get('lid-mapping',reverseKeys) : {};
    const numbers = [...new Set(Object.values(reverse).filter(n=>typeof n==='string' && /^\d+$/.test(n)))];
    const forward = numbers.length ? await keys.get('lid-mapping',numbers) : {};
    for (const [i,lid] of lids.entries()) {
      const n = reverse[reverseKeys[i]], old = this.aliases.get(lid);
      if (typeof n==='string' && forward[n]===lid.split('@')[0]) {
        const peer = n+'@s.whatsapp.net';
        if (old && old!==peer) { this.protect(old); this.protect(peer); this.protect(lid); continue; }
        this.aliases.set(lid,peer);
        if (this.blocked.has(lid)) this.protect(peer);
      } else if (old) this.protect(old);
    }
  }
  async restoreAnchors(keys, previous=[], {retryTimeouts=false}={}) {
    if (!this.allPrivate || !this.account) throw Error('Bound all-private archive required');
    const stored=this.db.prepare('SELECT seq,peer FROM chats ORDER BY seq').all();
    const wires=new Set(stored.map(({peer})=>this.anchor(peer)?.wire).filter(Boolean));
    await this.resolveAliases(wires,keys);
    for (const {peer} of stored) if (!this.states.has(peer)) this.states.set(peer,{});
    if (!previous.length) return;
    const checkpoint=new Map(previous.map(row=>[row.chat,row]));
    const current=new Map(this.report().map(row=>[row.chat,row]));
    for (const {seq,peer} of stored) {
      const name='C'+String(seq).padStart(4,'0'), old=checkpoint.get(name), now=current.get(name);
      if (!old?.requests || !now || old.oldestUTC!==now.oldestUTC || old.saved!==now.saved) continue;
      this.requests.set(peer,old.requests);
      const state=this.states.get(peer);
      if (old.coverage==='部分历史') state.more=true;
      else if (old.coverage==='设备已报告起点，待对账') state.deviceEnd=true;
      else if (retryTimeouts && old.coverage==='旧页等待超时') continue;
      else if (['旧页等待超时','旧页没有更早记录','旧页请求失败','缺请求标识'].includes(old.coverage)) state.stop=old.coverage;
    }
  }
  async ingest(batch, keys, demand) {
    const ticket=batch.peerDataRequestSessionId;
    const pending=demand && ([...this.activePages.values()].find(p=>p.id && p.id===ticket) || this.pastTickets.get(ticket));
    if (demand && !pending) {this.pageEvents.unmatched++;return;}
    const records = [...historyMessages(batch)];
    const ids = new Set([...records.map(m=>m.key.remoteJid), ...(batch.chats || []).map(c=>c.id)].filter(direct));
    await this.resolveAliases(new Set([...ids,...records.map(m=>m.key.remoteJidAlt).filter(direct)]),keys);
    const current=demand && this.activePages.get(pending.peer)===pending;
    if (demand && !current && this.pastTickets.get(ticket)!==pending) return;
    const before=demand && this.anchor(pending.peer)?.sent;
    const eligible = peer => !demand || peer===pending.peer;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of ids) {
        const peer=this.canonical(id);
        if (!eligible(peer)) continue;
        this.discover(peer);
        if (this.allPrivate && !this.states.has(peer)) this.states.set(peer,{});
      }
      for (const c of batch.chats || []) {
        const peer = this.canonical(c.id);
        if (!direct(peer) || !eligible(peer)) continue;
        const state = this.states.get(peer) || {};
        if (!this.allPrivate && (c.markedAsUnread===true || Number(c.unreadCount)>0)) this.protect(peer);
        // A sparse history/update row carries no new evidence about unread state.
        // states is scoped to this connection; opening the database grants nothing.
        if (Object.hasOwn(c,'unreadCount')) state.read = c.unreadCount===0 && c.markedAsUnread!==true;
        if (Object.hasOwn(c,'endOfHistoryTransferType') && c.endOfHistoryTransferType===1) state.deviceEnd=true;
        this.states.set(peer,state);
      }
      const changed=new Set();
      const put = this.db.prepare('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?,?)');
      for (const m of records) {
        const k=m.key, peer=this.canonical(k.remoteJid), sent=Number(m.messageTimestamp);
        if (!eligible(peer) || !this.readable(peer) || this.blocked.has(k.remoteJid)) continue;
        if (direct(k.remoteJidAlt) && this.canonical(k.remoteJidAlt)!==peer) continue;
        if (!m.message || !k.id || typeof k.fromMe!=='boolean' || !Number.isSafeInteger(sent) || sent<=0 || sent>253402300799) continue;
        if(put.run(peer,k.id,Number(k.fromMe),sent,k.remoteJid,this.encode(m)).changes)changed.add(peer);
      }
      this.analyze?.(changed);
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
    if (demand) {
      const earlier = this.anchor(pending.peer);
      const state=this.states.get(pending.peer);
      const advanced=earlier && earlier.sent<pending.at;
      this.pageEvents[current?'current':pending.timedOut?'late':'additional']++;
      if (state && current && !advanced) state.stop='旧页没有更早记录';
      if (state && advanced) {
        state.more=true;
        const recovered=earlier.sent<before && !this.activePages.has(pending.peer) &&
          ['旧页等待超时','旧页没有更早记录'].includes(state.stop);
        if (current || recovered) delete state.stop;
      }
      if (this.allPrivate) this.pastTickets.set(ticket,pending);
      pending.timedOut=false;
      if (current) this.activePages.delete(pending.peer);
    }
  }
  anchor(peer) {
    return this.db.prepare('SELECT sent,id,outgoing,wire FROM messages WHERE peer=? ORDER BY sent,id LIMIT 1').get(peer);
  }
  next() {
    if (this.activePages.size>=this.maxPending) return;
    const preferMore=this.allPrivate && this.preferContinuation;
    const peers=[...this.states.keys()].sort((a,b)=>{
      const priority=preferMore ? Number(!!this.states.get(b).more)-Number(!!this.states.get(a).more) : 0;
      return priority || (this.requests.get(a)||0)-(this.requests.get(b)||0);
    });
    for (const peer of peers) {
      const state=this.states.get(peer);
      if (this.activePages.has(peer) || !this.readable(peer) || state.deviceEnd || state.stop) continue;
      const a=this.anchor(peer);
      if (a && (!this.allPrivate || this.canonical(a.wire)===peer && !this.blocked.has(a.wire))) {
        this.requests.set(peer,(this.requests.get(peer)||0)+1);
        const page={peer,at:a.sent,key:{id:a.id,fromMe:!!a.outgoing,remoteJid:a.wire},started:Date.now()};
        this.activePages.set(peer,page);
        this.preferContinuation=!this.preferContinuation;
        return page;
      }
    }
  }
  failPending(reason,page=this.pending) {
    if (page && this.activePages.get(page.peer)===page) {
      this.states.get(page.peer).stop=reason;
      if (this.allPrivate && page.id && reason==='旧页等待超时') {
        page.timedOut=true;
        this.pastTickets.set(page.id,page);
      }
      this.activePages.delete(page.peer);
    }
  }
  report() {
    const rows=this.db.prepare(`SELECT c.seq,c.peer,count(m.id) AS saved,min(m.sent) AS oldest FROM chats c
      LEFT JOIN messages m ON m.peer=c.peer GROUP BY c.peer ORDER BY c.seq`).all();
    return rows.filter(row=>this.canonical(row.peer)===row.peer).map(({seq,peer,saved,oldest})=>{
      const state=this.states.get(peer);
      const wire=this.allPrivate && saved ? this.anchor(peer).wire : null;
      const coverage=this.blocked.has(peer)?(this.allPrivate?'身份变化，已保护':'未读或身份变化，已保护'):!phone(peer)?'号码映射未核实':
        wire && (this.canonical(wire)!==peer || this.blocked.has(wire))?'原分页锚点身份待核实':
        !this.readable(peer)?(this.allPrivate?'等待账号核验':'缺少已读证据'):state?.deviceEnd?'设备已报告起点，待对账':
        state?.stop || (this.activePages.has(peer)?'等待旧页':saved?'部分历史':'没有可用分页锚点');
      return {chat:'C'+String(seq).padStart(4,'0'),saved,oldestUTC:oldest?new Date(oldest*1000).toISOString():null,
        requests:this.requests.get(peer)||0,coverage};
    });
  }
}
