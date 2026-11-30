import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';

const context = new AsyncLocalStorage();
const diagnosticKey = Symbol.for('zhike.qa.history-diagnostics');
const counters = {};
function count(stage) { counters[stage] = (counters[stage] ?? 0) + 1; }
globalThis[diagnosticKey] = {
  counters,
  trace: (type, task) => {
    if (type !== 6) return task();
    count('processing-start');
    return context.run(true, task);
  },
  notification: type => { if (type === 6) count('notification-received'); },
  stage: label => { if (context.getStore()) count(label); },
  active: () => Boolean(context.getStore()),
  httpFailure: error => {
    if (!context.getStore()) return;
    const code = error?.output?.statusCode;
    count(Number.isInteger(code) ? 'download-http-' + code : 'download-error');
  },
};

function replaceOnce(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) >= 0) {
    throw new Error('Baileys history diagnostic hook does not match the installed version');
  }
  return source.replace(before, after);
}

registerHooks({
  load(url, options, next) {
    const result = next(url, options);
    const history = /\/baileys\/lib\/Utils\/history\.js$/.test(url);
    const media = /\/baileys\/lib\/Utils\/messages-media\.js$/.test(url);
    const chats = /\/baileys\/lib\/Socket\/chats\.js$/.test(url);
    if (!history && !media && !chats) return result;
    let source = String(result.source);
    const handle = "const qaDiag = globalThis[Symbol.for('zhike.qa.history-diagnostics')];\n";
    if (history) {
      source = replaceOnce(source,
        'const stream = await downloadContentFromMessage(msg,',
        "qaDiag.stage('download-start');\n    const stream = await downloadContentFromMessage(msg,");
      source = replaceOnce(source, 'await pipeline(stream, inflater);', `if (qaDiag.active()) inflater.once('error', error => {
        if (String(error?.code ?? '').startsWith('Z_')) qaDiag.stage('inflate-error');
    });
    await pipeline(stream, inflater);
    qaDiag.stage('inflate-complete');`);
      source = replaceOnce(source, 'const syncData = proto.HistorySync.decode(buffer);', `let syncData;
    try { syncData = proto.HistorySync.decode(buffer); } catch (error) {
        qaDiag.stage('decode-error');
        throw error;
    }
    qaDiag.stage('decode-complete');`);
      source = replaceOnce(source,
        'downloadAndProcessHistorySyncNotification = async (msg, options, logger) => {',
        'downloadAndProcessHistorySyncNotification = (msg, options, logger) => qaDiag.trace(msg.syncType, async () => {');
      source = replaceOnce(source, 'return processHistoryMessage(historyMsg, logger);\n};',
        'const result = processHistoryMessage(historyMsg, logger);\n    qaDiag.stage("processed");\n    return result;\n});');
    } else if (media) {
      source = replaceOnce(source, `const fetched = await getHttpStream(downloadUrl, {
        ...(options || {}),
        headers
    });`, `let fetched;
    try { fetched = await getHttpStream(downloadUrl, { ...(options || {}), headers }); }
    catch (error) { qaDiag.httpFailure(error); throw error; }
    qaDiag.stage('download-http-open');`);
      source = replaceOnce(source, 'return fetched.pipe(output, { end: true });', `if (qaDiag.active()) {
        fetched.once('end', () => qaDiag.stage('download-complete'));
        fetched.once('error', error => {
            qaDiag.stage('download-stream-error');
            output.destroy(error);
        });
        output.once('end', () => qaDiag.stage('decrypt-complete'));
        output.once('error', error => {
            if (/^(ERR_OSSL_|ERR_CRYPTO_)/.test(String(error?.code ?? ''))) qaDiag.stage('decrypt-error');
        });
    }
    return fetched.pipe(output, { end: true });`);
    } else {
      source = replaceOnce(source, 'const historyMsg = getHistoryMsg(msg.message);',
        'const historyMsg = getHistoryMsg(msg.message);\n        if (historyMsg) qaDiag.notification(historyMsg.syncType);');
    }
    return { ...result, source: handle + source };
  },
});
