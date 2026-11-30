'use strict';
const {createHash} = require('node:crypto');
const core = require('./ws-workbench-core.js');
const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fail = message => { throw Object.assign(new Error(message), {status:422}); };
const fieldLabels = {age:'年龄',occupation:'职业',investment_years:'投资年限'};

function parseExport(input) {
  if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input)>2*1024*1024) fail('请选择 2 MB 以内的 WhatsApp 私聊 TXT 文件。');
  const content = input.replace(/^\uFEFF/,'').replace(/[\u200e\u200f\u202a-\u202e]/g,'').replace(/\r\n?/g,'\n');
  const stamp = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}[,\s]+.{0,9}\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f]*(?:am|pm))?$/i;
  const rows=[], speakers=new Set();
  let current;
  for (const line of content.split('\n')) {
    const head=line.match(/^(?:\[([^\]]{8,50})\]\s*|(.{8,50}?)\s+-\s+)(.*)$/);
    if (!head || !stamp.test((head[1]||head[2]).trim())) {
      if(current && line.trim()) current.body+='\n'+line;
      continue;
    }
    current=null;
    const msg=head[3].match(/^([^:：\n]{1,120})[:：]\s*(.+)$/);
    if (!msg) {
      if (/group|创建.*群|加入.*群|群组|添加了|群聊/i.test(head[3])) fail('仅支持一对一私聊，请选择私聊导出文件。');
      continue;
    }
    const speaker=msg[1].trim();
    speakers.add(speaker);
    if (speakers.size>2 || rows.length>=30000) fail('文件超过私聊人数或记录数上限。');
    current={stamp:(head[1]||head[2]).trim(),speaker,body:msg[2].trim()};
    rows.push(current);
  }
  if (!rows.length) fail('没有识别出带日期、时间和发言人的 WhatsApp 聊天记录。');
  if (rows.some(row=>row.body.length>16000)) fail('单条消息过长，请拆分后再导入。');
  return {rows,speakers:[...speakers]};
}

function importTranscript(db, input, services) {
  const {accountId,peer,action}=input;
  if (!['speakers','preview','apply'].includes(action)) fail('导入步骤无效。');
  const {rows,speakers}=parseExport(input.text);
  if(action==='speakers') return {speakers,messages:rows.length};
  const digits=String(input.phone || '').replace(/[\s()-]/g,'').replace(/^\+/,'');
  if(!/^[1-9]\d{7,14}$/.test(digits) || !speakers.includes(peer)) fail('请填写客户的完整国际号码并选择文件中的客户发言人。');
  const phone=services.normalizePhone(digits);
  if (/^\+?[\d\s()-]{8,}$/.test(peer) && services.normalizePhone(peer)!==phone) fail('所选发言人的号码与客户号码不一致。');
  const external='import:'+digits;
  const now=new Date().toISOString();
  db.exec(action==='apply'?'BEGIN IMMEDIATE':'BEGIN');
  try {
    const hits=db.prepare('SELECT id,name FROM customers WHERE phone_normalized=? AND deleted=0 LIMIT 2').all(phone);
    if(hits.length!==1) fail(hits.length?'号码对应多位客户，请先在客户中心核对。':'客户中心未找到此号码，请核对完整号码。');
    const hit=hits[0];
    if(services.conflict(phone,hit.id)) fail('该号码存在身份冲突，暂不能补档。');
    const existing=db.prepare('SELECT id,customer_id FROM ws_conversations WHERE account_id=? AND external_id=?').get(accountId,external);
    if(existing && existing.customer_id!==hit.id) fail('先前导入记录与当前客户不一致。');
    const conversation=existing?.id || 'txt-'+hash(accountId,external);
    const occurrences=new Map();
    const messages=rows.map(row=>{
      const key=hash(accountId,external,row.speaker,row.stamp,row.body);
      const ordinal=(occurrences.get(key)||0)+1;
      occurrences.set(key,ordinal);
      return {...row,id:'txt-'+hash(key,ordinal),direction:row.speaker===peer?'receive':'send',
        original_text:row.body,data:{bodyAttribution:'direct-author'}};
    });
    // TXT 不提供设备作者证明。用户须核对发言人与原句，确认后方可将候选写入。
    const facts=core.explicitDirectProfileAnalysis(messages)?.profileFacts || {};
    const state=services.readState();
    const customer=state.customers.find(c=>c.id===hit.id && !c.deleted);
    if(!customer) fail('客户档案已变更，请重新预览。');
    const locked=new Set([...(customer.manualLockedFields||[]),...(customer.aiLockedFields||[])]);
    const fields=Object.entries(facts).filter(([key])=>Object.hasOwn(fieldLabels,key) &&
      (key==='investment_years'?[key,'investmentYears']:[key]).every(k=>!locked.has(k) && !String(customer[k]??'').trim()))
      .map(([field,fact])=>({field,label:fieldLabels[field],value:field==='occupation'?fact.value:Number(fact.value),evidence:fact.evidence,messageId:fact.sourceMessageId}));
    const token=hash(accountId,hit.id,peer,digits,input.text,fields);
    const result={customerName:hit.name||'未命名客户',messages:rows.length,fields,token};
    if(action==='apply') {
      // 上次提交的原文已写入时仍允许重放；新的可写字段始终需要对应预览。
      if(input.token!==token) {
        const prior=db.prepare('SELECT direction FROM ws_messages WHERE id=? AND account_id=? AND conversation_id=?');
        if(existing && !fields.length && messages.every(m=>prior.get(m.id,accountId,conversation)?.direction===m.direction)) {
          db.exec('COMMIT');
          return {...result,added:0,filled:0};
        }
        fail('预览已变更，请重新核对后再导入。');
      }
      if(!existing) db.prepare('INSERT INTO ws_conversations(id,account_id,external_id,title,customer_id,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(conversation,accountId,external,hit.name || peer,hit.id,JSON.stringify({source:'ordinary-txt-import',conversationType:'direct'}),now,now);
      const save=db.prepare('INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
      let added=0;
      const previous=db.prepare('SELECT direction FROM ws_messages WHERE id=?');
      for(const m of messages) {
        const meta={source:'ordinary-txt-import',importTimestamp:m.stamp,timestampSource:'unparsed',sentAtKnown:false};
        added+=save.run(m.id,accountId,conversation,m.id,m.direction,m.body,JSON.stringify(meta),now,now).changes;
        if(previous.get(m.id).direction!==m.direction) fail('相同记录上次选择了不同的发言人，本次未导入。');
      }
      const insert=db.prepare("INSERT INTO ai_customer_field_evidence(id,customer_id,conversation_id,analysis_id,field_name,value_json,confidence,source_text,status,created_at,updated_at,source_msg_id,evidence_tag) VALUES(?,?,?,?,?,?,1,?,'accepted',?,?,?,'operator_confirmed_import') ON CONFLICT(customer_id,analysis_id,field_name) DO NOTHING");
      let filled=0;
      for(const f of fields) {
        if(insert.run('txt-'+hash(hit.id,f.messageId,f.field),hit.id,conversation,'ordinary-import:'+f.messageId,f.field,JSON.stringify(f.value),f.evidence,now,now,f.messageId).changes) {
          customer[f.field]=f.value;
          filled++;
        }
      }
      if(filled) services.writeCustomer(state,customer);
      Object.assign(result,{added,filled});
    }
    db.exec('COMMIT');
    return result;
  } catch(error) {db.exec('ROLLBACK');throw error;}
}
module.exports={parseExport,importTranscript};
