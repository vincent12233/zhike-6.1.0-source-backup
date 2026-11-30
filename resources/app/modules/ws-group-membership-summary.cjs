'use strict';

function groupMembershipSummary(db, { start = '', end = '', excludedVipGroups = [] } = {}) {
  const excluded = JSON.stringify(excludedVipGroups);
  const groups = new Map();
  const customers = new Map();
  const trackedCustomerIds = new Set();
  const ensureGroup = row => {
    const key = JSON.stringify([row.account_id, row.group_jid, row.source_id]);
    if (!groups.has(key)) {
      groups.set(key, {
        accountId: row.account_id, groupJid: row.group_jid, groupName: row.group_name || row.group_jid,
        sourceId: row.source_id, source: row.source_label || '未分类',
        members: 0, joined: 0, left: 0, eventJoined: 0, eventLeft: 0, eventRemoved: 0,
        customerIds: [],
      });
    }
    return groups.get(key);
  };
  const relations = db.prepare(`
    WITH ranked AS (
      SELECT m.*,
        EXISTS(SELECT 1 FROM ws_group_exclusions x WHERE x.phone IN(m.member_phone,c.phone_normalized)) AS excluded,
        ROW_NUMBER() OVER(
          PARTITION BY m.account_id,m.group_jid,m.customer_id
          ORDER BY m.last_event_at DESC,m.updated_at DESC,m.id DESC
        ) AS account_position,
        ROW_NUMBER() OVER(
          PARTITION BY m.group_jid,m.customer_id
          ORDER BY m.last_event_at DESC,m.updated_at DESC,m.id DESC
        ) AS position
      FROM customer_group_memberships m
      JOIN customers c ON c.id=m.customer_id AND c.deleted=0
      WHERE m.group_jid NOT IN (SELECT value FROM json_each(?))
    )
    SELECT *,status='在群' AS in_group,status IN ('已退群','被移除') AS departed
    FROM ranked WHERE account_position=1
    ORDER BY account_id,group_jid,source_id,customer_id
  `).all(excluded);
  for (const row of relations) {
    trackedCustomerIds.add(row.customer_id);
    if (row.excluded) continue;
    const group = ensureGroup(row);
    group.customerIds.push(row.customer_id);
    group.members++;
    if (row.in_group) group.joined++;
    else if (row.departed) group.left++;
    // Account/group counts retain each account's latest observation. The
    // unified customer status still follows the latest observation of this
    // group across accounts, so an old monitor cannot mask a later departure.
    if (row.position !== 1) continue;
    const status = row.in_group ? '在群' : row.departed ? '已退群' : '状态未知';
    const current = customers.get(row.customer_id);
    if (!current || status === '在群' || (status === '状态未知' && current === '已退群')) customers.set(row.customer_id, status);
  }

  const eventFrom = `
    FROM ws_group_membership_events e
    JOIN ws_group_monitor_targets t ON t.id=e.target_id
    JOIN customers c ON c.id=e.customer_id AND c.deleted=0
    WHERE e.status='applied' AND COALESCE(json_extract(e.data_json,'$.baseline'),0)=0
      AND e.group_jid NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS(SELECT 1 FROM ws_group_exclusions x WHERE x.phone IN(e.member_phone,c.phone_normalized))
  `;
  const eventTotals = db.prepare(`
    SELECT e.account_id,e.group_jid,
      COALESCE(NULLIF(json_extract(e.data_json,'$.groupName'),''),NULLIF(t.group_name,''),e.group_jid) AS group_name,
      COALESCE(json_extract(e.data_json,'$.sourceId'),t.source_id) AS source_id,
      COALESCE(json_extract(e.data_json,'$.channelName'),json_extract(t.data_json,'$.channelName'),t.source_id) AS source_label,
      SUM(e.event_type='joined') AS joined,
      SUM(e.event_type='left') AS left,
      SUM(e.event_type='removed') AS removed,
      SUM(e.event_type='joined' AND e.event_at>=? AND e.event_at<?) AS day_joined,
      SUM(e.event_type='left' AND e.event_at>=? AND e.event_at<?) AS day_left,
      SUM(e.event_type='removed' AND e.event_at>=? AND e.event_at<?) AS day_removed
    ${eventFrom}
    GROUP BY e.account_id,e.group_jid,COALESCE(json_extract(e.data_json,'$.sourceId'),t.source_id)
  `).all(start, end, start, end, start, end, excluded);
  const daily = { joined: 0, left: 0, removed: 0, channels: [] };
  const channels = new Map();
  for (const row of eventTotals) {
    const group = ensureGroup(row);
    group.eventJoined += row.joined;
    group.eventLeft += row.left;
    group.eventRemoved += row.removed;
    daily.joined += row.day_joined;
    daily.left += row.day_left;
    daily.removed += row.day_removed;
    const channel = channels.get(group.source) || { source: group.source, joined: 0, left: 0, removed: 0 };
    channel.joined += row.day_joined;
    channel.left += row.day_left;
    channel.removed += row.day_removed;
    channels.set(group.source, channel);
  }
  daily.channels = [...channels.values()];
  const recentEvents = db.prepare(`
    SELECT e.*, t.group_name AS target_group_name, t.source_id AS target_source_id,
      t.data_json AS target_data_json, c.name AS customer_name
    ${eventFrom}
    ORDER BY e.event_at DESC,e.observed_at DESC,e.id DESC LIMIT 20
  `).all(excluded);
  return {
    groups: [...groups.values()],
    customers: [...customers].map(([customerId, status]) => ({ customerId, status })),
    trackedCustomerIds: [...trackedCustomerIds],
    daily, recentEvents,
  };
}

function customerDeparturePage(db, after, excludedVipGroups) {
  const { latest } = db.prepare('SELECT COALESCE(MAX(rowid),0) AS latest FROM ws_group_membership_events').get();
  if (after === null || after >= latest) return { cursor: latest, events: [] };
  const events = db.prepare(`
    SELECT e.rowid AS seq, e.event_type AS type, COALESCE(NULLIF(c.name,''),'未命名客户') AS customerName,
      COALESCE(NULLIF(json_extract(e.data_json,'$.groupName'),''),NULLIF(t.group_name,''),'未命名群') AS groupName
    FROM ws_group_membership_events e
    JOIN ws_group_monitor_targets t ON t.id=e.target_id AND t.account_id=e.account_id
    JOIN customers c ON c.id=e.customer_id AND c.deleted=0
    WHERE e.rowid>? AND e.rowid<=? AND e.status='applied' AND e.event_type IN ('left','removed')
      AND COALESCE(json_extract(e.data_json,'$.baseline'),0)=0
      AND e.group_jid NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS(SELECT 1 FROM ws_group_exclusions x WHERE x.phone IN(e.member_phone,c.phone_normalized))
    ORDER BY e.rowid LIMIT 100
  `).all(after, latest, JSON.stringify(excludedVipGroups()));
  return { cursor: events.length === 100 ? events.at(-1).seq : latest, events };
}

module.exports = { groupMembershipSummary, customerDeparturePage };
