'use strict';

function readingDay(value, now=new Date()) {
  const key=date=>[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  const day=value || key(now);
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;
  const start=new Date(day+'T00:00:00');
  if(!Number.isFinite(+start)||key(start)!==day)return null;
  const end=new Date(start);end.setDate(end.getDate()+1);
  return {day,start:start.toISOString(),end:end.toISOString()};
}

function createReadingStore(db, blocked, vipGroups) {
  const task = db.prepare('SELECT * FROM ws_designated_group_messages WHERE account_id=? AND group_jid=? AND message_id=?');
  const candidates = db.prepare(`SELECT DISTINCT c.id, c.name, c.phone_normalized, m.member_phone, m.confidence,
      m.review_reason, m.manual_locked, m.data_json FROM customer_group_memberships m
    JOIN customers c ON c.id=m.customer_id AND c.deleted=0
    WHERE m.account_id=$account AND m.group_jid=$jid AND m.status IN ('在群','已退群','被移除')
      AND (m.member_jid IN ($peer,$legacy) OR (
        json_extract(m.data_json,'$.sourceEventId') LIKE 'linked-roster:%'
        AND substr(json_extract(m.data_json,'$.sourceEventId'),-length(':'||$peer))=':'||$peer))`);
  function customer(account,jid,peer) {
    const rows=candidates.all({account,jid,peer,legacy:peer.replace('@s.whatsapp.net','@c.us')});
    if(!rows.length || new Set(rows.map(r=>r.id)).size!==1)return null;
    const observedPhone=peer.endsWith('@s.whatsapp.net')?peer.split('@')[0]:'';
    if(rows.some(r=>blocked(r.member_phone,r.phone_normalized,r.id) || observedPhone && blocked(observedPhone,r.phone_normalized,r.id) || !r.manual_locked && r.confidence<0.6 ||
      r.review_reason && !(r.manual_locked && r.review_reason==='manual-lock') || JSON.parse(r.data_json||'{}').origin==='stage3-isolated-mock'))return null;
    return rows[0];
  }
  function start(account,jid,own,grant) {
    if(vipGroups().includes(jid))throw Error('VIP 群不参与阅读统计');
    db.prepare(`INSERT INTO ws_designated_group_messages VALUES(?,?,?,?,?,1)
      ON CONFLICT(account_id,group_jid,message_id) DO UPDATE SET grant_key=excluded.grant_key,enabled=1`)
      .run(account,jid,own.id,own.sentAt,grant);
  }
  function stop(account,jid,id) {
    db.prepare('UPDATE ws_designated_group_messages SET enabled=0 WHERE account_id=? AND group_jid=? AND message_id=?').run(account,jid,id);
  }
  function record(account,jid,id,peer,readAt,grant) {
    const selected=task.get(account,jid,id);
    if(!selected?.enabled||selected.grant_key!==grant||readAt<selected.sent_at||vipGroups().includes(jid))return;
    const match=customer(account,jid,peer);
    if(!match)return;
    db.prepare(`INSERT INTO ws_designated_group_reads VALUES(?,?,?,?,?,?)
      ON CONFLICT(account_id,group_jid,message_id,member_jid) DO UPDATE SET read_at=min(read_at,excluded.read_at)
      WHERE customer_id=excluded.customer_id`).run(account,jid,id,peer,match.id,readAt);
  }
  function tasks(account,jid,grant){
    return db.prepare(`SELECT message_id AS id,sent_at AS sentAt,(enabled AND grant_key=?) AS active
      FROM ws_designated_group_messages WHERE account_id=? AND group_jid=? ORDER BY sent_at DESC,message_id`).all(grant,account,jid);
  }
  function verified(rows) {
    const matches=new Map(),unique=new Map(),excluded=new Set(vipGroups());
    for(const row of rows){
      if(excluded.has(row.group_jid))continue;
      const key=JSON.stringify([row.account_id,row.group_jid,row.member_jid]);
      if(!matches.has(key))matches.set(key,customer(row.account_id,row.group_jid,row.member_jid));
      const match=matches.get(key);
      if(match?.id!==row.customer_id)continue;
      const itemKey=JSON.stringify([row.account_id,row.group_jid,row.message_id,match.id]);
      if(!unique.has(itemKey))unique.set(itemKey,{customerId:match.id,name:match.name||'未命名客户',phone:row.member_jid.endsWith('@s.whatsapp.net')?'+'+row.member_jid.split('@')[0]:match.phone_normalized||'',readAt:row.read_at,messageId:row.message_id,group:row.group_name||row.group_jid});
    }
    return [...unique.values()];
  }
  const from=` FROM ws_designated_group_reads r JOIN ws_accounts a ON a.id=r.account_id AND a.purpose='group-monitor'
    LEFT JOIN ws_group_monitor_targets t ON t.account_id=r.account_id AND t.group_jid=r.group_jid AND t.enabled=1 `;
  const onDay=(messages,day)=>messages.filter(row=>row.readAt>=day.start && row.readAt<day.end);
  function readers(account,jid,id,day){
    return onDay(verified(db.prepare('SELECT r.*,t.group_name'+from+'WHERE r.account_id=? AND r.group_jid=? AND r.message_id=? ORDER BY r.read_at').all(account,jid,id)),day);
  }
  function profile(id,day){
    const messages=onDay(verified(db.prepare('SELECT r.*,t.group_name'+from+'WHERE r.customer_id=? ORDER BY r.read_at').all(id)),day);
    return {day:day.day,count:messages.length,latest:messages.sort((a,b)=>b.readAt.localeCompare(a.readAt)).slice(0,10)};
  }
  function tracks(account,jid,id,grant){
    const row=task.get(account,jid,id);
    return Boolean(row?.enabled && row.grant_key===grant && !vipGroups().includes(jid));
  }
  return {start,stop,tracks,record,tasks,readers,profile};
}
module.exports={createReadingStore,readingDay};
