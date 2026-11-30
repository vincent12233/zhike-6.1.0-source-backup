import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {proto} from 'baileys';
import {normalizeHistoryText} from './history-records.mjs';
import {textEvidence} from './ordinary-history.mjs';
import filing from '../app/modules/ordinary-dialog-filing.cjs';
import core from '../app/modules/ws-workbench-core.js';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function archiveProvider(root,seats,match,file){
  const consentFile=join(root,'archive-provider-consent.json');
  let ledger,active,rotation=0,notice='';
  function enabled(){
    try{return JSON.parse(readFileSync(consentFile,'utf8')).scope==='matched-private-v1';}catch{return false;}
  }
  function database(){
    if(!ledger){
      ledger=new DatabaseSync(join(root,'archive-provider-ledger.sqlite'));
      ledger.exec('CREATE TABLE IF NOT EXISTS progress(scope TEXT PRIMARY KEY,cursor INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, after INTEGER NOT NULL DEFAULT 0, batches INTEGER NOT NULL DEFAULT 0)');
    }
    return ledger;
  }
  function consent(on){
    writeFileSync(consentFile+'.tmp',JSON.stringify({scope:on?'matched-private-v1':'disabled'}));
    renameSync(consentFile+'.tmp',consentFile);
    active=null; notice='';
    return status();
  }
  function status(){
    const states=ledger||existsSync(join(root,'archive-provider-ledger.sqlite'))?database().prepare('SELECT COALESCE(SUM(batches),0) AS batches,COUNT(*) FILTER(WHERE attempts>=3) AS failed FROM progress').get():{batches:0,failed:0};
    return {enabled:enabled(),processing:!!active && active.until>Date.now(),notice,...states};
  }
  function readBatch(db,seat,peer,cursor){
    const rows=db.prepare('SELECT r.seq,m.body FROM provider_rows r JOIN messages m ON m.rowid=r.seq AND m.peer=r.peer WHERE r.peer=? AND r.seq>? ORDER BY r.seq LIMIT 20').all(peer,cursor);
    const messages=[];
    let size=0;
    for(const row of rows){
      const m=proto.WebMessageInfo.decode(row.body),record=normalizeHistoryText(seat.key,m);
      if(!record)throw Error('归档消息证据已变更');
      if(size+record.body.length>8000)break;
      size+=record.body.length;
      messages.push({seq:row.seq,account_id:seat.account.id,conversation_id:peer,id:record.direction+':'+record.messageId,
        original_text:record.body,created_at:record.sentAt,direction:m.key.fromMe?'send':'receive',
        data_json:JSON.stringify({source:'ordinary-linked-history',provenance:textEvidence(m),bodyAttribution:m.key.fromMe?'':'direct-author'})});
    }
    return messages;
  }
  function claim(){
    if(!enabled() || active?.until>Date.now())return {};
    active=null;
    const candidates=seats();
    for(let i=0;i<candidates.length;i++){
      const index=(rotation+i)%candidates.length,seat=candidates[index],db=seat.open();
      try{
        for(const {peer,last} of db.prepare('SELECT peer,MAX(seq) last FROM provider_rows GROUP BY peer').iterate()){
          const customer=match(seat.account,peer);
          if(!customer)continue;
          const scope=hash([seat.key,peer,customer]);
          const state=database().prepare('SELECT * FROM progress WHERE scope=?').get(scope);
          const cursor=state?.cursor||0;
          if(last<=cursor || state?.after>Date.now() || state?.attempts>=3)continue;
          const messages=readBatch(db,seat,peer,cursor);
          if(!messages.length)continue;
          const end=messages.at(-1).seq;
          if(!messages.some(m=>m.direction==='receive')){
            database().prepare('INSERT INTO progress(scope,cursor) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET cursor=excluded.cursor').run(scope,end);
            continue;
          }
          const until=Date.now()+180000;
          database().prepare('INSERT INTO progress(scope,attempts,after) VALUES(?,1,?) ON CONFLICT(scope) DO UPDATE SET attempts=attempts+1,after=excluded.after').run(scope,until);
          active={token:randomUUID(),until,scope,account:seat.account.id,key:seat.key,generation:seat.generation,peer,customer,cursor,end,digest:hash(messages)};
          rotation=index+1;notice='';
          return {token:active.token,turns:messages.map(m=>({role:m.direction==='receive'?'客户':'助理',text:m.original_text}))};
        }
      }finally{db.close();}
    }
    return {};
  }
  function finish({token,output,failed}){
    if(!enabled() || !active || token!==active.token || active.until<=Date.now())throw Error('分析任务已失效');
    const job=active;active=null;
    const seat=seats().find(s=>s.key===job.key && s.generation===job.generation);
    if(!seat || match(seat.account,job.peer)!==job.customer)throw Error('分析授权或客户归属已变化');
    if(failed || typeof output!=='string' || !core.validateWsAnalysisOutput(output)){
      notice='模型请求失败或结果无效，已保留进度';return {accepted:false};
    }
    const db=seat.open();
    try{
      const rows=readBatch(db,seat,job.peer,job.cursor).filter(m=>m.seq<=job.end);
      if(hash(rows)!==job.digest)throw Error('归档消息已变化');
      const analysis=core.parseAiResult(output);
      const facts=filing.ordinaryAiFacts(rows,seat.account.id,job.peer,analysis);
      file(seat.account,Object.entries(facts).map(([field,f])=>({field,peer:job.peer,value:JSON.stringify(f.value),
        evidence:f.evidence,source:JSON.stringify(f.questionMessageId?[f.sourceMessageId,f.questionMessageId]:[f.sourceMessageId]),providerGrounded:true,confidence:f.confidence})),seat.key,
        filing.ordinaryBusinessEvents(rows,seat.account.id,job.peer,analysis));
      database().prepare('UPDATE progress SET cursor=?, attempts=0,after=0,batches=batches+1 WHERE scope=?').run(job.end,job.scope);
      notice='';return {accepted:true};
    }finally{db.close();}
  }
  return {status,consent,claim,finish,close(){ledger?.close();}};
}
