'use strict';

const {profileText, optionalInvestor} = require('./hot-chat-profile-core.js');
const core = require('./ws-workbench-core.js');
const autoFilingConfidence = 0.85;

function questionField(text) {
  const q = text.trim().replace(/[？?]$/u, '').trim().replace(/^请问[，, ]*/u, '');
  if (/^(?:(?:你|您)?(?:目前|现在)?(?:是(?:股民|投资者|投资人)吗|是不是(?:股民|投资者|投资人)|是否(?:是|为)(?:股民|投资者|投资人)|炒股吗)|are you (?:an investor|a stock investor|an equity investor))$/iu.test(q)) return 'investor';
  if(/^(?:(?:你|您)(?:目前|现在)?(?:住在|居住在|常住在?|在)(?:哪个|哪座)城市|(?:which|what) city do you (?:currently )?(?:live|reside) in)$/iu.test(q))return 'city';
  if (/^(?:(?:你|您)?(?:投资|炒股|入市)(?:有|了)?(?:多久|几年|多少年)(?:了)?|how (?:long have you been investing|many years have you been investing))$/iu.test(q)) return 'investment_years';
}

function answerValue(field, text) {
  const reply = text.trim().replace(/[。.!！]$/u, '').trim();
  if (field==='city')return core.cityName(reply)||undefined;
  if (field === 'investor') {
    if (/^(?:是|是的|对|对的|yes)$/iu.test(reply)) return true;
    if (/^(?:不是|不是的|不炒股|no)$/iu.test(reply)) return false;
  }
  if (field === 'investment_years') {
    const years = /^([1-9]\d?)\s*(?:年(?:了)?|years?)$/iu.exec(reply);
    if (years) return Number(years[1]);
    const chinese = /^([一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])年(?:了)?$/u.exec(reply);
    if (chinese) {
      const digit = value => value === '两' ? 2 : '〇一二三四五六七八九'.indexOf(value);
      const [tens,ones] = chinese[1].split('十');
      if (ones === undefined) return digit(tens);
      return 10 * (tens ? digit(tens) : 1) + (ones ? digit(ones) : 0);
    }
  }
}

function verifiedTurns(messages, accountId, conversationId) {
  const scoped = new Map();
  for (const row of messages) {
    if (row.account_id !== accountId || row.conversation_id !== conversationId || !row.id || scoped.has(row.id)) continue;
    let meta;
    try { meta = JSON.parse(row.data_json); } catch { continue; }
    if (meta?.source === 'ordinary-linked-history' || meta?.source === 'ws-webview2') scoped.set(row.id,{row,meta});
  }
  const turns = [...scoped.values()];
  const exchanges = [];
  function consider(question, answer) {
    if (question?.row.direction === 'send' && answer.row.direction === 'receive' && answer.meta.bodyAttribution === 'direct-author') {
      exchanges.push({question:question.row,answer:answer.row});
    }
  }

  // 设备历史按消息的发送时间排列。同秒并列和长时间间隔不具有明确的问答关系。
  const device = turns.filter(turn=>turn.meta.source === 'ordinary-linked-history')
    .map(turn=>({...turn,time:Date.parse(turn.row.created_at)}));
  if (device.every(turn=>Number.isFinite(turn.time))) {
    device.sort((a,b)=>a.time-b.time);
    for (let i=1; i<device.length; i++) {
      const q=device[i-1], a=device[i], proof=q.meta.provenance;
      if (device[i-2]?.row.direction === 'send' && q.time-device[i-2].time <= 300000) continue;
      if (a.time <= q.time || a.time-q.time > 300000 || device[i-2]?.time === q.time || device[i+1]?.time === a.time) continue;
      if (proof?.is_from_me === true && proof.is_forwarded === false && proof.has_quoted_msg === false &&
          ['chat','extendedTextMessage'].includes(proof.msg_type)) consider(q,a);
    }
  }
  // 网页可向上翻页。只使用同一回执中经过核验的相邻气泡，不按到库时间猜测。
  const web = turns.filter(turn=>turn.meta.source === 'ws-webview2');
  const byExternal = new Map(web.map(turn=>[turn.row.external_id,turn]));
  for (const answer of web) {
    if (answer.row.previousQuestionExternalId) consider(byExternal.get(answer.row.previousQuestionExternalId),answer);
  }
  return {turns,exchanges};
}

// 模型负责理解自然问答；服务端只核对原文与归属，核对通过的问答随分析结果交给操作员审核。
function dialogReviewCandidates(messages, accountId, conversationId, facts) {
  const {exchanges} = verifiedTurns(messages,accountId,conversationId);
  const candidates = [];
  for (const [field,fact] of Object.entries(facts || {})) {
    if (!core.validProfileFact(field,fact) ||
        fact.state !== 'known' || fact.sourceRole !== 'customer' || !fact.questionEvidence ||
        !fact.evidence.trim() || fact.value == null || String(fact.value).trim() === '') continue;
    const matches = exchanges.filter(({question,answer}) => question.original_text.trim() === fact.questionEvidence.trim() &&
      answer.original_text.trim() === fact.evidence.trim());
    if (matches.length !== 1) continue;
    const [{question,answer}] = matches;
    candidates.push({field,fact,questionId:question.id,answerId:answer.id,
      evidence:'助理：'+question.original_text.trim()+'\n客户：'+answer.original_text.trim()});
  }
  return candidates;
}

function ordinaryDialogAnalysis(messages, accountId, conversationId, verification) {
  const {turns,exchanges} = verifiedTurns(messages,accountId,conversationId);
  const pairs = new Map();
  for (const {question,answer} of exchanges) {
    const field = questionField(question.original_text);
    const value = field && answerValue(field,answer.original_text);
    if (value !== undefined) pairs.set(answer.id,{field,value,questionMessageId:question.id});
  }
  // 明确的自述也参与同字段冲突核对，避免早先的肯定短答掩盖后来的否定。
  for (const {row,meta} of turns) {
    if (row.direction !== 'receive' || meta.bodyAttribution !== 'direct-author') continue;
    const statement = row.original_text.trim().replace(/[。.!！]$/u, '');
    if (/^我(?:是|不是)(?:股民|投资者|投资人)$/u.test(statement)) pairs.set(row.id,{field:'investor',value:statement.startsWith('我是')});
  }
  return core.explicitDirectProfileFacts(turns.map(turn=>turn.row),pairs,verification);
}

// 语义分类来自已完成的分析。自动写入只使用能回溯到本账号一条客户原话的值。
function ordinaryAiFacts(messages,accountId,conversationId,analysis) {
  const inbound = messages.filter(row=>{
    if (row.direction !== 'receive' || row.account_id !== accountId || row.conversation_id !== conversationId) return false;
    const meta=JSON.parse(row.data_json);
    return meta.bodyAttribution === 'direct-author' && !meta.previewOnly && !meta.retentionClearedAt;
  });
  const direct = core.groundedWsAnalysisFacts(analysis.profileFacts,inbound,autoFilingConfidence,true);
  const candidate=analysis.profileFacts?.city;
  if(candidate?.questionEvidence && candidate.confidence>=autoFilingConfidence){
    const [pair]=dialogReviewCandidates(messages,accountId,conversationId,{city:candidate});
    if(pair && questionField(candidate.questionEvidence)==='city' && core.cityName(candidate.value,true) &&
       candidate.evidence.trim().replace(/[。.!！]$/u,'')===candidate.value && inbound.some(row=>row.id===pair.answerId)){
      direct.city={...candidate,evidence:pair.evidence,sourceMessageId:pair.answerId,questionMessageId:pair.questionId};
    }
  }
  if (!Object.keys(direct).length) return {};
  const disputed = new Set();
  const declared = ordinaryDialogAnalysis(messages,accountId,conversationId,{disputed,groundedOccupation:direct.occupation?.value});
  if (disputed.has('*')) return {};
  const facts={};
  for (const [field,fact] of Object.entries(direct)) {
    let value=fact.value;
    if (Array.isArray(value) ? !value.length || value.some(item=>!profileText(item)) : !profileText(value)) continue;
    if (field==='is_investor') {
      value=optionalInvestor(value);
      if (value===null) continue;
    }
    if (field==='age' || field==='investment_years') {
      value=Number(value);
      if (!Number.isInteger(value) || value<0 || value>120) continue;
    }
    // 这些字段已有跨消息冲突判定，单条被引用的来信不能推翻其结论。
    const key=field==='is_investor'?'investor':field;
    if (disputed.has(key) || (declared[key] && String(declared[key].value).toLowerCase() !== String(value).toLowerCase())) continue;
    facts[key]={...fact,value};
  }
  return facts;
}
// An event records the customer's own statement, never an independently verified trade or payment.
function ordinaryBusinessEvents(messages,accountId,peer,analysis) {
  const {turns,exchanges}=verifiedTurns(messages,accountId,peer);
  const inbound=turns.filter(({row,meta})=>row.direction==='receive' && meta.bodyAttribution==='direct-author'
    && meta.provenance?.evidence==='direct_text_non_forwarded' && !meta.previewOnly && !meta.retentionClearedAt);
  const result=[];
  for(const candidate of analysis.businessEvents || []){
    if(!candidate || typeof candidate.subject!=='string' || typeof candidate.evidence!=='string')continue;
    const subject=candidate.subject.trim();
    if(!/^[\p{L}\p{N}][\p{L}\p{N} .&_-]{0,63}$/u.test(subject) || /如果|但是|打算|想要|取消|没有|\b(?:if|but|not|unless)\b/iu.test(subject))continue;
    const matches=inbound.filter(({row})=>row.original_text.trim()===candidate.evidence.trim() && (!candidate.questionEvidence ||
      exchanges.some(({question,answer})=>answer.id===row.id && question.original_text.trim()===candidate.questionEvidence)));
    if(matches.length!==1)continue;
    const row=matches[0].row,statement=row.original_text.trim().replace(/[。.!！]$/u,'').trim();
    const ticket=candidate.kind==='ticket';
    if(candidate.questionEvidence){
      if(!/^(是|是的|对|已报名|报了|买了|卖了|yes)$/iu.test(statement))continue;
      const q=candidate.questionEvidence.trim().replace(/[?？]$/u,'');
      const question=ticket ? /^(?:你|您)(?:已经|已)?(?:跟票|按(?:你|您|我)的建议)(买入|卖出)(?:了)?\s*(.+?)(?:了)?吗$/u.exec(q)
        : candidate.kind==='registration' && /^(?:你|您)(?:已经|已)?报名(?:了)?\s*(.+?)(?:了)?吗$/u.exec(q);
      if(!question || (ticket ? question[1]!==candidate.direction || question[2]!==subject : question[1]!==subject))continue;
      if(!/^(是|是的|对|yes)$/iu.test(statement) &&
          !(ticket ? statement===(candidate.direction==='买入'?'买了':'卖了') : /^(已报名|报了)$/u.test(statement)))continue;
      const exchange=exchanges.find(({answer,question})=>answer.id===row.id && question.original_text.trim()===candidate.questionEvidence);
      result.push({kind:candidate.kind,subject,direction:ticket?candidate.direction:'',peer,source:row.id,questionId:exchange.question.id,reportedAt:row.created_at});
      continue;
    }
    const match=ticket ? /^(?:我(?:已(?:经)?)?(?:跟票|跟随(?:你|您)的建议|按(?:你|您)的建议)\s*(买入|卖出)(?:了)?\s*(.+)|I (bought|sold) (.+) (?:following|on) your recommendation)$/iu.exec(statement)
      : candidate.kind==='registration' && /^(?:我(?:已(?:经)?)?报名了\s*(.+)|我已(?:经)?报名\s*(.+)|I (?:have )?(?:registered|signed up) for (.+))$/iu.exec(statement);
    if(!match)continue;
    const observed=ticket?(match[2]||match[4]):(match[1]||match[2]||match[3]);
    const direction=ticket?(match[1]||(/^bought$/i.test(match[3])?'买入':'卖出')):'';
    if(observed.trim()!==subject || (ticket && candidate.direction!==direction) || !Number.isFinite(Date.parse(row.created_at)))continue;
    result.push({kind:candidate.kind,subject,direction,peer,source:row.id,reportedAt:row.created_at,evidence:row.original_text});
  }
  return result;
}
module.exports = {ordinaryBusinessEvents,ordinaryDialogAnalysis,dialogReviewCandidates,ordinaryAiFacts,autoFilingConfidence};
