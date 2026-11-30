import core from '../../resources/app/modules/ws-workbench-core.js';

const profileFields = {
  age: 'age',
  occupation: 'occupation',
  investment_years: 'investmentYears',
};
const isEmpty = value => value == null || (typeof value === 'string' && !value.trim());

export function buildHistoryReview({ records, verifiedPeer, customers }) {
  if (!/^\d{5,25}@s\.whatsapp\.net$/.test(verifiedPeer ?? '')) return { status: 'identity-pending' };
  const matching = customers.filter(customer => !customer.deleted && !customer.excluded && customer.verifiedPeer === verifiedPeer);
  if (matching.length !== 1) return { status: matching.length ? 'identity-conflict' : 'customer-pending' };
  const [customer] = matching;
  const scoped = records.filter(record => record.conversationKey === verifiedPeer);
  const incoming = scoped.filter(record => record.direction === 'incoming');
  const analysis = core.explicitDirectProfileAnalysis(incoming.map(record => ({
    id: record.messageId,
    direction: 'receive',
    originalText: record.body,
    data: { bodyAttribution: 'direct-author' },
  })));
  const suggestions = Object.entries(analysis?.profileFacts ?? {}).flatMap(([field, fact]) => {
    const property = profileFields[field];
    return property && isEmpty(customer[property]) ? [{ field, ...fact }] : [];
  });
  const newest = records => records.reduce((current, record) => !current || record.sentAt > current.sentAt ? record : current, null);
  const lastIncoming = newest(incoming);
  const lastOutgoing = newest(scoped.filter(record => record.direction === 'outgoing'));
  const reminder = lastIncoming && (!lastOutgoing || lastIncoming.sentAt > lastOutgoing.sentAt)
    ? { customerId: customer.id, sourceMessageId: lastIncoming.messageId, reason: '待回复最近一条客户消息' }
    : null;
  return { status: 'review', customerId: customer.id, suggestions, reminder };
}
