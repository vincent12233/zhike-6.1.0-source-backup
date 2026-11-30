const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {readOrdinaryFilingReport,readAllOrdinaryFilingReports,latestCustomerFiling} = require('../resources/app/modules/ordinary-filing-report.cjs');

test('account summary counts proven web captures once and attributes only applied incoming fields', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE customers(id,name,deleted,phone_normalized,data_json);
      CREATE TABLE ws_conversations(id,account_id,customer_id,external_id);
      CREATE TABLE ws_group_exclusions(phone PRIMARY KEY);
      CREATE TABLE ws_messages(id,conversation_id,account_id,direction,data_json,original_text,created_at);
      CREATE TABLE ws_capture_authorities(id,account_id,module_purpose,kind);
      CREATE TABLE ws_capture_scans(ordinal,authority_id,complete);
      CREATE TABLE ws_capture_receipts(scan_ordinal,authority_id,receipt_json);
      CREATE TABLE ai_customer_field_evidence(id,customer_id,conversation_id,analysis_id,field_name,value_json,source_text,status,created_at,source_msg_id,evidence_tag);
      INSERT INTO customers VALUES('customer','测试客户',0,'12025550100','{"legacyPhones":["+1 (202) 555-0101"]}');
      INSERT INTO ws_conversations VALUES('first','one','customer','12025550102:5@c.us'),('second','one','customer','12025550103@lid'),('other','two','customer','12025550104@s.whatsapp.net');
      INSERT INTO ws_capture_authorities VALUES(1,'one','ordinary','direct-visible');
      INSERT INTO ws_capture_scans VALUES(1,1,1),(2,1,0);
      INSERT INTO ws_capture_receipts VALUES
        (1,1,'{"visibleMessageProofs":[["web","proof"],["web","proof"]]}'),
        (2,1,'{"visibleMessageProofs":[["pending","proof"]]}');
    `);
    const insert = db.prepare('INSERT INTO ws_messages VALUES(?,?,?,?,?,?,?)');
    function message(id, conversation, account, source, direction='receive', cleared=false) {
      insert.run(id,conversation,account,direction,JSON.stringify({source,...(cleared && {retentionClearedAt:'test'})}),
        cleared?'':'测试正文','2026-01-01');
    }
    message('device','first','one','ordinary-linked-history');
    message('sent','first','one','ordinary-linked-history','send');
    message('web','second','one','ws-webview2','receive',true);
    message('pending','second','one','ws-webview2');
    message('preview','first','one','ws-list-preview');
    message('other-device','other','two','ordinary-linked-history');
    const evidence = db.prepare('INSERT INTO ai_customer_field_evidence VALUES(?,?,?,?,?,?,?,?,?,?,NULL)');
    function entry(id,msg,chat,field,status='accepted',sourceId=msg) {
      evidence.run(id,'customer',chat,'ordinary:'+msg,field,'"测试值"','测试摘录',status,'2026-01-02',sourceId);
    }
    entry(1,'device','first','occupation','accepted',null);
    entry(2,'web','second','occupation');
    entry(3,'device','first','age','pending');
    entry(4,'sent','first','age');
    entry(5,'device','first','investment_years','accepted','different');
    entry(6,'other-device','other','age');
    const {entries,...counts} = readOrdinaryFilingReport(db,'one');
    assert.deepEqual(counts,{messages:3,conversations:2,deviceMessages:2,deviceConversations:1,matchedCustomers:1,filledCustomers:1,filledFields:1});
    assert.deepEqual(entries.map(row=>[row.messageId,row.excerpt]),[['web',''],['device','测试摘录']]);
    assert.equal(readOrdinaryFilingReport(db,'two').entries.length,1);
    assert.equal(readOrdinaryFilingReport(db,'empty').messages,0);
    db.exec("CREATE TABLE ws_accounts(id,display_name,purpose); INSERT INTO ws_accounts VALUES ('one','助理 A','ordinary'),('two','助理 B','ordinary'),('empty','无采集账号','ordinary'),('monitor','监测','group-monitor'); INSERT INTO ws_conversations VALUES ('special','monitor','customer','12025550105@c.us')");
    message('excluded','special','monitor','ordinary-linked-history');
    entry(7,'other-device','other','occupation');
    assert.equal(latestCustomerFiling(db,'customer').messageId,'other-device');
    assert.equal(latestCustomerFiling(db,'missing'),null);
    db.prepare("UPDATE ai_customer_field_evidence SET created_at='2027-01-01' WHERE id=2").run();
    assert.equal(latestCustomerFiling(db,'customer').excerpt,'');
    let result=readAllOrdinaryFilingReports(db);
    assert.deepEqual(result.accounts.map(a=>[a.name,a.report.messages]),[['助理 A',3],['助理 B',1]]);
    assert.deepEqual(result.totals,{messages:4,conversations:3,deviceMessages:3,deviceConversations:2,matchedCustomers:1,filledCustomers:1,filledFields:2});
    assert.deepEqual(result.accounts[1].report.entries.map(e=>e.messageId),['other-device','other-device']);
    const exclude=db.prepare('INSERT INTO ws_group_exclusions VALUES (?)');
    for (const number of ['12025550100','12025550101']) {
      exclude.run(number);
      assert.equal(readOrdinaryFilingReport(db,'one').messages,0);
      assert.equal(readAllOrdinaryFilingReports(db).totals.filledCustomers,0);
      assert.equal(latestCustomerFiling(db,'customer'),null);
      db.prepare('DELETE FROM ws_group_exclusions WHERE phone=?').run(number);
      assert.deepEqual(readAllOrdinaryFilingReports(db),result);
      assert.equal(latestCustomerFiling(db,'customer').messageId,'web');
    }
    exclude.run('12025550102');
    exclude.run('12025550103');
    assert.equal(readOrdinaryFilingReport(db,'one').messages,1,'仅排除能从私聊标识核实的号码，保留 LID 会话');
    assert.deepEqual(readOrdinaryFilingReport(db,'one').entries.map(e=>e.messageId),['web']);
    db.exec('DELETE FROM ws_group_exclusions');
    db.exec("UPDATE ws_conversations SET customer_id='' WHERE id='second'");
    exclude.run('12025550101');
    assert.equal(readOrdinaryFilingReport(db,'one').messages,1,'未关联的 LID 消息保留采集计数');
    assert.deepEqual(readOrdinaryFilingReport(db,'one').entries,[],'历史证据所属客户仍受排除规则保护');
    assert.equal(latestCustomerFiling(db,'customer'),null);
    db.exec("DELETE FROM ws_group_exclusions; UPDATE ws_conversations SET customer_id='customer' WHERE id='second'");
    db.exec("DELETE FROM ws_messages WHERE account_id='one'");
    assert.deepEqual(readAllOrdinaryFilingReports(db).accounts.map(a=>a.accountId),['two']);
    db.exec("DELETE FROM ws_messages WHERE account_id='two'");
    result=readAllOrdinaryFilingReports(db);
    assert.deepEqual(result.accounts,[]);
    assert.equal(result.totals.messages,0);
  } finally { db.close(); }
});
