import {fork} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const sessionName=/^zhike-live-account-[a-f0-9]{32}$/;
function checked(path) {
  const entry=lstatSync(path,{throwIfNoEntry:false});
  if(entry && (entry.isSymbolicLink() || (entry.isFile() && entry.nlink!==1) || realpathSync(path).toLowerCase()!==resolve(path).toLowerCase()))
    throw Error('隔离归档路径包含重定向');
  return path;
}
export function archiveController(dataDir) {
  if(resolve(dataDir).toLowerCase()!==resolve(process.env.LOCALAPPDATA,'Zhike6-S5QA').toLowerCase())
    throw Error('需要独立的 S5 扫码工作区');
  checked(dataDir);
  mkdirSync(dataDir,{recursive:true});
  const root=checked(join(dataDir,'private-archives'));
  mkdirSync(root,{recursive:true});
  const jobs=new Map(), notices=new Map();
  function locate(id,writing=false) {
    const [kind,name,...rest]=String(id).split('/');
    if(rest.length || !['local','temp'].includes(kind) || !sessionName.test(name))throw Error('请选择隔离归档');
    const dir=checked(join(kind==='local'?root:realpathSync(tmpdir()),name));
    checked(join(dir,'account-archive'));
    if(writing){
      for(const file of ['run-lock.sqlite','run-lock.sqlite-journal','history-reader.vault','history-reader.vault.tmp','account-archive/collector-lock.sqlite','account-archive/collector-lock.sqlite-journal','account-archive/report.json','account-archive/report.tmp','account-archive/archive.sqlite','account-archive/archive.sqlite-wal','account-archive/archive.sqlite-shm','account-archive/archive.sqlite-journal'])checked(join(dir,file));
    }
    return dir;
  }
  function read(dir) {
    const path=checked(join(dir,'account-archive','report.json'));
    return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{};
  }
  const live=job=>Boolean(job?.verified && job.child.connected && Date.now()-job.heartbeat<=15000);
  function list() {
    const rows=[];
    for(const [kind,parent] of [['local',root],['temp',realpathSync(tmpdir())]]){
      for(const entry of readdirSync(parent,{withFileTypes:true})){
        if(!entry.isDirectory() || !sessionName.test(entry.name))continue;
        const id=kind+'/'+entry.name;
        const dir=locate(id);
        if(kind==='temp' && !existsSync(join(dir,'account-archive','archive.sqlite')))continue;
        const seatFile=checked(join(dir,'seat.key'));
        const seat=existsSync(seatFile)?readFileSync(seatFile,'utf8'):'';
        rows.push({id,seat,enabled:existsSync(checked(join(dir,'auto.enabled'))),running:jobs.has(id),verified:live(jobs.get(id)),label:(kind==='local'?'桌面归档 ':'历史验收 ')+entry.name.slice(-8)});
      }
    }
    return rows;
  }
  function status(id, seat='', known=list()) {
    const sessions=known.filter(row=>row.seat===seat);
    id=id || sessions.find(row=>jobs.has(row.id))?.id || sessions[0]?.id;
    if(id && !sessions.some(row=>row.id===id))throw Error('采集会话归属不匹配');
    const active=jobs.get(id);
    const r=id?read(locate(id)):{};
    return {sessions,id,active:active?.id||'',qr:active?.qr||'',notice:notices.get(id)||'',
      heartbeat:active?.heartbeat||0, started:active?.started||0, lastMessageAt:r.lastMessageAt||'', lastBatchAt:r.lastBatchAt||'',
      reason:r.ended||'',code:r.closeCode||0,phase:r.ended||r.connection||'',saved:r.savedMessages||0,
      chats:(r.chats||[]).map(({chat,saved,oldestUTC,coverage})=>({chat,saved,oldestUTC,coverage}))};
  }
  function start(id,seat='',allowed=()=>true,binding,freshPairing=false) {
    if(!allowed() || (seat && !/^[a-f0-9]{64}$/.test(seat)))throw Error('采集授权已失效');
    const existing=list().find(row=>seat && row.seat===seat);
    if(existing && id && existing.id!==id)throw Error('此账号已有绑定会话');
    id ||= existing?.id;
    if(jobs.has(id))throw Error('此账号正在采集');
    const fresh=!id;
    if(fresh)id='local/zhike-live-account-'+randomUUID().replaceAll('-','');
    const dir=locate(id,true);
    if(fresh)mkdirSync(dir);
    const ownerFile=checked(join(dir,'seat.key'));
    const owner=existsSync(ownerFile)?readFileSync(ownerFile,'utf8'):'';
    if(owner && owner!==seat)throw Error('会话已绑定其他账号');
    const r=read(dir);
    if(!fresh && !owner && r.observedAt && !r.ended && Date.now()-Date.parse(r.observedAt)<15000)throw Error('该隔离归档已有活动探针');
    const paired=existsSync(join(dir,'history-reader.vault'));
    if(!paired && !freshPairing && !id.startsWith('local/'))throw Error('该会话缺少本机配对凭据');
    const args=[dir,'--all-private','--desktop-qa'];
    if(freshPairing)args.push('--pair-again');
    else if(paired)args.push('--resume');
    if(r.ended && r.scope==='全部私聊')args.push('--continue-checkpoint');
    if(args.includes('--continue-checkpoint') && !r.timeoutRecoveryUsed && r.demandBatches &&
       r.chats?.some(c=>c.coverage==='旧页等待超时'))args.push('--recover-timeouts');
    const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^ZHIKE_|^NODE_OPTIONS$|^NODE_PATH$/i.test(name)));
    env.ZHIKE_S5_PRIVATE_ARCHIVE='1';
    if(binding){env.ZHIKE_ARCHIVE_SEAT_ID=binding.id;env.ZHIKE_ARCHIVE_EXPECTED=binding.digest;}
    const lease=new DatabaseSync(checked(join(dir,'run-lock.sqlite')));
    let child;
    try {
      lease.exec('BEGIN IMMEDIATE');
      if(seat && !owner)writeFileSync(ownerFile,seat,{flag:'wx'});
      if(seat){writeFileSync(checked(join(dir,'auto.enabled')),seat);args.push('--inline-seat');}
      child=fork(fileURLToPath(new URL('./account-archive-live.mjs',import.meta.url)),args,
      {env,execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
    } catch(error){lease.close();throw error;}
    const job={id,generation:randomUUID(),child,started:Date.now(),heartbeat:0,qr:''};jobs.set(id,job);notices.delete(id);
    const guard=setInterval(()=>{if(!allowed())stop(id);},500);
    guard.unref();
    child.on('message',m=>{
      if(jobs.get(id)!==job || !allowed())return;
      if(seat && typeof m?.verified==='boolean'){job.verified=m.verified;job.heartbeat=Date.now();}
      if(jobs.get(id)===job && typeof m?.qr==='string' && (!m.qr || /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(m.qr)))job.qr=m.qr;
    });
    const end=failed=>{if(jobs.get(id)!==job)return;clearInterval(guard);jobs.delete(id);lease.close();notices.set(id,failed?'归档进程启动或运行失败':'本次归档已结束');};
    child.once('error',()=>end(true));child.once('exit',code=>end(code!==0));
    return status(id,seat);
  }
  function stop(id){const job=jobs.get(id);if(job?.child.connected)job.child.send('stop');}
  async function pairAgain(id,seat,allowed,binding){
    const row=list().find(s=>s.id===id && s.seat===seat);
    if(!row || !seat || !allowed())throw Error('采集账号不可用');
    const job=jobs.get(id);
    if(job){
      await new Promise((resolve,reject)=>{
        const done=()=>{clearTimeout(timer);resolve();};
        const timer=setTimeout(()=>{job.child.off('exit',done);reject(Error('原采集进程仍在退出'));},12000);
        job.child.once('exit',done);
        disable(id,seat);
      });
    }
    return start(id,seat,allowed,binding,true);
  }
  function facts(id,seat){
    const dir=locate(id);
    if(!seat || readFileSync(checked(join(dir,'seat.key')),'utf8')!==seat)throw Error('会话归属不匹配');
    const file=checked(join(dir,'account-archive','archive.sqlite'));
    for(const suffix of ['-wal','-shm','-journal'])checked(file+suffix);
    if(!existsSync(file))return [];
    const archive=new DatabaseSync(file,{readOnly:true,timeout:1000});
    try {
      if(!archive.prepare("SELECT 1 FROM sqlite_master WHERE name='review_facts'").get())return [];
      return archive.prepare('SELECT peer,field,value,source,evidence FROM review_facts ORDER BY peer,field').all();
    } finally{archive.close();}
  }
  function providerScope(id,seat){
    const job=jobs.get(id);
    if(!live(job) || !seat)return null;
    const dir=locate(id);
    if(!existsSync(checked(join(dir,'auto.enabled'))) || readFileSync(checked(join(dir,'seat.key')),'utf8')!==seat)return null;
    const file=checked(join(dir,'account-archive','archive.sqlite'));
    for(const suffix of ['-wal','-shm','-journal'])checked(file+suffix);
    return {generation:job.generation,open:()=>new DatabaseSync(file,{readOnly:true,timeout:1000})};
  }
  function disable(id,seat){
    const dir=locate(id);
    if(!seat || readFileSync(checked(join(dir,'seat.key')),'utf8')!==seat)throw Error('采集账号绑定不匹配');
    const flag=checked(join(dir,'auto.enabled'));
    if(existsSync(flag))unlinkSync(flag);
    stop(id);
  }
  return {list,status,start,pairAgain,stop,disable,facts,providerScope,close(){for(const id of jobs.keys())stop(id);}};
}
