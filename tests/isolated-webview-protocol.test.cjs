'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { hostMessages, observeHostTiming, validateResult, assertNativeLifecycle } = require('./helpers/isolated-webview-runner.cjs');
const { runIsolatedRenderer } = require('./helpers/isolated-renderer.cjs');
const { runProcessLifecycle } = require('./helpers/isolated-edge-runner.cjs');
const ready = JSON.stringify({ kind: 'ready', browserPid: 123 }) + '\n';

test('native stream survives partial lines without inventing an initialization result', () => {
  const stream = hostMessages();
  assert.equal(stream.read(ready.slice(0, -2), 'ready'), undefined);
  assert.equal(stream.read(ready, 'ready').browserPid, 123);
  assert.equal(stream.read(ready, 'result'), undefined);
});

test('native readiness timing distinguishes complete late replies and allowlists only host stages and durations', () => {
  const observation = observeHostTiming();
  const stage = (phase, elapsedMs) => JSON.stringify({ kind:'webview-stage', phase, elapsedMs, extra:'private fixture detail' })+'\r\n';
  const nativeReady = '{"kind":"ready","hostBackend":"win32-controller","profile":"private-test-profile"}\r\n';
  observation.chunk('stderr', stage('environment', 4) + stage('private fixture detail', 7) + 'unexpected native stderr\r\n', 9);
  observation.chunk('stdout', nativeReady.slice(0, -2), 28490);
  observation.chunk('stderr', stage('navigation', 23000).slice(0, -1), 28492);
  assert.equal(observation.readyReplyMs, null);
  assert.deepEqual(observation.evidence(28500), { workDeadlineMs:28500, readyReplyMs:null, readyReplyTiming:'not-observed',
    stages:[{ phase:'environment', hostMs:4, seenMs:9 }] });
  observation.chunk('stdout', nativeReady.slice(-2), 28501);
  assert.equal(observation.readyReplyMs, 28501);
  observation.chunk('stderr', '\n'+stage('core', -1), 28505);
  assert.deepEqual(observation.evidence(28500), { workDeadlineMs:28500, readyReplyMs:28501, readyReplyTiming:'at-or-after-work-deadline',
    stages:[{ phase:'environment', hostMs:4, seenMs:9 }, { phase:'navigation', hostMs:23000, seenMs:28505 }] });
  const oversized = observeHostTiming();
  oversized.chunk('stdout', 'x'.repeat(8192) + '\n' + nativeReady, 7);
  oversized.chunk('stderr', stage('core', 2).repeat(50), 8);
  assert.equal(oversized.evidence(28500).readyReplyTiming, 'not-observed');
  assert.equal(oversized.evidence(28500).stages.length, 32);
});

test('an early reply buffered before the reader registers stays observable without changing the close proof', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-webview-readiness-'));
  let cleanupSafe = false;
  const timing = observeHostTiming();
  const protocol = hostMessages();
  let observeReady;
  const buffered = new Promise(resolve => { observeReady = resolve; });
  try {
    const child = `
      console.error(JSON.stringify({kind:'webview-stage',phase:'environment',elapsedMs:1}));
      console.log(JSON.stringify({kind:'ready',hostBackend:'win32-controller',browserPid:123}));
      console.log(JSON.stringify({kind:'result',value:'isolated fixture'}));
      process.stdin.resume();
      process.stdin.on('end',()=>console.log(JSON.stringify({kind:'closed'})));
    `;
    const { metadata, result } = await runProcessLifecycle({ command:process.execPath, args:['-e',child], root,
      evidenceDirectory:root, timeoutMs:6000,
      observeChunk(stream, data, atMs) {
        timing.chunk(stream, data, atMs);
        if (timing.evidence(4500).readyReplyMs !== null) observeReady();
      },
      async readResult(context) {
        await context.wait(buffered, 'controlled-output-buffered');
        const reply = await context.waitForOutput(output => protocol.read(output, 'ready'));
        assert.equal(reply.browserPid, 123);
        return (await context.waitForOutput(output => protocol.read(output, 'result'))).value;
      },
      async requestClose(context) {
        protocol.armClose(context.stdout);
        context.child.stdin.end();
        await context.waitForOutput(output => protocol.read(output, 'closed'));
      },
      dispose(context) { protocol.finish(context.stdout); context.metadata.hostTiming = timing.evidence(context.workDeadlineMs); },
    });
    cleanupSafe = metadata.cleanupSafe;
    assert.equal(result, 'isolated fixture');
    assert.equal(metadata.hostTiming.readyReplyTiming, 'before-work-deadline');
    assert.equal(metadata.streamsClosed, true);
    assert.deepEqual(metadata.exit, { code:0, signal:null });
  } catch (error) {
    cleanupSafe = error.cleanupSafe === true;
    throw error;
  } finally {
    if (cleanupSafe) fs.rmSync(root, { recursive:true, force:true });
  }
});
for (const mode of ['complete', 'startup-stalled', 'render-stalled']) {
  test('separate startup and render deadlines: ' + mode, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-webview-phases-'));
    const timing = observeHostTiming(), protocol = hostMessages();
    // Delay readiness long enough that the render budget alone would expire.
    const child = `
      const mode = process.argv[1];
      let ready = false;
      if (mode !== 'startup-stalled') setTimeout(() => {
        ready = true;
        console.log(JSON.stringify({kind:'ready', hostBackend:'win32-controller'}));
        if (mode === 'complete') setTimeout(() => console.log(JSON.stringify({kind:'result',value:7})), 250);
      }, 4200);
      process.stdin.resume();
      process.stdin.on('end', () => { if (ready) console.log(JSON.stringify({kind:'closed'})); });
    `;
    const timeoutMs = 4000, startupTimeoutMs = mode === 'startup-stalled' ? 6000 : 15000;
    let readCount = 0, closeCount = 0, metadata;
    try {
      const pending = runProcessLifecycle({
        command:process.execPath, args:['-e', child, mode], root, evidenceDirectory:root,
        timeoutMs, startupTimeoutMs, observeChunk:timing.chunk,
        async waitForReady(context) {
          await context.waitForOutput(output => protocol.read(output, 'ready'));
          return timing.readyReplyMs;
        },
        async readResult(context) {
          readCount++;
          return (await context.waitForOutput(output => protocol.read(output, 'result'))).value;
        },
        async requestClose(context) {
          closeCount++;
          const initialized = protocol.read(context.stdout, 'ready');
          if (initialized) protocol.armClose(context.stdout, !context.metadata.resultReady);
          context.child.stdin.end();
          if (initialized) await context.waitForOutput(output => protocol.read(output, 'closed'));
        },
      });
      if (mode === 'complete') {
        const finished = await pending;
        metadata = finished.metadata;
        assert.equal(finished.result, 7);
      } else {
        await assert.rejects(pending, error => {
          metadata = error.metadata;
          return error.code === 'EDGE_RUNNER_TIMEOUT' && error.phase === (mode === 'startup-stalled' ? 'renderer-startup' : 'result');
        });
      }
      assert.equal(readCount, mode === 'startup-stalled' ? 0 : 1);
      assert.equal(closeCount, 1);
      assert.equal(metadata.status, mode === 'complete' ? 'Passed' : 'Failed');
      assert.equal(metadata.maximumLifecycleMs, startupTimeoutMs + timeoutMs);
      const action = metadata.events.find(event => event.event === 'renderer-action-budget-started');
      if (mode === 'startup-stalled') {
        assert.equal(action, undefined);
      } else {
        assert.ok(metadata.startupElapsedMs > timeoutMs);
        assert.ok(Math.abs(action.closeDeadlineMs - (metadata.startupElapsedMs + timeoutMs)) < 1);
        assert.ok(Math.abs(action.closeDeadlineMs - action.workDeadlineMs - timeoutMs / 4) < 1);
      }
      assert.equal(metadata.cleanupSafe, true);
      assert.equal(metadata.forceTerminated, false);
      assert.equal(metadata.streamsClosed, true);
      assert.deepEqual(metadata.exit, {code:0, signal:null});
    } finally {
      if (metadata?.cleanupSafe) fs.rmSync(root, {recursive:true, force:true});
    }
  });
}

test('duplicate phases and out-of-order native results fail closed', () => {
  assert.throws(() => hostMessages().read(ready + ready, 'ready'), /exactly once/);
  assert.throws(() => hostMessages().read('{"kind":"result"}\n', 'result'), /follow native initialization/);
  assert.throws(() => hostMessages().read('{"kind":"closed"}\n', 'closed'), /initialized Core/);
});
test('invalid messages and an explicit native failure cannot become a ready result', () => {
  assert.throws(() => hostMessages().read('bad json\n', 'ready'), { code: 'HOST_PROTOCOL_INVALID' });
  assert.throws(() => hostMessages().read('{"kind":"other"}\n', 'ready'), /protocol/);
  assert.throws(() => hostMessages().read(ready + '{"kind":"error","code":"PROFILE_MISMATCH"}\n', 'ready'), { code: 'HOST_RENDER_FAILED' });
});
test('a preemptive close cannot be replayed as an acknowledged shutdown', () => {
  const resultLine = '{"kind":"result"}\n';
  const closed = '{"kind":"closed"}\n';
  assert.throws(() => hostMessages().read(ready + closed + resultLine, 'result'), /explicit close request/);
  assert.throws(() => hostMessages().read(ready + resultLine + closed, 'result'), /explicit close request/);
  const stream = hostMessages(), output = ready + resultLine;
  stream.read(output, 'result');stream.armClose(output);
  assert.equal(stream.read(output + closed, 'closed').kind, 'closed');
  stream.finish(output + closed);
  assert.throws(() => stream.finish(output + closed + closed), /exactly once/);
});
test('trailing errors and partial protocol records fail after native shutdown', () => {
  for(const trailer of ['{"kind":"error","code":"LATE"}\n','{"kind":']){
    const stream=hostMessages(), output=ready+'{"kind":"result"}\n';
    stream.read(output,'result');stream.armClose(output);
    assert.throws(()=>stream.finish(output+'{"kind":"closed"}\n'+trailer));
  }
});

function lifecycleMetadata(...ending) {
  return {
    timeoutMs: 30000, streamsClosed: true, browserPid: 123, exit: { code: 0, signal: null },
    events: [
      { event: 'webview-core-ready' }, { event: 'result-verified' }, { event: 'result-ready' },
      { event: 'close-requested' }, { event: 'webview-close-requested' }, ...ending,
    ],
  };
}

const processExit = { event: 'process-exit', code: 0, signal: null };
const coreExit = { event: 'webview-browser-exited', normal: true, browserPid: 123 };
const streamsClosed = { event: 'streams-close' };

test('actual host exit and the buffered Core closure can be observed in either order', () => {
  assertNativeLifecycle(lifecycleMetadata(coreExit, processExit, streamsClosed));
  assertNativeLifecycle(lifecycleMetadata(processExit, coreExit, streamsClosed));
});

test('host and Core exit evidence must both follow the explicit close request', () => {
  for (const exit of [processExit, coreExit]) {
    const remaining = exit === processExit ? coreExit : processExit;
    const metadata = lifecycleMetadata(remaining, streamsClosed);
    const closeRequest = metadata.events.findIndex(row => row.event === 'webview-close-requested');
    metadata.events.splice(closeRequest, 0, exit);
    assert.throws(() => assertNativeLifecycle(metadata), new RegExp('in order: ' + exit.event));
  }
});

test('missing or duplicate close evidence and premature stream closure cannot pass', () => {
  for (const event of [processExit, coreExit, streamsClosed]) {
    const ending = [processExit, coreExit, streamsClosed];
    assert.throws(() => assertNativeLifecycle(lifecycleMetadata(...ending.filter(row => row !== event))), /must complete once in order/);
    assert.throws(() => assertNativeLifecycle(lifecycleMetadata(...ending, event)), /must complete once in order/);
  }
  for (const ending of [[processExit, streamsClosed, coreExit], [coreExit, streamsClosed, processExit]]) {
    assert.throws(() => assertNativeLifecycle(lifecycleMetadata(...ending)), /in order: streams-close/);
  }
});

test('the owned PID, actual exit status, complete streams and original deadline remain necessary', () => {
  for (const wrongCore of [{ ...coreExit, browserPid: 124 }, { ...coreExit, normal: false }]) {
    assert.throws(() => assertNativeLifecycle(lifecycleMetadata(processExit, wrongCore, streamsClosed)), /exact Core browser/);
  }
  const metadata = lifecycleMetadata(processExit, coreExit, streamsClosed);
  assert.throws(() => assertNativeLifecycle({ ...metadata, exit: { code: 1, signal: null } }), /Native host must exit normally/);
  assert.throws(() => assertNativeLifecycle(lifecycleMetadata({ ...processExit, signal: 'SIGTERM' }, coreExit, streamsClosed)), /Observed host exit/);
  assert.throws(() => assertNativeLifecycle({ ...metadata, streamsClosed: false }), /streams must actually close/);
  assert.throws(() => assertNativeLifecycle({ ...metadata, timeoutMs: 31000 }), /30-second deadline/);
});

const url = new URL('file:///C:/synthetic/fixture.html?case=1');
const viewport = { width: 1920, height: 1080 };
const result = () => ({ navigation: { id: 1, succeeded: true, url: url.href }, viewport,
  value: JSON.stringify([{ viewport, actualValue: 7 }]) });
test('completed native matrix preserves the actual data and exact viewports', () => {
  assert.equal(validateResult(result(), [viewport], url, viewport)[0].actualValue, 7);
});
test('missing, failed or foreign native navigation is rejected', () => {
  for (const navigation of [null, { id: 1, succeeded: false, url: url.href },
    { id: 1, succeeded: true, url: 'file:///C:/synthetic/previous.html' }]) {
    assert.throws(() => validateResult({ ...result(), navigation }, [viewport], url, viewport), /exact successful native navigation/);
  }
});
test('empty, partial, reordered and incorrectly sized matrices cannot pass', () => {
  assert.throws(() => validateResult({ ...result(), value: '[]' }, [viewport], url, viewport), /Every real renderer case/);
  assert.throws(() => validateResult({ ...result(), value: '[{}]' }, [viewport], url, viewport), /exactly match/);
  assert.throws(() => validateResult({ ...result(), viewport: { width: 640, height: 480 } }, [viewport], url, viewport), /Core viewport/);
  const second = { width: 1280, height: 720 };
  assert.throws(() => validateResult({ ...result(), value: JSON.stringify([{viewport:second},{viewport}]) }, [viewport,second], url, viewport), /exactly match/);
});
test('an unknown backend never silently falls back to another engine', async () => {
  const before = process.env.ZHIKE_VISUAL_BACKEND;
  try {
    process.env.ZHIKE_VISUAL_BACKEND = 'invented';
    await assert.rejects(runIsolatedRenderer({}), /Unknown visual renderer backend/);
  } finally {
    if (before === undefined) delete process.env.ZHIKE_VISUAL_BACKEND;
    else process.env.ZHIKE_VISUAL_BACKEND = before;
  }
});
