'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const core = require(path.join(repo, 'resources/app/modules/ws-workbench-core.js'));
const workbenchSource = fs.readFileSync(path.join(repo, 'resources/app/modules/ws-workbench.js'), 'utf8');
const serverSource = fs.readFileSync(path.join(repo, 'resources/app/server.mjs'), 'utf8');

const messages = Array.from({ length: 12 }, (_, index) => ({
  id: `message-${index}`,
  externalId: `external-${index}`,
  order: index,
  direction: index % 2 ? 'send' : 'receive',
  originalText: `${index === 6 ? 'MIDDLE_FACT occupation=Engineer ' : ''}${`message-${index} `.repeat(120)}`,
}));

function verifyPartition(maxChars, ranges) {
  const chunks = core.splitHistoryTranscript(messages, { maxChars });
  assert.deepEqual(chunks.map(chunk => [chunk.startIndex, chunk.endIndex]), ranges);
  for (const [index, chunk] of chunks.entries()) {
    const [start, end] = ranges[index];
    const expected = messages.slice(start, end + 1).map(message =>
      '[时间未知] ' + (message.direction === 'send' ? '我' : '客户') + '：' + message.originalText.trim()
    ).join('\n');
    assert.equal(chunk.text, expected, '每个分块必须保留原文、顺序和发送者');
    assert.equal(chunk.chunkNumber, index + 1);
    assert.equal(chunk.chunkCount, ranges.length);
    assert.ok(chunk.text.length <= maxChars && chunk.truncated === false);
  }
  return chunks;
}
// 保留相邻问答时，4000 字的请求不能总是装满三条消息。
verifyPartition(4000, [[0, 2], [3, 4], [5, 6], [7, 8], [9, 11]]);
const chunks = verifyPartition(5000, [[0, 2], [3, 6], [7, 10], [11, 11]]);
assert.match(chunks.map(chunk => chunk.text).join('\n'), /MIDDLE_FACT occupation=Engineer/);

let aiCalls = 0;
const analyses = chunks.map((chunk, index) => {
  aiCalls += 1;
  return core.parseAiResult(JSON.stringify({
    summary: `chunk-${index + 1}`,
    profileFacts: chunk.text.includes('MIDDLE_FACT')
      ? { occupation: { value: 'Engineer', state: 'known', confidence: 0.94, evidence: 'occupation=Engineer' } }
      : {},
    followupStrategy: {
      shouldFollowUp: true,
      qualificationScore: 40,
      qualificationReason: 'budget unknown',
      engagementScore: 50,
      engagementReason: 'customer replies',
      priorityScore: 45,
      scoreConfidence: 0.8,
    },
    confidence: 0.9,
  }));
});

const checkpointAfterTwo = core.mergeAiAnalyses(analyses.slice(0, 2), {
  expectedChunkCount: chunks.length,
  historyComplete: false,
});
assert.equal(checkpointAfterTwo.transcriptInfo.historyComplete, false, '部分断点不得误报全量完成');
const resumedMerge = core.mergeAiAnalyses([checkpointAfterTwo, ...analyses.slice(2)], {
  expectedChunkCount: chunks.length,
  historyComplete: true,
});
assert.equal(resumedMerge.profileFacts.occupation.value, 'Engineer', '断点续分析必须保留中间分块证据');
assert.equal(core.mergeAiAnalyses(analyses, { expectedChunkCount: chunks.length, historyComplete: true }).transcriptInfo.historyComplete, true);

aiCalls += 1;
const synthesis = core.parseAiResult(JSON.stringify({
  summary: 'final synthesis',
  profileFacts: {},
  followupStrategy: {
    shouldFollowUp: true,
    qualificationScore: 40,
    qualificationReason: 'budget unknown',
    engagementScore: 50,
    engagementReason: 'customer replies',
    priorityScore: 45,
    scoreConfidence: 0.8,
  },
  confidence: 0.9,
}));
const finalAnalysis = core.mergeAiAnalyses([resumedMerge, synthesis], {
  expectedChunkCount: 2,
  historyComplete: true,
});
assert.equal(aiCalls, chunks.length + 1, 'N 个历史分块应产生 N+1 次 AI 请求（含最终综合）');
assert.equal(finalAnalysis.profileFacts.occupation.value, 'Engineer', '最终综合遗漏某字段时不得删除分块已提取的证据');

assert.match(workbenchSource, /analyzeHistoryChunks\(analysisChunks,\s*conversation,\s*context,\s*aiJob\.job,\s*\{[\s\S]{0,240}signal/, '授权分析必须把持久化任务与可取消信号传入分块处理器');
assert.match(workbenchSource, /window\.zhikeAI\.request\([\s\S]{0,700}\},\s*\{\s*signal\s*\}\)/, '分块 AI 请求必须可在账号切换或关闭功能时取消');
assert.match(workbenchSource, /checkpoint\?\.chunkCount\s*===\s*chunks\.length/, '只允许与当前分块数一致的断点续跑');
assert.match(workbenchSource, /action:\s*'checkpoint'[\s\S]{0,220}completedChunks:\s*chunk\.chunkNumber/, '每个分块成功后必须保存进度');
assert.match(serverSource, /if\s*\(action\s*===\s*'checkpoint'\)[\s\S]{0,900}payload_json=\?,locked_at=\?,updated_at=\?/, '断点必须持久化并刷新任务租约');

console.log('WS chunked AI analysis: exact four- and five-chunk partitions, chronological full text, middle evidence retention and checkpoint contracts pass');
