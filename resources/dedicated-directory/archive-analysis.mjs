import {normalizeHistoryText} from './history-records.mjs';
import {textEvidence} from './ordinary-history.mjs';
import filing from '../app/modules/ordinary-dialog-filing.cjs';

export function attachArchiveAnalysis(archive, decode) {
  const db=archive.db;
  db.exec('CREATE TABLE IF NOT EXISTS review_facts(peer TEXT,field TEXT,value TEXT,source TEXT,evidence TEXT,PRIMARY KEY(peer,field))');
  // Keep only row references here. Chat text stays in its original archive record.
  db.exec('CREATE TABLE IF NOT EXISTS provider_rows(seq INTEGER PRIMARY KEY,peer TEXT NOT NULL); CREATE INDEX IF NOT EXISTS provider_rows_peer ON provider_rows(peer,seq)');
  const resetRows=db.prepare('DELETE FROM provider_rows WHERE peer=?');
  const indexRow=db.prepare('INSERT OR IGNORE INTO provider_rows VALUES(?,?)');
  const clear=db.prepare('DELETE FROM review_facts WHERE peer=?');
  const write=db.prepare('INSERT INTO review_facts VALUES(?,?,?,?,?)');
  const messages=db.prepare('SELECT rowid AS seq,id,wire,body FROM messages WHERE peer=? ORDER BY sent,id');
  function analyze(peers) {
    for(const peer of archive.blocked){clear.run(peer);resetRows.run(peer);}
    for(const peer of peers){
      clear.run(peer);resetRows.run(peer);
      if(!/^\d+@s\.whatsapp\.net$/.test(peer) || archive.blocked.has(peer))continue;
      const rows=[];
      for(const item of messages.iterate(peer)){
        const m=decode(item.body);
        const record=normalizeHistoryText(archive.account,m);
        const proof=record?textEvidence(m):{};
        if(record && archive.canonical(item.wire)===peer && !archive.blocked.has(item.wire) && !proof.is_forwarded && !proof.has_quoted_msg &&
           (proof.evidence==='direct_text_non_forwarded' || proof.is_from_me) && record.body.length<=2000)indexRow.run(item.seq,peer);
        const direction=m.key.fromMe?'outgoing':'incoming';
        rows.push({account_id:archive.account,conversation_id:peer,id:direction+':'+item.id,
          direction:m.key.fromMe?'send':'receive',created_at:new Date(Number(m.messageTimestamp)*1000).toISOString(),original_text:record?.body||'',
          data_json:JSON.stringify({source:'ordinary-linked-history',provenance:proof,
            bodyAttribution:proof.evidence==='direct_text_non_forwarded'?'direct-author':''})});
      }
      const byId=new Map(rows.map(row=>[row.id,row]));
      const facts=filing.ordinaryDialogAnalysis(rows,archive.account,peer);
      for(const [field,fact] of Object.entries(facts)){
        if(fact.sourceMessageId && fact.evidence && fact.confidence>=filing.autoFilingConfidence)
          write.run(peer,field,JSON.stringify(fact.value),JSON.stringify([fact.sourceMessageId,fact.questionMessageId||'']),fact.questionMessageId?'助理：'+byId.get(fact.questionMessageId).original_text+'\n客户：'+byId.get(fact.sourceMessageId).original_text:fact.evidence);
      }
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try{
    analyze(db.prepare('SELECT peer FROM chats').all().map(row=>row.peer));
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  archive.analyze=analyze;
}
