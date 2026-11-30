const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const legacy = fs.readFileSync(path.join(__dirname, '..', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8').replaceAll('\r\n', '\n');
const capability = fs.readFileSync(path.join(__dirname, '..', 'src', 'Zhike.Desktop', 'Services', 'WsCollectionCapability.cs'), 'utf8');

assert.match(legacy, /querySelector\(['"]#pane-side['"]\)/, '工作台必须用当前 WhatsApp 会话栏识别已登录状态');
assert.doesNotMatch(legacy, /documentElement\.style\.zoom\s*=/, '生产工作台不得缩放 WhatsApp 根节点，否则 WebView 底部留下空白并裁切二维码');

const loginProbe = legacy.match(/private async Task<\(string status, string detail\)> ProbeWsLoginStateAsync[\s\S]*?(?=\n    private async Task SetWsStatusAsync)/)?.[0] || '';
assert.match(loginProbe, /chat \? "已连接"/, '连接状态必须来自当前页面登录检测');
assert.match(loginProbe, /var isCurrent = App\.WsSessions\.IsCurrent\(accountId, generation, view\);\s+if \(publishStatus && isCurrent\)\s+\{\s+await SetWsStatusAsync\(accountId, status, cancellationToken\);/,
  '过期会话不能公布连接状态');
const wsMessageHandler = legacy.match(/private async void OnWsWebMessageReceived[\s\S]*?(?=\n    private bool CaptureProducerCurrent)/)?.[0] || '';
assert.ok(wsMessageHandler, '必须保留 WS 页面异步采集消息接收器');
assert.doesNotMatch(wsMessageHandler, /ReferenceEquals\(sender,\s*_wsView\.CoreWebView2\)/, '同一 WebView2 原生页面的回调包装对象可能不同，不能用引用相等丢弃采集包');
assert.match(wsMessageHandler, /IsAllowedWsPopupNavigation\(args\.Source\)/, '回调必须使用 HTTPS 官方 WhatsApp 域名白名单');
assert.match(wsMessageHandler, /OnWsWebMessageReceived\(string sessionAccountId, long sessionGeneration/, '异步采集包必须携带池化会话账号与代次');
assert.match(wsMessageHandler, /App\.WsSessions\.IsCurrent\(sessionAccountId, sessionGeneration, sourceView\)/, '异步采集包必须通过当前账号代次和来源视图栅栏');
assert.match(wsMessageHandler, /WsCollectorIngress\.TryAuthorize\(sourceSession, sessionGeneration, sourceView, claimedAccountId, collectorRole/,
  '页面声明账号和角色必须经过宿主实际来源视图鉴权');
assert.doesNotMatch(wsMessageHandler, /SetWsStatusAsync\(/, '入库消息不得充当连接状态观测');
assert.match(wsMessageHandler, /ApiClient\.ValidateWsCaptureBatch\(request, allowUnregisteredScan: true\);\s+if \(!CaptureProducerCurrent\(sourceSession, sourceView, producer\) \|\| !OwnsFilteredPacket\(\)\) return;\s+await _wsQueue\.EnqueueAsync\("api\/ws\/ingest\/batch", request\);\s+_ = FlushWsQueueAsync\(\);/,
  '队列落盘前须验证采集包和当前来源，落盘后再写入数据库');
assert.match(legacy, /_wsFlushGate/, 'WS 入库必须串行化，避免大批量扫描压死 SQLite sidecar');
assert.match(legacy, /CancelAfter\(TimeSpan\.FromSeconds\((?:10|15|20)\)\)/, 'WS 入库必须有短超时并可回退本机队列');
assert.match(legacy, /current\.length\s*>=\s*250/, '单个 WS 入库包必须限制记录数，避免同步 SQLite 长时间阻塞健康接口');
assert.match(legacy, /BuildWsCollectorScript\(session\.AccountId\)/, '独立扫码后的采集会话安装实际采集器');
assert.match(legacy, /session\.CollectorState != "running"/, '未运行或暂停的采集端不能接受采集命令');
assert.match(capability, /BackgroundCollection => Purpose is "ordinary" or "group-monitor"/);
assert.match(capability, /AutomaticHistory => false/);
assert.match(capability, /HistoryUnsupportedCode = "WS_UNOPENED_HISTORY_UNSUPPORTED"/);
assert.match(capability, /AutomaticAi => false/);
assert.match(capability, /ForegroundFallback => false/);
assert.match(capability, /ManualVisibleImport => Purpose == "ordinary"/);
assert.match(legacy, /case "discover-conversations":\s+return await ExecuteWsCaptureAsync\(requestId, id, "discover", cancellationToken\);/);
assert.match(legacy, /if \(kind == "discover"\)[\s\S]{0,750}ExecuteCollectorCommandAsync/,
  '发现必须通过独立采集视图');
assert.match(legacy, /if \(action == "collect-all-read"\)\s+return BridgeResponse\.Failure\(requestId, DesktopBridgeService\.CurrentVersion, WsCollectionCapability\.HistoryUnsupportedCode, WsCollectionCapability\.HistoryUnsupportedReason\);/,
  '未打开私聊的完整历史必须明确拒绝，不得退回前台');
assert.match(wsMessageHandler, /var inventoryOnly = fromBackgroundCollector && !groupMonitorOnly;\s+if \(inventoryOnly && \(GetBool\(root, "historyPacket"\) \|\| !string\.IsNullOrEmpty\(eventName\)\)\) return;/);
assert.match(wsMessageHandler, /!groupMonitorOnly && !inventoryOnly && root\.TryGetProperty\("messages", out var messageArray\)/,
  '普通后台列表同步不得保存聊天正文');
assert.match(legacy, /if \(kind is not \("messages" or "selection"\)\)/,
  '保留一次性人工可见原文或选中文本导入，不将其冒充完整历史');
assert.match(legacy, /BuildWsVisibleCaptureScript\(accountId\)/,
  '已有人工可见聊天导入路径保持可用');
assert.match(legacy, /RecoverLocalServiceAsync|EnsureLocalServiceAsync/, '工作台必须具备本机服务恢复路径');
assert.match(legacy, /_wsQueue\.EnqueueAsync\(/, '工作台必须先进入持久队列再写入数据库');

console.log('WS 运行时恢复与节流回归测试通过');
