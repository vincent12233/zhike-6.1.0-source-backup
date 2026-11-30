const groupId = value => typeof value==='string' && /^[a-zA-Z0-9._-]{1,195}@g\.us$/.test(value);
const messageId = value => typeof value==='string' && /^[A-Za-z0-9_.:-]{1,180}$/.test(value);
function memberId(value) {
  const match=/^(\d{5,20})(?::\d+)?@(lid|s\.whatsapp\.net)$/.exec(String(value||''));
  return match ? match[1]+'@'+match[2] : '';
}
function timestamp(value) {
  const seconds=Number(value);
  if(!Number.isSafeInteger(seconds)||seconds<=0||seconds*1000>Date.now())return '';
  return new Date(seconds*1000).toISOString();
}

// Listen only on the authenticated dedicated socket. Keep a short picker of
// own message keys; no message bodies or receipt data enter the picker.
export function attachGroupReading(sock, grantFor, tracks, record, failed) {
  const recent=new Map();
  sock.ev.on('messages.upsert',({messages=[]})=>{
    for(const msg of messages){
      const {remoteJid:jid,id,fromMe}=msg.key||{};
      if(!fromMe||!groupId(jid)||!messageId(id)||!msg.message)continue;
      const grant=grantFor(jid),sentAt=timestamp(msg.messageTimestamp);
      if(!grant||!sentAt)continue;
      let group=recent.get(jid);
      if(!group||group.grant!==grant){group={grant,keys:new Map()};recent.set(jid,group);}
      group.keys.set(id,{id,sentAt});
      if(group.keys.size>100)group.keys.delete(group.keys.keys().next().value);
    }
  });
  // The SDK normalizes several receipt types into readTimestamp. Require
  // the platform's explicit read stanza for a group participant instead.
  sock.ws?.on('CB:receipt',async node=>{
    const a=node?.attrs||{},jid=a.from,member=memberId(a.participant);
    if(node.tag!=='receipt'||a.type!=='read'||a.recipient||!groupId(jid)||!member||
       [sock.user?.id,sock.user?.lid].map(memberId).includes(member))return;
    const grant=grantFor(jid),readAt=timestamp(a.t);
    if(!grant||!readAt)return;
    try{
      const ids=new Set([a.id]);
      for(const list of Array.isArray(node.content)?node.content:[]){
        if(list.tag==='list'&&Array.isArray(list.content))for(const child of list.content)if(child.tag==='item')ids.add(child.attrs?.id);
      }
      const selected=[...ids].filter(id=>messageId(id)&&tracks(jid,id,grant));
      if(!selected.length)return;
      let peer=member;
      if(member.endsWith('@lid')){
        const resolved=memberId(await sock.signalRepository?.lidMapping?.getPNForLID?.(member));
        if(resolved.endsWith('@s.whatsapp.net'))peer=resolved;
      }
      if(!grant||grant!==grantFor(jid)||peer===memberId(sock.user?.id))return;
      for(const id of selected)record(jid,id,peer,readAt,grant);
    }catch{failed();}
  });
  return jid=>{
    const group=recent.get(jid);
    return group && group.grant===grantFor(jid) ? [...group.keys.values()].reverse() : [];
  };
}
