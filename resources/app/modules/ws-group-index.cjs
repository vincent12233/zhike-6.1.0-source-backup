'use strict';

const groupJid = /^[a-z0-9._-]{1,195}@g\.us$/;
const openedPaneQuorum = 'opened-pane-message-quorum';
const titledOpenedPaneQuorum = 'opened-pane-message-quorum-titled';
const openedPaneOwnedHeader = 'opened-pane-owned-header';
const titledOpenedPaneOwnedHeader = 'opened-pane-owned-header-titled';
const boundOpenedPaneEvidence = new Set([openedPaneQuorum, titledOpenedPaneQuorum, openedPaneOwnedHeader, titledOpenedPaneOwnedHeader]);
const isBoundOpenedPaneEvidence = value => boundOpenedPaneEvidence.has(value);
const identityEvidence = new Set(['owned-row-jid', 'owned-row-envelope', 'scoped-preview-envelope', 'opened-pane-jid', 'selected-row-pane',
  ...boundOpenedPaneEvidence]);
const listCoverage = ['page-list-scanned', 'page-list-limit', 'page-list-interrupted'];
const adapterCoverage = new Map([
  ['web-dom-controls', listCoverage],
  ['web-dom-group-search', listCoverage],
  ['web-dom-visible-list', ['verified-visible-sidebar', 'rendered-list-only', 'monitor-visit-in-progress', ...listCoverage]],
  ['web-dom-opened-group', ['opened-group-only', 'rendered-list-only', ...listCoverage]],
  ['web-dom-incremental-list', ['rendered-list-only']],
]);

function admitGroupEvidence(item) {
  // Called after the native capture credential, account scope and canonical
  // group JID have been validated. Older packets can still verify that JID,
  // with no claim about the DOM adapter or coverage.
  const supplied = [item.adapterId, item.identityEvidence].some(value => value != null && value !== '')
    || (item.adapterVersion != null && item.adapterVersion !== 0);
  if (!supplied) {
    return { evidenceSource: 'native-catalog', identityEvidence: '', adapterVersion: 0, coverage: '' };
  }
  if (item.adapterVersion !== 1 || !identityEvidence.has(item.identityEvidence)
      || !adapterCoverage.get(item.adapterId)?.includes(item.coverage)) return null;
  const pane = item.identityEvidence === 'opened-pane-jid' || item.identityEvidence === 'selected-row-pane' || isBoundOpenedPaneEvidence(item.identityEvidence);
  if (pane !== (item.adapterId === 'web-dom-opened-group')) return null;
  if (isBoundOpenedPaneEvidence(item.identityEvidence)) {
    if (!/^\d{5,20}(?:-\d{1,20})?@g\.us$/.test(item.conversationKey)) return null;
    if (item.identityEvidence === openedPaneQuorum) {
      if (!['opened-group-only', 'page-list-limit'].includes(item.coverage) || item.displayName !== item.conversationKey) return null;
    } else if (item.coverage !== 'page-list-limit' || (item.identityEvidence === openedPaneOwnedHeader
      ? item.displayName !== item.conversationKey : !safeOpenedPaneTitle(item.displayName))) return null;
  }
  if (item.adapterId === 'web-dom-incremental-list' && item.identityEvidence === 'scoped-preview-envelope') return null;
  // Both header proofs verify identity from the same owning header. The titled
  // receipt also validates and stores a name in the separate verified_name field.
  const persistedEvidence = item.identityEvidence === titledOpenedPaneOwnedHeader ? openedPaneOwnedHeader : item.identityEvidence;
  return { evidenceSource: item.adapterId, identityEvidence: persistedEvidence, adapterVersion: 1, coverage: item.coverage };
}

function groupName(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim().normalize('NFC');
  return text.length <= 120 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text.replace(/[\u200c\u200d]/g, ''))
    && !/@(?:g\.us|lid|c\.us|s\.whatsapp\.net)\b/i.test(text) ? text : '';
}

function safeOpenedPaneTitle(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 100 && value === value.trim()
    && !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\ufffd]/u.test(value)
    && !/(?:^whatsapp$|:\/\/|chat\.whatsapp\.com|@(?:g\.us|c\.us|s\.whatsapp\.net|lid)\b|^\+?[\d ().-]{7,}$)/i.test(value);
}

function projectGroupIndex(row) {
  const verified = Boolean(row?.first_verified_at);
  return {
    identityStatus: verified ? 'verified' : 'unverified',
    verifiedName: row?.verified_name || '',
    alias: row?.operator_alias || '',
    aliases: verified ? JSON.parse(row.aliases_json) : [],
    firstVerifiedAt: row?.first_verified_at || '',
    lastVerifiedAt: row?.last_verified_at || '',
    evidenceSource: row?.evidence_source || '',
    identityEvidence: row?.identity_evidence || '',
    adapterVersion: row?.adapter_version || 0,
    coverage: row?.coverage || '',
    completeness: row?.completeness || 'partial',
    anomaly: row?.anomaly || '',
  };
}

class GroupIndexRepository {
  constructor(db) {
    this.get = db.prepare('SELECT * FROM ws_group_index WHERE account_id=? AND group_jid=?');
    this.catalogHas = db.prepare('SELECT 1 FROM ws_group_catalog WHERE account_id=? AND group_jid=?');
    this.updateAlias = db.prepare('UPDATE ws_group_index SET operator_alias=? WHERE account_id=? AND group_jid=?');
    this.upsertEvidence = db.prepare(`INSERT INTO ws_group_index(account_id,group_jid,verified_name,aliases_json,
      first_verified_at,last_verified_at,scan_ordinal,name_scan_ordinal,evidence_source,identity_evidence,
      adapter_version,coverage,completeness,anomaly)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(account_id,group_jid) DO UPDATE SET
        verified_name=excluded.verified_name, aliases_json=excluded.aliases_json, last_verified_at=excluded.last_verified_at,
        scan_ordinal=excluded.scan_ordinal, name_scan_ordinal=excluded.name_scan_ordinal, evidence_source=excluded.evidence_source,
        identity_evidence=excluded.identity_evidence, adapter_version=excluded.adapter_version, coverage=excluded.coverage,
        completeness=excluded.completeness, anomaly=excluded.anomaly`);
    this.completeEvidence = db.prepare(`UPDATE ws_group_index SET completeness='bounded-scan-complete'
      WHERE account_id=? AND scan_ordinal=? AND coverage='page-list-scanned' AND evidence_source<>'web-dom-opened-group' AND anomaly=''`);
    this.markTitleConflict = db.prepare(`UPDATE ws_group_index SET completeness='partial',anomaly='title-conflict'
      WHERE account_id=? AND group_jid=?`);
    this.summaryCounts = db.prepare(`SELECT (SELECT COUNT(*) FROM ws_group_catalog WHERE account_id=? AND group_jid NOT IN (SELECT value FROM json_each(?))) AS catalog_group_count,
      COUNT(*) AS verified_group_count FROM ws_group_index WHERE account_id=? AND group_jid NOT IN (SELECT value FROM json_each(?))`);
    this.summaryLatest = db.prepare(`SELECT e.last_verified_at,e.evidence_source,
      CASE WHEN EXISTS (SELECT 1 FROM ws_group_index k WHERE k.account_id=e.account_id AND k.scan_ordinal=e.scan_ordinal
        AND k.completeness='partial') THEN 'partial' ELSE e.completeness END AS completeness
      FROM ws_group_index e WHERE e.account_id=? AND e.group_jid NOT IN (SELECT value FROM json_each(?)) ORDER BY e.scan_ordinal DESC,e.last_verified_at DESC,e.group_jid LIMIT 1`);
    // The completed scan pointer survives new attempts and identifies the
    // exact successful run even when a later chunk filled the last gap.
    this.lastSync = db.prepare(`SELECT json_extract(r.receipt_json,'$.completedAt') AS completed_at
      FROM ws_capture_authorities a JOIN ws_capture_receipts r
        ON r.authority_id=a.id AND r.scan_ordinal=a.completed_ordinal
      WHERE a.account_id=? AND a.module_purpose='group-monitor' AND a.kind='group-catalog' AND a.conversation_key=''
        AND json_type(r.receipt_json,'$.completedAt')='text' LIMIT 1`);
    const list = `SELECT g.*,e.verified_name,e.operator_alias,e.aliases_json,e.first_verified_at,e.last_verified_at,
      e.evidence_source,e.identity_evidence,e.adapter_version,e.coverage,e.completeness,e.anomaly
      FROM ws_group_catalog g LEFT JOIN ws_group_index e ON e.account_id=g.account_id AND e.group_jid=g.group_jid
      WHERE g.account_id=? AND g.group_jid NOT IN (SELECT value FROM json_each(?))`;
    const order = ' ORDER BY g.last_seen_at DESC,g.group_name COLLATE NOCASE,g.group_jid LIMIT ?';
    this.all = db.prepare(list + order);
    this.byStatus = db.prepare(list + ' AND g.status=?' + order);
  }

  hasVerified(accountId, jid) {
    return typeof jid === 'string' && groupJid.test(jid) && Boolean(this.get.get(accountId, jid));
  }

  list(accountId, status, limit, excluded = []) {
    const ids=JSON.stringify(excluded);
    return status ? this.byStatus.all(accountId, ids, status, limit) : this.all.all(accountId, ids, limit);
  }

  summary(accountId, excluded = []) {
    const ids=JSON.stringify(excluded);
    const counts = this.summaryCounts.get(accountId, ids, accountId, ids);
    const latest = this.summaryLatest.get(accountId, ids);
    return {
      catalogGroupCount: counts.catalog_group_count,
      verifiedGroupCount: counts.verified_group_count,
      unverifiedGroupCount: counts.catalog_group_count - counts.verified_group_count,
      lastSyncAt: this.lastSync.get(accountId)?.completed_at || '',
      lastVerifiedAt: latest?.last_verified_at || '',
      lastEvidenceCompleteness: latest?.completeness || 'partial',
      lastEvidenceSource: latest?.evidence_source || '',
    };
  }

  setAlias(accountId, jid, alias) {
    if (typeof jid !== 'string' || !groupJid.test(jid) || typeof alias !== 'string' || (alias.trim() && !groupName(alias))) return null;
    if (!this.updateAlias.run(groupName(alias), accountId, jid).changes) return null;
    return this.get.get(accountId, jid);
  }

  // The caller owns the same SQLite transaction as the authorized capture
  // receipt. A historical chunk may add an unseen JID, without replacing a
  // more recent label or giving evidence of groups absent from this packet.
  applyCapture(accountId, entries, { scanOrdinal, project, now, upsertCatalog }) {
    const byJid = new Map();
    for (const entry of entries) {
      const name = groupName(entry.displayName);
      const first = byJid.get(entry.groupJid);
      if (first) {
        if (name) first.names.add(name);
      } else byJid.set(entry.groupJid, { entry, names: new Set(name ? [name] : []) });
    }
    for (const [jid, { entry, names }] of byJid) {
      const prior = this.get.get(accountId, jid);
      if (prior?.scan_ordinal > scanOrdinal) continue;
      const name = names.size === 1 ? names.values().next().value : '';
      const conflict = names.size > 1 || (prior?.scan_ordinal === scanOrdinal && prior.anomaly === 'title-conflict')
        || (name && prior?.name_scan_ordinal === scanOrdinal && prior.verified_name !== name);
      if (!project && prior?.scan_ordinal === scanOrdinal) {
        // An earlier chunk can reveal a title conflict without taking the
        // later chunk's place as the current verification observation.
        if (conflict) this.markTitleConflict.run(accountId, jid);
        continue;
      }
      const acceptedName = conflict ? '' : name;
      const verifiedName = acceptedName || prior?.verified_name || '';
      const at = prior?.last_verified_at > now ? prior.last_verified_at : now;
      let aliases = prior ? JSON.parse(prior.aliases_json) : [];
      if (acceptedName) {
        const previous = aliases.find(item => item.name === acceptedName);
        aliases = [{ name: acceptedName, firstVerifiedAt: previous?.firstVerifiedAt || at, lastVerifiedAt: at },
          ...aliases.filter(item => item.name !== acceptedName)].slice(0, 16);
      }
      if (project || !this.catalogHas.get(accountId, jid)) upsertCatalog({ ...entry, displayName: acceptedName });
      const anomaly = conflict ? 'title-conflict' : entry.coverage === 'page-list-limit' ? 'list-limit'
        : entry.coverage === 'page-list-interrupted' ? 'scan-interrupted' : '';
      this.upsertEvidence.run(accountId, jid, verifiedName, JSON.stringify(aliases), prior?.first_verified_at || at, at,
        scanOrdinal, acceptedName ? scanOrdinal : prior?.name_scan_ordinal || 0, entry.evidenceSource,
        entry.identityEvidence, entry.adapterVersion, entry.coverage, 'partial', anomaly);
    }
  }

  markComplete(accountId, scanOrdinal) {
    this.completeEvidence.run(accountId, scanOrdinal);
  }
}

module.exports = { GroupIndexRepository, admitGroupEvidence, isBoundOpenedPaneEvidence, projectGroupIndex };
