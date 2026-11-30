import makeSocket from 'baileys';
import { recognizeParticipants } from './dedicated-groups.mjs';
import QRCode from 'qrcode';
import pino from 'pino';
import { rmSync } from 'node:fs';
import { openSessionVault } from './session-vault.mjs';

// VIP group messages and membership snapshots share only this VIP device's login.
export function connectVipChat({ phone, path, receive, selected, selectedGroups, saveMembers }) {
  const status = { active:true, phase:'connecting', message:'正在连接', qr:'', memberSync:{} };
  let current, timer, retries=0;
  let refreshRoster=()=>{}, stopRoster=()=>{};
  const anchors=new Map(), requested=new Map();
  function requestEarlier(jid) {
    const anchor=anchors.get(jid), sock=current;
    if (!selected(jid) || !sock || !anchor || requested.get(jid)===anchor.time) return;
    requested.set(jid,anchor.time);
    void sock.fetchMessageHistory(50,anchor.key,anchor.time).catch(()=>{
      if(current===sock && requested.get(jid)===anchor.time) {
        requested.delete(jid);
        status.message='已连接，更早的群聊记录暂未取得';
      }
    });
  }
  function end(message='已暂停采集') {
    const socket=current;
    current=null;
    stopRoster();
    clearTimeout(timer);
    Object.assign(status,{active:false,phase:message==='已暂停采集'?'paused':'stopped',message,qr:''});
    socket?.end(undefined);
  }
  function connect() {
    const vault=openSessionVault(path);
    const number = id => /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(String(id || ''))?.[1];
    if (vault.restored && number(vault.auth.creds.me?.id)!==phone) {
      end('此 VIP 会话与所选号码不符，请重新扫码');
      rmSync(path,{force:true});
      return;
    }
    anchors.clear();
    requested.clear();
    let sock;
    const auth={creds:vault.auth.creds,keys:{
      get:(type,ids)=>vault.auth.keys.get(type,ids),
      set:async data=>{if(sock && current===sock) await vault.auth.keys.set(data);},
    }};
    sock=current=makeSocket({auth,logger:pino({level:'silent'}),
      syncFullHistory:true,markOnlineOnConnect:false,defaultQueryTimeoutMs:30000});
    let qrVersion=0, rosterTimer, online=false, draining=false;
    const pending=new Set(), grants=new Map();
    const owns=()=>online && current===sock && number(sock.user?.id)===phone;
    async function drain(){
      if(draining || !owns()) return;
      draining=true;
      try {
        while(owns() && pending.size){
          const jid=pending.values().next().value;
          pending.delete(jid);
          const grant=grants.get(jid);
          const valid=()=>owns() && grant===grants.get(jid) && selected(jid);
          if(!valid()) continue;
          try {
            const meta=await sock.groupMetadata(jid);
            if(!valid()) continue;
            let roster=recognizeParticipants(jid,meta);
            const lids=roster.members.filter(m=>m.id.endsWith('@lid')).map(m=>m.id);
            const mapping=sock.signalRepository?.lidMapping;
            if(lids.length && mapping?.getPNsForLIDs){
              const pairs=await mapping.getPNsForLIDs(lids).catch(()=>null);
              if(!valid()) continue;
              if(pairs?.length){
                const extra=pairs.filter(p=>lids.includes(p.lid)).map(p=>({id:p.lid,phoneNumber:p.pn}));
                roster=recognizeParticipants(jid,{...meta,participants:[...meta.participants,...extra]});
              }
            }
            const receipt=saveMembers(jid, String(meta.subject || '').slice(0,200), roster.members);
            status.memberSync[jid]={...receipt,pending:receipt.pending+roster.unrecognized,at:new Date().toISOString()};
          } catch { if(valid()) status.memberSync[jid]={error:'成员同步未完成，将自动重试'}; }
        }
      } finally {draining=false;}
    }
    function schedule(jid){
      if(!saveMembers || !owns() || !selected(jid)) return;
      pending.add(jid);
      void drain();
    }
    refreshRoster=jid=>{
      grants.set(jid,(grants.get(jid)||0)+1);
      pending.delete(jid);
      delete status.memberSync[jid];
      schedule(jid);
    };
    stopRoster=()=>{online=false;clearInterval(rosterTimer);pending.clear();};
    sock.ev.on('group-participants.update',event=>schedule(event?.id));
    function save(chats,messages,history=false) {
      if (current!==sock || number(sock.user?.id)!==phone) return;
      try {
        const peers=new Set(), completed=new Set(chats.filter(c=>c?.endOfHistoryTransferType===1).map(c=>c.id));
        function* observe() {
          for(const msg of messages) {
            const key=msg?.key, time=Number(msg?.messageTimestamp);
            if (/^[0-9]+(?:-[0-9]+)?@g\.us$/.test(key?.remoteJid) && key.id && typeof key.fromMe==='boolean' &&
                Number.isSafeInteger(time) && time>0) {
              const jid=key.remoteJid;
              if(!anchors.has(jid) || time<anchors.get(jid).time) anchors.set(jid,{key:{remoteJid:jid,id:key.id,fromMe:key.fromMe},time});
              peers.add(jid);
            }
            yield msg;
          }
        }
        status.receivedAt = new Date().toISOString();
        const added = receive(chats,observe());
        if (added > 0) status.savedAt = new Date().toISOString();
        if(history) for(const jid of peers) if(!completed.has(jid)) requestEarlier(jid);
      }
      catch { end('群聊保存失败，请检查本地存储并重连'); }
    }
    sock.ev.on('messaging-history.set',({chats=[],messages=[]})=>{
      function* records(){
        yield* messages;
        for (const chat of chats) for(const item of chat.messages || []) {
          const msg=item.key ? item : item.message;
          if(msg?.key?.remoteJid===chat.id) yield msg;
        }
      }
      save(chats,records(),true);
    });
    sock.ev.on('messages.upsert',({messages=[]})=>save([],messages));
    for(const event of ['chats.upsert','chats.update','groups.upsert','groups.update']) {
      sock.ev.on(event,rows=>save(rows,[]));
    }
    sock.ev.on('creds.update',update=>{
      if(current!==sock) return;
      try {vault.updateCreds(update);} catch {end('VIP 登录状态保存失败');}
    });
    sock.ev.on('connection.update',async update=>{
      if(current!==sock) return;
      try {
        if(update.connection==='close'){
          stopRoster();
          current=null;
          status.qr='';
          if(update.lastDisconnect?.error?.output?.statusCode===401) {
            end('VIP 登录已失效，请重新扫码');
            rmSync(path,{force:true});
          } else if(++retries<=6){
            status.phase='reconnecting';
            status.message='正在重新连接';
            timer=setTimeout(()=>{try{connect();}catch{end('重连失败，请重新连接');}},Math.min(10000,1500*retries));
          } else end('连接中断，请重新连接');
        } else if(update.connection==='open'){
          ++qrVersion;
          if(number(sock.user?.id)!==phone) {
            end('扫码号码不一致，请用所填号码重新连接');
            rmSync(path,{force:true});
            return;
          }
          online=true;
          if(saveMembers && selectedGroups && !rosterTimer){
            const syncAll=()=>{for(const jid of selectedGroups()) schedule(jid);};
            syncAll();
            rosterTimer=setInterval(syncAll,300000);
            rosterTimer.unref?.();
          }
          retries=0;
          Object.assign(status,{phase:'online',message:'已连接，正在接收所选 VIP 群聊',qr:''});
        } else if(update.qr){
          const revision=++qrVersion;
          const image=await QRCode.toDataURL(update.qr);
          if(current===sock && revision===qrVersion) Object.assign(status,{phase:'qr',qr:image,message:'请用此号码扫描 VIP 群聊二维码'});
        }
      } catch {if(current===sock) end('VIP 会话连接失败，请重试');}
    });
  }
  connect();
  return {status,end,requestEarlier,selectionChanged:jid=>refreshRoster(jid)};
}
