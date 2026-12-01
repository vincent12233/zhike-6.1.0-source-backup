// Exercise the installed sidecar and both collector children with an offline transport.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,readdirSync,unlinkSync,cpSync,mkdirSync,symlinkSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
const stage=resolve(process.argv[2]), root=mkdtempSync(join(tmpdir(),'zhike-inline-'));
const app=join(root,'resources/app'),dep=join(root,'resources/dedicated-directory'),data=join(root,'workspace');
mkdirSync(join(root,'temp'),{recursive:true});
mkdirSync(app,{recursive:true});
for(const name of ['server.mjs','modules','migrations','sidecar-write-coordinator.cjs','state-delta.cjs','migration-runner.cjs','test-diagnostics.cjs'])
  cpSync(join(stage,'resources/app',name),join(app,name),{recursive:true});
cpSync(join(stage,'resources/dedicated-directory'),dep,{recursive:true,filter:p=>!p.endsWith('node_modules')});
symlinkSync(join(stage,'resources/dedicated-directory/node_modules'),join(dep,'node_modules'),'junction');
const node=join(stage,'resources/app/node.exe'),worker=join(dep,'account-archive-live.mjs');
const source=readFileSync(worker,'utf8');
assert.ok(source.includes("import makeSocket, {jidNormalizedUser,proto} from 'baileys';"));
const lockReport=join(root,'lock-next-report'), lockObserved=join(root,'lock-observed');
writeFileSync(join(dep,'offline-report-fs.mjs'),`
export * from 'node:fs';
import * as fs from 'node:fs';
export function renameSync(from,to){
  if(String(to).endsWith('report.json') && fs.existsSync(${JSON.stringify(lockReport)}) &&
    fs.readFileSync(${JSON.stringify(lockReport)},'utf8')===process.argv[2]){
    fs.unlinkSync(${JSON.stringify(lockReport)});fs.writeFileSync(${JSON.stringify(lockObserved)},String(process.pid));
    throw Object.assign(Error('Synthetic Windows file in use'),{code:'EPERM'});
  }
  return fs.renameSync(from,to);
}`);
writeFileSync(worker,source.replace("from 'node:fs';","from './offline-report-fs.mjs';").replace("import makeSocket, {jidNormalizedUser,proto} from 'baileys';","import makeSocket from './offline-fixture.mjs';import {jidNormalizedUser,proto} from 'baileys';"));
const now=new Date().toISOString();
const key=id=>createHash('sha256').update(JSON.stringify([id,now])).digest('hex');
writeFileSync(join(dep,'offline-fixture.mjs'),`
import {readFileSync,existsSync,appendFileSync} from 'node:fs';import {join} from 'node:path';import {EventEmitter} from 'node:events';
const protocolFlag=${JSON.stringify(join(root,'protocol-mode'))}, attempts=${JSON.stringify(join(root,'attempts'))};
globalThis.fetch=async url=>{
 if(url!=='https://web.whatsapp.com/sw.js' || !existsSync(protocolFlag))throw Error('Unexpected fixture request');
 return new Response('{"client_revision":1999999999}');
};
export default function({auth,version}){
 const one=readFileSync(join(process.argv[2],'seat.key'),'utf8')===${JSON.stringify(key('one'))};
 const peer=(one?'919000000001':'919000000002')+'@s.whatsapp.net';
 const ev=new EventEmitter(),ws=new EventEmitter();
 if(one && existsSync(protocolFlag)){
   appendFileSync(attempts,String(version[2])+'\\n');
   if(version[2]!==1999999999 || readFileSync(protocolFlag,'utf8')==='reject'){
     setTimeout(()=>ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:405}}}}),40);
     return {ev,ws,end(){}};
   }
 }
 const msg=(id,fromMe,conversation,t)=>({key:{id,remoteJid:peer,fromMe},message:{conversation},messageTimestamp:t});
 const repair=process.argv.includes('--pair-again'),wrong=repair && existsSync(${JSON.stringify(join(root,"wrong"))});
 const owner=(wrong?'10000000009':one?'10000000001':'10000000002')+'@s.whatsapp.net';
 if(!auth.creds.me)setTimeout(()=>ev.emit('connection.update',{qr:'fixture'}),50);
 const openDelay=repair?1300:200;
 setTimeout(()=>{ev.emit('creds.update',{me:{id:owner}});ev.emit('connection.update',{connection:'open'});},openDelay);
 const turns=[msg('question',true,'你是投资者吗？',300),msg('answer',false,one?'是':'不是',310),msg('job',false,'我的职业是医生。',330),msg('city',false,'I live in Mumbai.',332),msg('hobby',false,'我的兴趣是绘画。',335),msg('family',false,'我家有两个孩子。',337),msg('ticket',false,'我跟票买入了AAPL。',340),msg('registration',false,'我已报名读书会。',345),...(one?[msg('age',false,'我今年38岁。',350),msg('yearsQ',true,'你炒股了几年？',355),msg('yearsA',false,'三年',360)]:[])];
 setTimeout(()=>ev.emit('messaging-history.set',{chats:[{id:peer,unreadCount:1,endOfHistoryTransferType:1}],messages:turns}),openDelay+400);
 setTimeout(()=>ev.emit('messages.upsert',{type:'notify',messages:turns}),openDelay+700);
 let seq=0;const timer=setInterval(()=>ev.emit('messages.upsert',{type:'notify',messages:[msg('live'+(++seq),false,'测试增量',400+seq)]}),2100);
 return {ev,ws,user:{id:owner},end(){clearInterval(timer);}};
}`);
const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const token=randomUUID(),base='http://127.0.0.1:'+port;
const env={...process.env,LOCALAPPDATA:root,TEMP:join(root,'temp'),TMP:join(root,'temp'),ZHIKE_DATA_DIR:data,ZHIKE_API_TOKEN:token,
 ZHIKE_PARENT_PID:String(process.pid),ZHIKE_PORT:String(port),ZHIKE_WS_CAPTURE_TOKEN:randomUUID(),ZHIKE_INLINE_PRIVATE_ARCHIVE:'1'};
const flag=join(root,'renaming-report'), hook=join(root,'report-race.mjs');
writeFileSync(hook,`
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const stat=fs.lstatSync, real=fs.realpathSync;
const isPublishing=p=>String(p).endsWith('report.tmp') && fs.existsSync(${JSON.stringify(flag)});
fs.lstatSync=(p,...args)=>isPublishing(p)?stat(String(p).replace(/tmp$/,'json'),...args):stat(p,...args);
fs.realpathSync=Object.assign((p,...args)=>{
  if(isPublishing(p))throw Object.assign(Error('Temporary report has been renamed'),{code:'ENOENT'});
  return real(p,...args);
},real);
syncBuiltinESMExports();
`);
const launch=()=>spawn(node,['--import',pathToFileURL(hook).href,join(app,'server.mjs')],{env,stdio:['ignore','ignore','inherit'],windowsHide:true});
let child=launch(),seed;
async function api(path,body,extra={}){
 const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'x-zhike-api-token':token,'content-type':'application/json',...extra},body:body&&JSON.stringify(body)});
 assert.equal(r.status,200,path+' '+r.status);return r.json();
}
async function until(check){for(let i=0;i<100;i++){const value=await check();if(value)return value;await delay(250);}throw Error('Timed out waiting for '+check.toString());}
async function ready(){await until(()=>api('/api/health').catch(()=>false));}
const path='/api/ws/account-archive';
try{
 await ready();
 const state=await api('/api/state');
 await api('/api/state',{...state,customers:['9000000001','9000000002'].map((phone,i)=>({id:'customer'+i,phone,name:'fixture'+i,note:'人工备注',...(i?{occupation:'人工值',city:'Delhi',manualLockedFields:['city']}:{})}))},{'x-state-version':String(state.version)});
 seed=new DatabaseSync(join(data,'workspace.sqlite'));
 for(const [id,purpose] of [['one','ordinary'],['two','ordinary'],['dedicated','group-monitor']])
   seed.prepare('INSERT INTO ws_accounts(id,purpose,display_name,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,purpose,id,now,now);
 for(const [i,phone] of ['9000000001','9000000002'].entries())
   seed.prepare("INSERT INTO customer_group_memberships(id,account_id,group_jid,customer_id,member_jid,member_phone,status,created_at,updated_at) VALUES(?,'dedicated','789@g.us',?,?,?,'在群',?,?)").run('m'+i,'customer'+i,phone+'@c.us',phone,now,now);
 for(const id of ['one','two'])await api(path,{action:'enable',consent:true,accountId:id});
 await until(async()=>{const a=(await api(path)).accounts.filter(a=>['one','two'].includes(a.id));return a.length===2&&a.every(x=>x.running && x.saved>=3 && x.filing.filled>=1);});
 const overview=await api('/api/collection-overview');
 assert.ok(['one','two'].every(id=>overview.accounts.some(a=>a.name===id && a.phase==='online' && a.archivedMessages>=3)));
 const provider=path+'/provider';
 assert.equal((await api(provider)).enabled,false);
 assert.deepEqual(await api(provider,{action:'claim'}),{});
 await api(provider,{action:'consent',enabled:true});
 // Hold a short archive writer lock while the provider claims its first batch.
 const seatRoot=join(root,'Zhike6-S5QA','private-archives');
 const databases=readdirSync(seatRoot).map(dir=>join(seatRoot,dir,'account-archive','archive.sqlite'));
 const locker=new Worker(`
   const {DatabaseSync}=require('node:sqlite'),{workerData,parentPort}=require('node:worker_threads');
   const dbs=workerData.map(path=>new DatabaseSync(path,{timeout:1000}));
   for(const db of dbs)db.exec('BEGIN EXCLUSIVE');
   parentPort.postMessage('locked');
   setTimeout(()=>{for(const db of dbs){db.exec('ROLLBACK');db.close();}},200);
 `,{eval:true,workerData:databases});
 const released=once(locker,'exit');
 await once(locker,'message');
 const job=await api(provider,{action:'claim'});
 assert.equal((await released)[0],0);
 assert.ok(job.token && job.turns.some(t=>t.role==='客户' && t.text==='我的兴趣是绘画。'));
 assert.deepEqual(await api(provider,{action:'claim'}),{});
 const analysis={summary:'合成测试',confidence:1,businessEvents:[
   {kind:'ticket',subject:'AAPL',direction:'买入',evidence:'我跟票买入了AAPL。'},
   {kind:'registration',subject:'读书会',evidence:'我已报名读书会。'},
   {kind:'registration',subject:'其他活动',evidence:'我已报名读书会。'}],profileFacts:{
   family_context:{state:'known',value:'两个孩子',confidence:1,evidence:'我家有两个孩子',sourceRole:'customer'},
   life_interests:{state:'known',value:['绘画'],confidence:1,evidence:'我的兴趣是绘画',sourceRole:'customer'},
   holdings:{state:'known',value:['股票'],confidence:1,evidence:'我持有股票',sourceRole:'customer'},
   future_plans:{state:'missing',value:'不确定',confidence:0,evidence:'',sourceRole:'customer'}}};
 const result=await api(provider,{action:'finish',token:job.token,output:JSON.stringify(analysis)});
 assert.equal(result.accepted,true);
 assert.equal((await api(provider)).batches,1);
 const other=await api(provider,{action:'claim'});assert.ok(other.token);
 await api(provider,{action:'consent',enabled:false});
 const stale=await fetch(base+provider,{method:'POST',headers:{'x-zhike-api-token':token,'content-type':'application/json'},
   body:JSON.stringify({action:'finish',token:other.token,output:JSON.stringify(analysis)})});
 assert.equal(stale.status,409);
 const customers=(await api('/api/state')).customers;
 assert.equal(customers.filter(c=>c.life_interests?.includes('绘画')).length,1);
 const enriched=customers.find(c=>c.life_interests?.includes('绘画'));
 assert.equal(enriched.family_context,'两个孩子');assert.equal(enriched.note,'人工备注');
 const services=await api('/api/gpt/services?customerId='+enriched.id);
 assert.equal(services.customerStatus,'已匹配授权会话');
 assert.ok(services.coverage.length===1 && services.coverage[0].messages>=3 && services.coverage[0].earliest);
 assert.ok(services.evidence.some(e=>e.field==='family_context'));
 assert.ok(services.accounts.some(a=>a.service==='普通 WS'&&a.messages>=3));
 assert.ok(!/绘画|两个孩子|@s.whatsapp.net|测试显示名|seat.key/.test(JSON.stringify(services)));
 assert.equal((await api('/api/gpt/services?customerId=missing')).coverage,undefined);
 const membershipList=await api('/api/gpt/deposit-groups',{ids:[enriched.id]});
 assert.deepEqual(membershipList.groups.map(g=>[g.customerId,g.groupId]),[[enriched.id,'789@g.us']]);
 assert.deepEqual((await api('/api/gpt/deposit-groups',{ids:['missing']})).groups,[]);
 const business=await api('/api/state');
 assert.equal(business.tickets.length,1);assert.equal(business.tickets[0].customerId,enriched.id);
 assert.equal(business.tickets[0].status,'客户自述');assert.equal(business.tickets[0].product,'AAPL');
 assert.equal(business.registrations.length,1);assert.equal(business.registrations[0].customerId,enriched.id);
 assert.equal(business.registrations[0].source,'读书会');assert.equal(business.registrations[0].status,'客户自述');
 assert.ok(customers.every(c=>!c.holdings && !c.future_plans));
 console.log('Passed: collection overview and both live archive states agree; production model consent, scoped claim, unsupported fields blank, verified interest, late result rejected on revocation.');
 for(const [i,investor] of [true,false].entries()){
   const c=customers.find(x=>x.id==='customer'+i);assert.equal(c.investor,investor);assert.equal(c.city,i?'Delhi':'Mumbai');assert.equal(c.occupation,i?'人工值':'医生');
   if(!i){assert.equal(c.age,38);assert.equal(c.investment_years,3);}else assert.equal(c.investment_years,undefined);
 }
 const evidence=seed.prepare("SELECT source_text FROM ai_customer_field_evidence WHERE analysis_id LIKE 'inline-private:%' AND field_name='investor'").all();
 assert.equal(evidence.length,2);assert.ok(evidence.every(e=>e.source_text.includes('助理：你是投资者吗？') && e.source_text.includes('客户：')));
 // Status after stopping must not inspect another collector's transient write files.
 writeFileSync(flag,'');
 const stopped=await api(path,{action:'stop',accountId:'one'});
 (await import('node:fs')).unlinkSync(flag);
 const before=stopped.accounts.find(a=>a.id==='two').saved;
 await until(async()=>{const list=(await api(path)).accounts;return !list.find(a=>a.id==='one').running&&list.find(a=>a.id==='two').saved>before;});
 const seatDir=readdirSync(seatRoot).map(name=>join(seatRoot,name)).find(dir=>readFileSync(join(dir,'seat.key'),'utf8')===key('one'));
 const otherDir=readdirSync(seatRoot).map(name=>join(seatRoot,name)).find(dir=>readFileSync(join(dir,'seat.key'),'utf8')===key('two'));
 writeFileSync(lockReport,otherDir);
 await until(()=>existsSync(lockObserved));
 const originalPid=Number(readFileSync(lockObserved,'utf8'));
 const baseline=(await api(path)).accounts.find(a=>a.id==='two').saved;
 await until(async()=>{
   process.kill(originalPid,0);
   const peer=(await api(path)).accounts.find(a=>a.id==='two');
   assert.equal(peer.runtimePhase,'online');
   return peer.saved>baseline;
 });
 const oldReport=join(seatDir,'account-archive','report.json');
 const historical=JSON.parse(readFileSync(oldReport));delete historical.ended;historical.connection='已连接';
 writeFileSync(oldReport,JSON.stringify(historical));
 const account=async id=>(await api(path+'?accountId='+id)).accounts.find(a=>a.id===id);
 assert.equal((await account('one')).phase,'已停止');
 const vault=join(seatDir,'history-reader.vault'), prior=readFileSync(vault);
 writeFileSync(join(root,'wrong'),'');
 await api(path,{action:'repair',accountId:'one',consent:true});
 await until(async()=> (await account('one')).qr?.startsWith('data:image/png;base64,'));
 assert.equal((await account('two')).runtimePhase,'online');
 await until(async()=> (await account('one')).runtimePhase==='relink');
 assert.deepEqual(readFileSync(vault),prior);
 unlinkSync(join(root,'wrong'));
 await api(path,{action:'repair',accountId:'one',consent:true});
 await until(async()=> (await account('one')).runtimePhase==='online');
 assert.equal((await account('one')).saved>=historical.savedMessages,true);
 assert.notDeepEqual(readFileSync(vault),prior);
 await api(path,{action:'repair',accountId:'one',consent:true});
 await until(async()=> (await account('one')).runtimePhase==='qr');
 assert.equal((await account('two')).runtimePhase,'online');
 await until(async()=> (await account('one')).runtimePhase==='online');
 await api(path,{action:'stop',accountId:'one'});
 await until(async()=> !(await account('one')).running);
 console.log('Passed: stale report stays offline; re-pair stopped and active seats; wrong device preserves vault; verified device retains archive; other account stays online.');
 child.kill();await once(child,'exit');await delay(1200);child=launch();await ready();
 try{await until(async()=>{const a=(await api(path)).accounts;return !a.find(x=>x.id==='one').enabled && a.find(x=>x.id==='two').running && a.find(x=>x.id==='two').filing.filled>=1;});}
 catch(error){console.error('Synthetic restart status',JSON.stringify((await api(path)).accounts.map(({id,enabled,running,phase,filing,saved})=>({id,enabled,running,phase,filing,saved}))));throw error;}
 assert.equal(seed.prepare("SELECT COUNT(*) n FROM ai_customer_field_evidence WHERE analysis_id LIKE 'inline-private:%' AND field_name='investor'").get().n,2);
 const mode=join(root,'protocol-mode'),attempts=join(root,'attempts');
 writeFileSync(mode,'recover');
 await api(path,{action:'repair',accountId:'one',consent:true});
 await until(async()=> (await account('one')).runtimePhase==='qr');
 await until(async()=> (await account('one')).runtimePhase==='online');
 writeFileSync(mode,'reject');
 await api(path,{action:'repair',accountId:'one',consent:true});
 await until(async()=> (await account('one')).runtimePhase==='rejected');
 await delay(5500);
 assert.deepEqual(readFileSync(attempts,'utf8').trim().split(/\s+/),['1056643362','1999999999','1056643362','1999999999']);
 assert.equal((await account('two')).runtimePhase,'online');
 console.log('Passed: handshake uses the validated revision, one 405 recovery, persistent rejection pauses the seat, other seat remains online.');
 console.log('Passed: two concurrent accounts, unread history, live increment, same-page status, contextual investor yes/no, protected manual values, two-message evidence, independent stop, restart and idempotent filing.');
}finally{seed?.close();if(child.exitCode===null){child.kill();await once(child,'exit');}}
