'use strict';

const assert = require('node:assert/strict');

function assertDurableWsCaptureHandoff(host) {
  const method = name => {
    const declarations = [...host.matchAll(new RegExp('^    (?:private|internal|public|protected) [^\\r\\n{};=]*\\b' + name + '\\s*\\(', 'gm'))];
    assert.equal(declarations.length, 1, 'expected one declaration of ' + name);
    return declarations[0].index;
  };
  const begin = method('FlushWsQueueAsync');
  const end = method('AcknowledgeWsCaptureAsync');
  assert.ok(begin >= 0 && end > begin, 'inspect the native queue flush');
  const flush = host.slice(begin, end).replace(/\s+/g, ' ');
  const acknowledge = 'await AcknowledgeWsCaptureAsync(request, receipt, timeout.Token);';
  assert.equal(flush.split('AcknowledgeWsCaptureAsync(').length - 1, 1, 'fresh and replayed receipts share a single acknowledgement');
  const replay = flush.indexOf('if (item.ReceiptJson is { } storedReceipt) {');
  const fresh = flush.indexOf('} else {', replay);
  const ack = flush.indexOf(acknowledge);
  assert.ok(replay >= 0 && fresh > replay && ack > fresh, 'both receipt paths precede acknowledgement');

  const replayBranch = flush.slice(replay, fresh);
  const verify = replayBranch.indexOf('ApiClient.RequireMatchingWsCaptureReceipt(request, receipt);');
  const confirm = replayBranch.indexOf([
    'var revalidated = await api.IngestWsBatchAsync(request, timeout.Token, requireExistingReceipt: true);',
    'ApiClient.RequireMatchingWsCaptureReceipt(request, revalidated?.Receipt);',
    'if (revalidated?.Replay != true) throw new InvalidDataException(',
  ].join(' '));
  assert.ok(verify >= 0 && confirm > verify && replayBranch.trimEnd().endsWith('receipt = revalidated.Receipt;'),
    'a stored receipt must match locally, replay on the current Sidecar and use the confirmed result');
  assert.ok(flush.slice(fresh, ack).includes([
    'receipt = (await api.IngestWsBatchAsync(request, timeout.Token))?.Receipt;',
    'ApiClient.RequireMatchingWsCaptureReceipt(request, receipt);',
    'if (!await _wsQueue.StoreReceiptAsync(item.Id, receipt!, cancellationToken)) continue;',
    '} if (receipt is null) continue;',
  ].join(' ')),
    'a fresh Sidecar receipt must match and persist on the same queued item before acknowledgement');
  assert.ok(flush.slice(ack).startsWith([
    acknowledge, 'await _wsQueue.RemoveAsync(item.Id, cancellationToken);', 'GetBridge().Publish("sync.updated"',
  ].join(' ')),
    'acknowledge the durable receipt before removing the packet and publishing its commit');
}

module.exports = { assertDurableWsCaptureHandoff };
