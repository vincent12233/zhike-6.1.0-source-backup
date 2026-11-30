import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
const dir=mkdtempSync(join(tmpdir(),'ordinary-filing-test-'));
const mock=join(dir,'mock.mjs');
writeFileSync(mock,`import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
globalThis.socket=()=>{
  const ev=new EventEmitter(), peer='919000000001@s.whatsapp.net';
  const snapshot={isLatest:true,progress:100,chats:[{id:peer,unreadCount:0,endOfHistoryTransferType:1}],messages:[{key:{remoteJid:peer,id:'fixture',fromMe:false},messageTimestamp:1700000000,message:{extendedTextMessage:{text:'我的职业是数据工程师。我今年32岁。',contextInfo:{expiration:86400,forwardingScore:0,isForwarded:false}}}}]};
  const other='919000000002@s.whatsapp.net',unread='919000000003@s.whatsapp.net';
  snapshot.chats.push({id:other,unreadCount:0},{id:unread,unreadCount:1});
  for(const id of [other,unread]) snapshot.messages.push({...snapshot.messages[0],key:{...snapshot.messages[0].key,remoteJid:id}});
  const lid='700001@lid',secondLid='700002@lid',secondPhone='919000000004@s.whatsapp.net';
  snapshot.chats[0].id=lid;
  snapshot.messages[0].key.remoteJid=lid;
  snapshot.chats.push({id:secondLid,unreadCount:0});
  snapshot.messages.push({...snapshot.messages[0],key:{...snapshot.messages[0].key,remoteJid:secondLid}});
  const requestKeys=[];
  process.on('message', command=>{
    if(command==='retry-incomplete-boundary'){
      ev.emit('messaging-history.set',{chats:[{id:peer,unreadCount:0,endOfHistoryTransferType:1}],messages:[]});
      setImmediate(()=>process.send({requestKeys}));
      return;
    }
    if(command==='dialog-turns'){
      const turns=[['q-stock',true,'你是股民吗？'],['a-stock',false,'是'],['q-years',true,'投资多久？'],['a-years',false,'3年']];
      ev.emit('messaging-history.set',{chats:[{id:peer,unreadCount:0}],messages:turns.map(([id,fromMe,conversation],i)=>({
        key:{remoteJid:peer,id,fromMe},message:{conversation},messageTimestamp:1700100000+i
      })).reverse()});
      return;
    }
    if(command==='retain-outgoing-and-disconnect'){
      const peer='919000000100@s.whatsapp.net';
      ev.emit('messaging-history.set',{chats:[{id:peer,unreadCount:0}],messages:[
        {key:{remoteJid:peer,id:'ABCDEF0123456789',fromMe:true},messageTimestamp:1700000002,message:{conversation:'QA receipt'}}
      ]});
      ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:401}}}});
      process.send('disconnected');
      return;
    }
    if(command!=='sync-web-fixture') return;
    const id='700099@lid';
    ev.emit('messaging-history.set',{chats:[{id,endOfHistoryTransferType:1}],messages:[
      {key:{remoteJid:id,id:'web-fixture',fromMe:false},messageTimestamp:1700000001,
       message:{ephemeralMessage:{message:{extendedTextMessage:{text:'我今年36岁。',contextInfo:{forwardingScore:0,isForwarded:false}}}}}}
    ]});
    process.send('delivered');
  });
  setTimeout(()=>{
    ev.emit('connection.update',{connection:'open'});
    ev.emit('messaging-history.set',snapshot);
    setImmediate(()=>ev.emit('messaging-history.set',snapshot));
  },50);
  return {ev,user:{id:'15550000001:2@s.whatsapp.net'},end(){},async relayMessage(_,body){
    const query=body.protocolMessage.peerDataOperationRequestMessage.historySyncOnDemandRequest;
    if (query) requestKeys.push(query.oldestMsgId);
    return 'fixture-request';
  },signalRepository:{lidMapping:{
    async getPNsForLIDs(){return [{lid,pn:peer},{lid:secondLid,pn:secondPhone}]}
  }}};
};
registerHooks({resolve(spec,ctx,next){
  if(ctx.parentURL?.endsWith('/service.mjs')){
    if(spec==='baileys')return {url:'data:text/javascript,export const proto={Message:{ProtocolMessage:{Type:{PEER_DATA_OPERATION_REQUEST_MESSAGE:16}},PeerDataOperationRequestType:{HISTORY_SYNC_ON_DEMAND:3}}};export default globalThis.socket',shortCircuit:true};
    if(spec==='./session-vault.mjs')return {url:'data:text/javascript,export const openSessionVault=()=>({auth:{},updateCreds(){}})',shortCircuit:true};
  }return next(spec,ctx);
}});`);
const stage=resolve(process.argv[2],'resources/app'),token=randomUUID(),captureToken=randomUUID(),port=29187;
const child=spawn(join(stage,'node.exe'),['--import',pathToFileURL(mock).href,join(stage,'server.mjs')],{env:{...process.env,ZHIKE_PORT:String(port),ZHIKE_API_TOKEN:token,ZHIKE_WS_CAPTURE_TOKEN:captureToken,ZHIKE_DATA_DIR:dir},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
async function api(path,body,expected=200,extra={}) {
  const r=await fetch('http://127.0.0.1:'+port+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-zhike-api-token':token,...extra},body:body && JSON.stringify(body)});
  const result=await r.json(); assert.equal(r.status,expected,JSON.stringify(result));return result;
}
try {
  let state;
  for(let i=0;i<60;i++){try{state=await api('/api/state');break}catch(e){if(i===59)throw e;await delay(100)}}
  await api('/api/state',{...state,customers:[{id:'customer',phone:'9000000001'},{id:'second',phone:'9000000004'}]},200,{'x-state-version':state.version});
  await api('/api/ws/accounts',{id:'agent',displayName:'测试助理',purpose:'ordinary'},201);
  const route='/api/ws/ordinary-history?accountId=agent';
  await api(route,{accountId:'agent',phone:'15550000001'});
  for(let i=0;i<50;i++){if((await api(route)).syncedAt)break;await delay(100)}
  const [c]=(await api('/api/state')).customers;
  assert.equal(c.assistant,'测试助理');
  assert.equal(c.occupation,'数据工程师');
  using db=new DatabaseSync(join(dir,'workspace.sqlite'),{readOnly:true});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ws_messages').get().n,3);
  const link=await api(route);
  const persisted=await api(route+'&includeStored=1');
  assert.equal(persisted.filing.messages,3);
  assert.equal(persisted.filing.matchedCustomers,2);
  assert.equal(persisted.filing.filledCustomers,2);
  assert.equal(persisted.filing.filledFields,4);
  assert.equal(persisted.filing.entries.length,4);
  assert.ok(persisted.filing.entries.every(row=>row.messageId && row.excerpt && row.sentAt && row.appliedValue));
  const ends=persisted.historyBoundaries.filter(b=>b.historyStartConfirmed);
  assert.equal(ends.length,1,'Only the conversation carrying an EOF enum and aligned stored anchor is confirmed');
  assert.ok(ends[0].historyEofReceiptId);
  assert.equal(db.prepare('SELECT count(*) n FROM ws_ordinary_history_boundaries').get().n,1);
  {
    // Simulate an older retained row arriving after a terminal page. Its timestamp
    // cannot be certified by the newer anchor, even when the receipt still exists.
    using scratch=new DatabaseSync(join(dir,'workspace.sqlite'));
    const record=scratch.prepare("SELECT * FROM ws_messages WHERE conversation_id=?").get(ends[0].conversationId);
    scratch.prepare(`INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,data_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run('qa-older',record.account_id,record.conversation_id,'false_919000000001@c.us_qa-older','receive','Synthetic text',record.data_json,'2020-01-01T00:00:00.000Z',record.updated_at);
    const divergent=(await api(route+'&includeStored=1')).historyBoundaries.find(b=>b.conversationId===record.conversation_id);
    assert.equal(divergent.historySyncCompleted,true);
    assert.equal(divergent.historyStartConfirmed,false);
    const requests=once(child,'message',{signal:AbortSignal.timeout(5000)});
    child.send('retry-incomplete-boundary');
    assert.ok((await requests)[0].requestKeys.includes('qa-older'),'A mismatched EOF must still allow an earlier history request from the stored anchor');
    scratch.prepare('DELETE FROM ws_messages WHERE id=?').run('qa-older');
  }
  const evidence=db.prepare('SELECT e.source_msg_id,e.evidence_tag,m.data_json FROM ai_customer_field_evidence e JOIN ws_messages m ON m.id=e.source_msg_id WHERE e.customer_id=?').all('customer');
  assert.equal(evidence.length,2);
  for(const row of evidence) {
    const source=JSON.parse(row.data_json).provenance;
    assert.equal(row.evidence_tag,'direct_text_non_forwarded');
    assert.deepEqual(source,{is_from_me:false,is_forwarded:false,has_quoted_msg:false,msg_type:'extendedTextMessage',evidence:'direct_text_non_forwarded'});
  }
  assert.equal(link.phase,'online');
  assert.equal(link.count,3);
  assert.deepEqual((await api(route+'&includeStored=1')).stored,{messages:3,conversations:3});
  await api('/api/ws/accounts',{id:'empty-seat',displayName:'第二助理',purpose:'ordinary'},201);
  assert.deepEqual((await api('/api/ws/ordinary-history?accountId=empty-seat&includeStored=1')).filing.entries,[]);
  assert.deepEqual((await api('/api/ws/ordinary-history?accountId=empty-seat&includeStored=1')).stored,{messages:0,conversations:0});
  assert.ok(link.savedAt && link.receivedAt);
  assert.equal(link.coverage.length,4);
  const saved=link.coverage.filter(r=>r.state==='saved');
  assert.equal(saved.length,3);
  assert.ok(saved.every(r=>r.added===0 && r.duplicate===1 && r.oldest==='2023-11-14T22:13:20.000Z'));
  assert.equal(link.coverage.filter(r=>r.state==='skipped').length,1);
  for (const id of ['customer','second']) {
    const directory = await api('/api/ws/workspace/contacts?accountId=agent&customerId=' + id);
    assert.equal(directory.total, 1);
    const [contact] = directory.rows;
    assert.equal(contact.crmLinkStatus, 'linked');
    assert.equal(contact.customerId, id);
    const timeline = await api('/api/data-governance/customers/' + id + '/timeline');
    assert.deepEqual(timeline.ordinaryPrivateChats, [{
      accountId:'agent', accountName:'测试助理', conversationId:contact.conversationId,
      messageCount:1, earliestStoredAt:'2023-11-14T22:13:20.000Z'
    }]);
    assert.ok(!JSON.stringify(timeline.ordinaryPrivateChats).includes('数据工程师'));
    assert.equal((await api('/api/ws/workspace/contacts?accountId=empty-seat&customerId=' + id)).total, 0);
  }
  const overview=await api('/api/collection-overview');
  const agent=overview.accounts.find(a=>a.name==='测试助理');
  assert.equal(agent.phase,'online');
  assert.deepEqual(agent.issues.map(r=>r.match),['unmatched']);
  assert.doesNotMatch(JSON.stringify(overview),/9190000000|我的职业|@s\.whatsapp|base64/);
  assert.deepEqual(db.prepare("SELECT external_id,customer_id FROM ws_conversations WHERE customer_id<>'' ORDER BY customer_id").all().map(r=>[r.external_id,r.customer_id]),
    [['919000000001@c.us','customer'],['919000000004@c.us','second']]);
  const previous = await api('/api/state');
  previous.customers.push(
    {id:'late',phone:'9000000002',occupation:'人工职业',manualLockedFields:['assistant']},
    {id:'list-only',phone:'9000000100'},
    {id:'import-only',phone:'9000000103'},
    {id:'unknown',phone:'9000000101'},
    {id:'unread',phone:'9000000102'}
  );
  await api('/api/state', previous, 200, {'x-state-version':previous.version});
  let automatic;
  for (let i=0;i<40;i++) {
    automatic = (await api('/api/state')).customers.find(c => c.id === 'late');
    if (automatic?.age === 32) break;
    await delay(50);
  }
  assert.equal(automatic.age,32,'saving a new CRM number must backfill its already stored private messages without a directory click');
  const saveContact = (externalId,title,unreadCount,known) => api('/api/ws/conversations?accountId=agent',{
    accountId:'agent', externalId, title, conversationType:'direct', ...(known ? {unreadCount} : {}),
    data:{discovery:'visible-page',ordinaryReadKnown:known,conversationType:'direct',previewOnly:true}
  });
  const direct = await saveContact('919000000100@c.us','目录合成联系人',0,true);
  assert.equal(direct.customerId,'list-only');
  assert.equal((await saveContact('row-synthetic','+91 90000 00100',0,true)).customerId,'');
  assert.equal((await saveContact('919000000101@c.us','读状态未知',0,false)).customerId,'unknown');
  assert.equal((await saveContact('919000000102@c.us','未读',1,true)).customerId,'unread');
  const reconcile = '/api/ws/workspace/contacts/reconcile?accountId=agent';
  assert.deepEqual(await api(reconcile,{}),{accountId:'agent',matched:6,linked:0,updated:0});
  const after = await api('/api/state');
  const late = after.customers.find(c => c.id === 'late');
  assert.equal(late.age,32);
  assert.equal(late.occupation,'人工职业');
  assert.ok(!late.assistant);
  assert.ok(!after.customers.find(c => c.id === 'list-only').age);
  assert.deepEqual(await api(reconcile,{}),{accountId:'agent',matched:6,linked:0,updated:0});
  assert.equal((await api('/api/state')).version,after.version);
  const rows = (await api('/api/ws/workspace/contacts?accountId=agent')).rows;
  assert.ok(rows.some(row=>row.customerId === 'late'));
  assert.equal(rows.find(row=>row.externalId === 'row-synthetic').candidateCustomerId,'');
  assert.ok(['unknown','unread'].every(id=>rows.some(row=>row.customerId===id)));
  assert.ok(!after.customers.find(c=>c.id==='unread').age);
  const savedLink=db.prepare("SELECT json_extract(data_json,'$.customerBindingSource') AS source FROM ws_conversations WHERE id=?");
  assert.equal(savedLink.get(rows.find(r=>r.customerId==='unread').id).source,'verified-identity');
  assert.equal(rows.find(r=>r.externalId==='row-synthetic').customerId,'');
  assert.equal(db.prepare("SELECT unread_count FROM ws_conversations WHERE external_id='919000000102@c.us'").get().unread_count,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ws_messages').get().n,3);
  const scope={accountId:'agent',modulePurpose:'ordinary',kind:'direct-catalog',conversationKey:'',sessionId:'synthetic-web-catalog-0001'};
  const headers={'x-zhike-capture-token':captureToken};
  const {authority}=await api('/api/ws/ingest/authority',{...scope,action:'acquire'},200,headers);
  const phone='919000000100@s.whatsapp.net', lid='700099@lid';
  // Model ordered WebView observations made before the separate service receives them.
  let observedAt=Date.now()-1000;
  const snapshot={observedAt:observedAt++,rows:[{conversationKey:lid,webRow:{
    owner:'15550000001@s.whatsapp.net',phone,lid,state:'read'
  }}]};
  const observation={...scope,authorityEpoch:authority.authorityEpoch,snapshot};
  const webRoute='/api/ws/ordinary-history/web-rows';
  await api(webRoute,observation,403);
  assert.equal((await api(webRoute,observation,200,headers)).accepted,true);
  for(let i=0;i<2;i++){
    const delivered=once(child,'message',{signal:AbortSignal.timeout(5000)});
    child.send('sync-web-fixture');
    await delivered;
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ws_messages').get().n,4);
  }
  const webCustomer=(await api('/api/state')).customers.find(c=>c.id==='list-only');
  assert.equal(webCustomer.age,36);
  const linked=db.prepare('SELECT id FROM ws_conversations WHERE account_id=? AND customer_id=?').get('agent','list-only');
  const persistedWeb=await api(route+'&includeStored=1');
  assert.ok(persistedWeb.historyBoundaries.some(b=>b.conversationId===linked.id && b.historyStartConfirmed));
  assert.ok(persistedWeb.coverage.some(row=>row.added===0 && row.duplicate===1 && row.oldest==='2023-11-14T22:13:21.000Z'));
  assert.equal(db.prepare('SELECT count(*) n FROM ws_ordinary_peer_aliases WHERE account_id=? AND lid=? AND pn=?').get('agent',lid,phone).n,1);
  for (const replay of [false,true]) {
    child.send('dialog-turns');
    let receipt;
    for (let i=0;i<50;i++) {
      receipt=(await api(route)).coverage.find(r=>r.added===(replay?0:4) && r.duplicate===(replay?4:0));
      if (receipt) break;
      await delay(50);
    }
    assert.ok(receipt,'the receiver must acknowledge all four synthetic turns');
    const filed=(await api(route+'&includeStored=1')).filing;
    const pairs=filed.entries.filter(e=>e.questionMessageId);
    assert.deepEqual(pairs.map(r=>[r.field,r.questionText,r.excerpt]).sort(),
      [['investment_years','投资多久？','3年'],['investor','你是股民吗？','是']]);
    const client=(await api('/api/state')).customers.find(c=>c.id==='customer');
    assert.deepEqual([client.investor,client.investment_years],[true,3]);
  }
  const offline=once(child,'message',{signal:AbortSignal.timeout(5000)});
  child.send('retain-outgoing-and-disconnect');
  await offline;
  assert.equal((await api(route)).active,false);
  const cleared=await api('/api/state');
  delete cleared.customers.find(c=>c.id==='list-only').age;
  await api('/api/state',cleared,200,{'x-state-version':cleared.version});
  const sendWeb=async (state,key,at=++observedAt)=>api(webRoute,{...scope,authorityEpoch:authority.authorityEpoch,
    snapshot:{observedAt:at,rows:[{conversationKey:phone,webRow:{state,phone,outboundKey:key}}]}},200,headers);
  const key='true_919000000100@c.us_ABCDEF0123456789';
  const blockedAt=++observedAt;
  const unreadReceipt=await sendWeb('unread',key,blockedAt);
  assert.equal(unreadReceipt.accepted,true);
  assert.equal(unreadReceipt.updated,0);
  assert.equal((await sendWeb('read',key,blockedAt-1)).accepted,false);
  assert.equal((await sendWeb('read',key+'1')).updated,0);
  assert.equal((await sendWeb('read',key)).updated,1);
  assert.equal((await api('/api/state')).customers.find(c=>c.id==='list-only').age,36);
  assert.equal((await sendWeb('read',key)).updated,0);
  const heartbeat=(await api(route)).webSnapshot;
  assert.deepEqual([heartbeat.rowCount,heartbeat.verifiedRead,heartbeat.matched,heartbeat.updated],[1,1,1,0]);
  assert.ok(Number.isFinite(Date.parse(heartbeat.receivedAt)));
  assert.equal((await sendWeb('read',key,heartbeat.observedAt)).accepted,false);
  assert.deepEqual((await api(route)).webSnapshot,heartbeat);
  assert.equal((await api('/api/ws/ordinary-history?accountId=empty-seat')).webSnapshot,undefined);
  await api('/api/ws/ingest/authority',{...scope,authorityEpoch:authority.authorityEpoch,action:'revoke'},200,headers);
  assert.equal((await api(route)).webSnapshot,undefined);
  console.log('独立设备离线时，已核实的网页已读行能触发已有客户来信补档；乱序、未读及身份不匹配均跳过。');
  console.log('网页已读证据、LID 映射、设备起点、客户来信补档和同批重放已在隔离数据库联测通过。');
  console.log('自动核对通过：目录匹配、先收聊天后建档、人工字段保护、未读跳过和重复补档均已核对。');
  const imp='/api/ws/ordinary-chat-import?accountId=agent';
  const data={accountId:'agent',phone:'+919000000103',peer:'测试客户',text:[
    '11/28/26, 8:03 PM - 助理: 我今年53岁。',
    '11/28/26, 8:04 PM - 测试客户: 我今年34岁。'
  ].join('\n')};
  assert.deepEqual((await api(imp,{...data,action:'speakers'})).speakers,['助理','测试客户']);
  const preview=await api(imp,{...data,action:'preview'});
  assert.deepEqual(preview.fields.map(f=>[f.field,f.value]),[['age',34]]);
  assert.ok(!(await api('/api/state')).customers.find(c=>c.id==='import-only').age);
  await api(imp,{...data,action:'apply',token:'invalid'},422);
  const confirmed={...data,action:'apply',token:preview.token};
  const applied=await api(imp,confirmed);
  assert.deepEqual([applied.added,applied.filled],[2,1]);
  const repeated=await api(imp,confirmed);
  assert.deepEqual([repeated.added,repeated.filled],[0,0]);
  assert.equal((await api('/api/state')).customers.find(c=>c.id==='import-only').age,34);
  const imported=(await api(route+'&includeStored=1')).filing.entries.filter(row=>row.importTimestamp);
  assert.equal(imported.length,1);
  assert.equal(imported[0].excerpt,'我今年34岁。');
  assert.equal(imported[0].messageId,preview.fields[0].messageId);
  console.log('TXT 文件预览、客户号码匹配、确认补档、来信证据及重复导入通过。');
  console.log('隔离版通过：两条 LID 私聊分别匹配客户，一条已读未匹配，一条未读跳过，同批重放新增零。');
} finally {child.kill();}
