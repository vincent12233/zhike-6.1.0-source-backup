import {createHash} from 'node:crypto';
import {archiveController} from './private-archive-controller.mjs';

const seatKey=row=>createHash('sha256').update(JSON.stringify([row.id,row.created_at])).digest('hex');
export function inlineArchiveService(dataRoot,accounts,fileFacts,filingSummary,expectedBinding,crmRevision,controller=archiveController(dataRoot)){
  const pairing=new Set();
  const counts=new Map(), retries=new Map(), analyzed=new Map();
  const enabled=()=>accounts().filter(row=>row.purpose==='ordinary' && row.enabled);
  function allowed(key){return enabled().some(row=>seatKey(row)===key);}
  function binding(row,sessions){return sessions.find(s=>s.seat===seatKey(row));}
  function revoke(accountId){
    const row=accounts().find(item=>item.id===accountId);
    if(!row)return;
    const seat=binding(row,controller.list());
    if(seat?.enabled)controller.disable(seat.id,seat.seat);
    retries.delete(seatKey(row));analyzed.delete(seatKey(row));
  }
  function tick(){
    const sessions=controller.list();
    for(const row of enabled()){
      const seat=binding(row,sessions);
      if(!seat?.enabled || pairing.has(row.id))continue;
      const key=seat.seat;
      try{
        if(seat.verified){
          retries.delete(key);
          const facts=controller.facts(seat.id,key);
          const digest=createHash('sha256').update(JSON.stringify(facts)).digest('hex');
          const previous=analyzed.get(key);
          if(previous?.digest===digest && previous.revision===crmRevision() && Date.now()-previous.at<60000)continue;
          counts.set(key,fileFacts(row,facts,key));
          analyzed.set(key,{digest,revision:crmRevision(),at:Date.now()});
        }else if(!seat.running){
          const state=controller.status(seat.id,key,sessions);
          // Try once on a new desktop launch so an upgraded client can recover its seats.
          if(state.code===405 && retries.has(key))continue;
          if([401,403,440].includes(state.code) || /需要重新配对|要求重新配对|核验失败|初始化失败|二维码已失效/.test(state.phase)){
            controller.disable(seat.id,key);
            continue;
          }
          const retry=retries.get(key)||{at:0,attempt:0};
          if(Date.now()<retry.at)continue;
          retries.set(key,{at:Date.now()+Math.min(300000,5000*2**Math.min(6,retry.attempt)),attempt:retry.attempt+1});
          controller.start(seat.id,key,()=>allowed(key),expectedBinding(row));
        }
      }catch{counts.set(key,{error:'本轮处理未完成，已保留归档'});}
    }
  }
  function status(accountId=''){
    const sessions=controller.list();
    const rows=enabled().map(row=>{
      const key=seatKey(row), seat=binding(row,sessions);
      const state=seat?controller.status(seat.id,key,sessions):{};
      const needsPair=[401,403,440].includes(state.code) || /重新配对|核验失败|二维码已失效/.test(state.phase);
      let runtimePhase='idle';
      if(seat){
        if(seat.running && seat.enabled){
          if(Date.now()-(state.heartbeat||state.started)>15000)runtimePhase='unresponsive';
          else if(state.qr)runtimePhase='qr';
          else runtimePhase=seat.verified?'online':'connecting';
        }else if(seat.running)runtimePhase='stopping';
        else if(seat.enabled && state.code===405 && retries.has(key))runtimePhase='rejected';
        else runtimePhase=needsPair?'relink':seat.enabled?'reconnecting':'stopped';
      }
      const labels={rejected:'连接被拒绝（405），已暂停重试',idle:'等待授权',stopped:'已停止',stopping:'正在停止',online:'后台已连接',qr:'等待扫码',connecting:'正在建立连接',reconnecting:'等待重连',unresponsive:'采集进程无响应',relink:'需要重新扫码'};
      return {id:row.id,name:row.display_name||row.id,enabled:!!seat?.enabled,running:!!seat?.running,
        bound:!!seat,runtimePhase,phase:labels[runtimePhase],heartbeat:state.heartbeat||0,
        lastMessageAt:state.lastMessageAt,lastBatchAt:state.lastBatchAt,
        reason:!seat?.running?(state.reason||state.notice||''):'',saved:state.saved||0,chats:state.chats?.length||0,
        filing:{...counts.get(key),...(seat?filingSummary(key,row.id===accountId):{})},...(row.id===accountId && {qr:runtimePhase==='qr'?state.qr:'',details:state.chats||[]})};
    });
    return {accounts:rows,archives:sessions.filter(s=>!s.seat && !s.running).map(({id,label})=>({id,label}))};
  }
  function command({action,accountId,archiveId='',consent}){
    const row=enabled().find(item=>item.id===accountId);
    if(!row)throw Error('普通 WS 账号不可用');
    if(pairing.has(accountId))throw Error('此账号正在重新配对');
    if(action==='repair' && consent===true){
      const seat=binding(row,controller.list());
      if(!seat)throw Error('尚未绑定采集会话');
      pairing.add(accountId);
      return controller.pairAgain(seat.id,seat.seat,()=>allowed(seat.seat),expectedBinding(row))
        .then(()=>{retries.set(seat.seat,{at:0,attempt:0});return status(accountId);}).finally(()=>pairing.delete(accountId));
    }
    if(action==='stop'){revoke(accountId);return status(accountId);}
    if(action!=='enable' || consent!==true)throw Error('请先授权该账号自动采集与补档');
    const key=seatKey(row);
    controller.start(archiveId,key,()=>allowed(key),expectedBinding(row));
    retries.set(key,{at:0,attempt:0});
    return status(accountId);
  }
  function providerSeats(){
    const sessions=controller.list();
    return enabled().flatMap(row=>{
      const key=seatKey(row), seat=binding(row,sessions);
      if(!seat?.enabled || !seat.verified)return [];
      const scope=controller.providerScope(seat.id,key);
      return scope?[{...scope,key,account:row}]:[];
    });
  }
  return {tick,status,command,revoke,providerSeats,close:controller.close};
}
