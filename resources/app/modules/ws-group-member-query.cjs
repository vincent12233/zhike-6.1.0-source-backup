'use strict';

// Read the durable membership authority and optional observed member details
// without backfilling tables or inferring identities from names/phone numbers.
const parse = value => { try { const data = JSON.parse(value || '{}'); return data && typeof data === 'object' && !Array.isArray(data) ? data : {}; } catch { return {}; } };
const statuses = Object.freeze({ '在群': 'active', '已退群': 'left', '被移除': 'removed', '未关联客户': 'unknown', '状态未知': 'unknown' });

function queryMembers(db, { accountId, groupJid = '', limit = 1000, allowMock = false }) {
  const rows = db.prepare(`WITH member_keys AS (
      SELECT group_jid,member_jid FROM ws_group_members
        WHERE account_id=$accountId AND ($groupJid='' OR group_jid=$groupJid)
      UNION
      SELECT group_jid,member_jid FROM customer_group_memberships
        WHERE account_id=$accountId AND ($groupJid='' OR group_jid=$groupJid)
    ), native_timeline AS (
      SELECT group_jid,member_jid,MIN(observed_at) AS first_observed,MAX(observed_at) AS last_observed,
        MIN(CASE WHEN event_type='joined' AND status='applied' AND json_extract(data_json,'$.baseline')=0 THEN event_at END) AS confirmed_join,
        MAX(CASE WHEN event_type IN ('left','removed') AND status='applied' THEN event_at END) AS confirmed_exit
      FROM ws_group_membership_events
      WHERE account_id=$accountId AND ($groupJid='' OR group_jid=$groupJid) AND source='ws-native-group-monitor'
        ${groupJid ? 'AND target_id IN (SELECT id FROM ws_group_monitor_targets WHERE account_id=$accountId AND group_jid=$groupJid)' : ''}
        AND confidence>=0.6 AND observed_at<>'' AND event_at<>'' AND event_at<=observed_at
        AND json_valid(data_json) AND json_type(data_json,'$.targetGrantEpoch')='integer' AND json_extract(data_json,'$.targetGrantEpoch')>0
        AND (status IN ('pending','applied','review') OR review_reason='repeated-presence-observation')
      GROUP BY group_jid,member_jid
    )
    SELECT h.first_observed,h.last_observed,h.confirmed_join,h.confirmed_exit,k.group_jid,k.member_jid,m.id AS member_id,m.member_phone,m.display_name,m.role,m.status,
      m.first_seen_at,m.last_seen_at,m.source,m.evidence_json,m.manual_locked,m.data_json,m.created_at,m.updated_at,
      r.id AS relation_id,r.member_phone AS relation_phone,r.customer_id AS relation_customer_id,
      r.status AS relation_status,r.last_event_key,r.confidence,
      r.manual_locked AS relation_locked,r.review_reason,r.data_json AS relation_data,
      r.created_at AS relation_created_at,r.updated_at AS relation_updated_at,
      COALESCE(NULLIF(g.group_name,''),r.group_name,'') AS group_name,i.verified_name,i.operator_alias,
      c.id AS trusted_customer_id,c.name AS customer_name,e.source AS event_source,
      EXISTS(SELECT 1 FROM ws_group_exclusions x WHERE x.phone IN(r.member_phone,m.member_phone,c.phone_normalized)) AS is_excluded
    FROM member_keys k
    LEFT JOIN native_timeline h ON h.group_jid=k.group_jid AND h.member_jid=k.member_jid
    LEFT JOIN ws_group_members m ON m.account_id=$accountId AND m.group_jid=k.group_jid AND m.member_jid=k.member_jid
    LEFT JOIN customer_group_memberships r ON r.account_id=$accountId AND r.group_jid=k.group_jid AND r.member_jid=k.member_jid
    LEFT JOIN ws_group_catalog g ON g.account_id=$accountId AND g.group_jid=k.group_jid
    LEFT JOIN ws_group_index i ON i.account_id=$accountId AND i.group_jid=k.group_jid
    LEFT JOIN customers c ON c.id=r.customer_id AND c.deleted=0
      AND NOT EXISTS (SELECT 1 FROM crm_identity_conflicts conflict
        WHERE conflict.status='open' AND (
          (conflict.canonical_phone<>'' AND conflict.canonical_phone IN(c.phone_normalized,r.member_phone,m.member_phone))
          OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(conflict.customer_ids_json)
            THEN conflict.customer_ids_json ELSE '[]' END) ids WHERE ids.type='text' AND ids.value=c.id)))
    LEFT JOIN ws_group_membership_events e ON e.id=r.last_event_id AND e.account_id=$accountId
      AND e.group_jid=k.group_jid AND e.member_jid=k.member_jid
    ORDER BY COALESCE(r.updated_at,m.updated_at) DESC,k.group_jid,k.member_jid LIMIT $limit
  `).all({ $accountId: accountId, $groupJid: groupJid, $limit: limit });
  return rows.map(row => {
    const hasRelation = Boolean(row.relation_id);
    const relationData = parse(row.relation_data);
    const memberData = parse(row.data_json);
    const manualLocked = Boolean(hasRelation ? row.relation_locked : row.manual_locked);
    const isExcluded = Boolean(row.is_excluded);
    const observed = row.source === 'ws-native-group-monitor' && ['active', 'left', 'removed'].includes(row.status)
      && !(hasRelation && manualLocked);
    const trusted = !isExcluded && hasRelation && row.trusted_customer_id && ['在群', '已退群', '被移除'].includes(row.relation_status) &&
      (!row.review_reason || (manualLocked && row.review_reason === 'manual-lock')) &&
      (manualLocked || row.confidence >= 0.6) && (allowMock || relationData.origin !== 'stage3-isolated-mock');
    const customerId = trusted ? row.trusted_customer_id : '';
    // Older native member rows stored the platform event clock in first/last_seen_at.
    // Prefer the original authorized observations, including late and repeated deliveries.
    const legacyNativeClock = row.source === 'ws-native-group-monitor' && !isExcluded;
    const memberEvidence = parse(row.evidence_json);
    // A repeat sighting can refresh a badge while the CRM relationship remains unchanged.
    const observedAt = legacyNativeClock && typeof memberEvidence.observedAt === 'string' ? memberEvidence.observedAt : '';
    return {
      id: row.member_id || row.relation_id,
      accountId, groupJid: row.group_jid, groupName: row.group_name, verifiedName: row.verified_name || '', alias: row.operator_alias || '',
      memberJid: row.member_jid, memberPhone: observed ? row.member_phone : hasRelation ? row.relation_phone : row.member_phone || '',
      displayName: row.display_name || '', role: row.role || 'unknown',
      status: isExcluded ? 'excluded' : observed ? row.status : hasRelation ? statuses[row.relation_status] || 'unknown' : row.status || 'unknown',
      isExcluded,
      firstSeenAt: row.first_observed || (!legacyNativeClock && row.first_seen_at) || '',
      lastSeenAt: observedAt > (row.last_observed || '') ? observedAt : row.last_observed || (!legacyNativeClock && row.last_seen_at) || '',
      firstConfirmedJoinAt: row.confirmed_join || '', lastConfirmedExitAt: row.confirmed_exit || '',
      source: observed ? row.source : hasRelation ? row.event_source || relationData.origin || 'membership-ledger' : row.source || 'member-record',
      manualLocked, customerId, customerName: trusted ? row.customer_name || '' : '',
      customerLinkStatus: isExcluded ? 'excluded' : customerId ? 'linked' : row.relation_customer_id ? 'unverified' : 'unlinked',
      reviewReason: hasRelation ? row.review_reason || '' : '',
      evidence: hasRelation && !observed ? { lastEventKey: row.last_event_key || '', confidence: row.confidence } : memberEvidence,
      correlationId: String((hasRelation ? relationData : memberData).correlationId || ''),
      data: { ...(hasRelation ? relationData : memberData), customerId },
      createdAt: hasRelation ? row.relation_created_at : row.created_at,
      updatedAt: hasRelation ? row.relation_updated_at : row.updated_at,
    };
  });
}

module.exports = { queryMembers };
