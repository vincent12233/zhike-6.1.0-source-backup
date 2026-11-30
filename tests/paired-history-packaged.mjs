import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
if (!process.argv[2] || process.argv[3] !== '--confirmed-read') throw new Error('Usage: node paired-history-packaged.mjs <stage> --confirmed-read (only after confirming the paired test chat is read)');
const stage=resolve(process.argv[2],'resources/app'),token=randomUUID(),port=29176;
const child=spawn(join(stage,'node.exe'),[join(stage,'server.mjs')],{env:{...process.env,ZHIKE_PORT:String(port),ZHIKE_DATA_DIR:mkdtempSync(join(tmpdir(),'zhike-history-')),ZHIKE_API_TOKEN:token},stdio:'ignore',windowsHide:true});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function call(path,body){const r=await fetch('http://127.0.0.1:'+port+path,{headers:{'Content-Type':'application/json','x-zhike-api-token':token},method:body?'POST':'GET',body:body&&JSON.stringify(body)});const x=await r.json();assert.equal(r.status,200,JSON.stringify(x));return x;}
try {
 for(let i=0;i<30;i++){try{await call('/api/ws/accounts');break}catch(e){if(i===29)throw e;await wait(300)}}
 const path='/api/ws/paired-history?accountId=default';await call(path,{accountId:'default',confirmedRead:true});
 let result;
 for(let i=0;i<65;i++){await wait(1200);result=await call(path);if(result.atHistoryStart||result.phase.includes('失败'))break}
 console.log(JSON.stringify({phase:result.phase,earliestAt:result.earliestAt,stored:result.stored,duplicates:result.duplicates,replayed:result.replayedRecords,replayInserted:result.replayInserted,pages:result.pages}));
 assert(result.atHistoryStart&&result.pages>=1&&result.replayedRecords>0&&result.replayInserted===0&&result.unsupported===0);
}finally{child.kill();}
