'use strict';

const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const core = require('../../resources/app/modules/ws-workbench-core.js');
const pipeline = require('../../resources/app/modules/ai-job-pipeline-core.js');
const review = require('../../resources/app/modules/ai-crm-suggestion-core.js');
const { createMockProvider } = require('../../resources/app/modules/ai-mock-provider.js');
const dataset = require('../../tests/fixtures/ws-ai-evaluation.json');

async function main() {
  if (process.argv[2] === '--schema') {
    console.log(JSON.stringify(core.wsAnalysisOutputSchema, null, 2));
    return;
  }
  assert.equal(process.argv.length, 2, 'Use --schema to print the current JSON Schema.');
  const fixtures = Object.fromEntries(dataset.cases.map(sample => [sample.id, {
    summary: '隔离模拟分析', confidence: 0.96, profileFacts: sample.profileFacts,
  }]));
  const provider = createMockProvider({ fixtures });
  let correctFields = 0;
  let falsePositives = 0;
  let missedFields = 0;
  let blockedFacts = 0;
  const cases = [];
  for (const sample of dataset.cases) {
    const messages = sample.messages.map((message, order) => ({ ...message, order }));
    const prompt = core.buildNaturalChatAnalysisPrompt(core.buildFullHistoryTranscript(messages).text, { conversationId: sample.id });
    assert.match(prompt, new RegExp('prompt_version=' + core.WS_ANALYSIS_PROMPT_VERSION));
    assert.equal(prompt.split('\n').filter(line => line === '--- 聊天原文结束 ---').length, 1, sample.id);
    assert.doesNotMatch(prompt, /SYNTHETIC_LEAK_MARKER/);
    const result = await provider.analyze({ conversationId: sample.id });
    const data = JSON.stringify(result);
    assert.equal(core.validateWsAnalysisOutput(data), true, sample.id);
    const parsed = core.parseAiResult(data);
    const statements = messages.filter(message => message.direction === 'receive');
    const facts = core.groundedWsAnalysisFacts(parsed.profileFacts, statements);
    const actual = Object.fromEntries(Object.entries(facts).map(([field, fact]) => [field, fact.value]));
    for (const [field, value] of Object.entries(actual)) {
      if (Object.hasOwn(sample.expected, field) && JSON.stringify(sample.expected[field]) === JSON.stringify(value)) correctFields += 1;
      else falsePositives += 1;
    }
    for (const [field, expected] of Object.entries(sample.expected)) {
      if (!Object.hasOwn(actual, field) || JSON.stringify(actual[field]) !== JSON.stringify(expected)) missedFields += 1;
    }
    const rejected = Object.keys(sample.profileFacts).length - Object.keys(actual).length;
    blockedFacts += rejected;
    assert.deepEqual(actual, sample.expected, sample.id);
    cases.push({ id: sample.id, acceptedFields: Object.keys(actual).length, blockedFields: rejected });
  }
  for (const invalid of [
    '{broken', '[]', '{"summary":"缺少事实","confidence":0.9}',
    '{"summary":"超范围","confidence":1.5,"profileFacts":{}}',
    '{"summary":"伪造字段","confidence":0.9,"profileFacts":{"workspaceOwner":{}}}',
  ]) assert.equal(core.validateWsAnalysisOutput(invalid), false);

  const budget = core.wsAnalysisBudget(['合成输入'], {
    inputUsdPerMillion: 1, outputUsdPerMillion: 2, maxCostUsd: 1,
  });
  assert.equal(budget.tokensAllowed, true);
  assert.equal(budget.costAllowed, true);
  assert.equal(core.wsAnalysisBudget(['合成输入'], { inputUsdPerMillion: 1, outputUsdPerMillion: 2, maxCostUsd: 0.001 }).costAllowed, false);
  assert.equal(core.wsAnalysisBudget(['合成输入']).costAllowed, false, 'unknown prices fail closed');
  assert.equal(core.wsAnalysisBudget(['语'.repeat(22_000)]).tokensAllowed, false, 'budget uses bytes for multilingual prompts');
  assert.equal(core.wsAnalysisBudget(Array(6).fill('segment'), { reserveSynthesis: true }).tokensAllowed, false, 'synthesis consumes a model invocation');

  const deadline = AbortSignal.timeout(10);
  await assert.rejects(async () => {
    await wait(100, null, { signal: deadline });
    return provider.analyze({ conversationId: dataset.cases[0].id }, deadline);
  }, { name: 'AbortError' });
  await assert.rejects(provider.analyze({ conversationId: dataset.cases[0].id }, deadline), /已取消/);
  const retryInput = { id: 'eval-job', status: 'running', attempts: 1, maxAttempts: core.WS_ANALYSIS_LIMITS.queueAttempts };
  const retry = pipeline.scheduleRetry(retryInput, 'synthetic deadline', 0);
  assert.equal(retry.retry, true);
  assert.equal(pipeline.scheduleRetry({ ...retryInput, attempts: retryInput.maxAttempts }, 'synthetic deadline', 0).retry, false);
  const requestKey = { accountId: 'eval', conversationId: 'synthetic', sourceMessageId: 'msg-1', jobType: 'ws.ai.analysis' };
  assert.equal(pipeline.makeIdempotencyKey(requestKey), pipeline.makeIdempotencyKey({ ...requestKey }));
  assert.notEqual(pipeline.makeIdempotencyKey(requestKey), pipeline.makeIdempotencyKey({ ...requestKey, accountId: 'other-eval' }));

  const customer = { id: 'synthetic-customer', occupation: '', manualLockedFields: [] };
  const suggestion = review.validateCandidate({
    customerId: customer.id, fieldName: 'occupation', candidateValue: '园艺师', sourceEvidence: '我是园艺师', confidence: 0.97,
  });
  assert.equal(suggestion.verificationStatus, 'pending');
  assert.equal(review.preview(customer, suggestion).decision, 'approved');
  assert.equal(customer.occupation, '', 'preview must not write');
  assert.equal(review.approve(customer, suggestion).customer.occupation, '园艺师');
  assert.equal(review.approve({ ...customer, occupation: '教师' }, suggestion).applied, false);
  assert.equal(review.approve({ ...customer, manualLockedFields: ['occupation'] }, suggestion).applied, false);

  console.log(JSON.stringify({
    status: 'Passed',
    provider: provider.name,
    promptVersion: core.WS_ANALYSIS_PROMPT_VERSION,
    cases,
    fieldAccuracy: { correctFields, falsePositives, missedFields, blockedFacts },
    assertions: ['structured-output', 'grounding', 'untrusted-transcript', 'timeout', 'retry-cap', 'idempotency', 'token-budget', 'cost-ceiling', 'human-review'],
    liveProviderQuality: 'NotTested',
    nativeProviderTiming: 'NotTested',
    externalRequests: 0,
  }, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
