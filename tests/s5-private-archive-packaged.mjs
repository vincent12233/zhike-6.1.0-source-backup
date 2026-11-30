import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {fork,spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:net';
const stage=resolve(process.argv[2]), node=join(stage,'resources/app/node.exe');
const root=mkdtempSync(join(tmpdir(),'zhike-desktop-package-smoke-')), temp=join(root,'temp');
const qa=join(root,'Zhike6-S5QA'),dir=join(qa,'private-archives','zhike-live-account-'+randomUUID().replaceAll('-',''));
mkdirSync(temp);mkdirSync(dir,{recursive:true});
const env={...process.env,LOCALAPPDATA:root,TEMP:temp,TMP:temp,ZHIKE_S5_PRIVATE_ARCHIVE:'1'};
const fixture=join(root,'mock.mjs');
writeFileSync(fixture,`import {registerHooks} from 'node:module';
const original = ${JSON.stringify(pathToFileURL(join(stage,'resources/dedicated-directory/node_modules/baileys/lib/index.js')).href)};
const code=\`export * from \${JSON.stringify(original)};
import {EventEmitter} from 'node:events';
export default function(){
 const ev=new EventEmitter(), ws=new EventEmitter();
 const peers=['12025550101@s.whatsapp.net','12025550102@s.whatsapp.net'];
 const record=(id,key,at)=>({key:{id:key,remoteJid:id,fromMe:false},messageTimestamp:at,message:{conversation:'fixture'}});
 setTimeout(()=>ev.emit('connection.update',{qr:'offline-fixture'}),25);
 setTimeout(()=>{ev.emit('connection.update',{connection:'open'});ev.emit('messaging-history.set',{
  chats:[{id:peers[0],unreadCount:2},{id:peers[1]}],messages:peers.map((p,i)=>record(p,'new'+i,300))});},500);
 return {ev,ws,user:{id:'10000@s.whatsapp.net'},end(){},fetchMessageHistory:async(count,key)=>{
  const token='req'+key.id;
  setTimeout(()=>ev.emit('messaging-history.set',{syncType:6,peerDataRequestSessionId:token,
  chats:[{id:key.remoteJid,endOfHistoryTransferType:1}],messages:[record(key.remoteJid,'older',100)]}),50);
  return token;
 }};
}\`;
registerHooks({resolve(spec,ctx,next){return spec==='baileys' && ctx.parentURL?.endsWith('account-archive-live.mjs')?
 {url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true}:next(spec,ctx);}});`);
const worker=fork(join(stage,'resources/dedicated-directory/account-archive-live.mjs'),[dir,'--desktop-qa','--all-private'],{
  execPath:node,execArgv:['--import',pathToFileURL(fixture).href],env,stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
let qr=false;worker.on('message',m=>{if(m?.qr?.startsWith('data:image/png;base64,'))qr=true;});
const done=once(worker,'exit');const report=join(dir,'account-archive/report.json');
try {
  for(let i=0;i<130;i++){if(existsSync(report)&&JSON.parse(readFileSync(report)).savedMessages===4)break;
    if(worker.exitCode!==null)throw Error('Packaged collector exited early');await delay(200);}
  assert.ok(qr);assert.equal(JSON.parse(readFileSync(report)).savedMessages,4);
  worker.send('stop');assert.equal((await done)[0],0);
}finally{if(worker.exitCode===null)worker.kill();}
async function verifyApi(live){
 const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
 const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const token=randomUUID();const child=spawn(node,[join(stage,'resources/app/server.mjs')],{windowsHide:true,stdio:'ignore',
  env:{...env,ZHIKE_S5_PRIVATE_ARCHIVE:live?'1':'0',ZHIKE_S5_QA:'1',ZHIKE_PARENT_PID:String(process.pid),ZHIKE_WS_CAPTURE_TOKEN:randomUUID(),ZHIKE_DATA_DIR:qa,ZHIKE_API_TOKEN:token,ZHIKE_SHUTDOWN_TOKEN:token,ZHIKE_PORT:String(port)}});
 const exit=once(child,'exit'), url='http://127.0.0.1:'+port;
 const headers={'x-zhike-api-token':token};
 try{
   let response;for(let i=0;i<100;i++){try{response=await fetch(url+'/api/qa/private-archive',{headers});break;}catch{if(child.exitCode!==null)throw Error('Packaged sidecar exited early');await delay(100);}}
   assert.equal(response?.status,live?200:403);
   if(live){const s=await response.json();assert.equal(s.saved,4);assert.equal(s.chats.length,2);assert.equal(s.active,'');
     assert.ok(s.chats.every(c=>c.saved===2&&c.oldestUTC.startsWith('1970-01-01T00:01:40')));
     assert.equal((await fetch(url+'/api/qa/private-archive?id='+encodeURIComponent('local/../../other'),{headers})).ok,false);
   }
   assert.equal((await (await fetch(url+'/',{headers})).text()).includes('src="/modules/private-archive-ui.js"'),live);
   assert.equal((await fetch(url+'/modules/private-archive-ui.js',{headers})).status,200);
 }finally{if(child.exitCode===null)child.kill();await exit;}
}
await verifyApi(true);await verifyApi(false);
console.log('Passed: bundled Node, synthetic QR, unread and unknown private histories, older pages, SQLite rows, S5 report API, offline gate and UI resource.');
