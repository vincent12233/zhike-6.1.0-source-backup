# P0 专用 WS 持续发现审查

基线为 `74ead45444c3bda9d662dd760739753b8e90f68c`，阅读了 V3.0 总纲及当前收敛约束。

## 旧分支复用结论

`372eb05`、`51a31aa`、`3750b9f` 的自动核验功能已由候选内 `74cc550` 与 `4f9ff8f` 的自动批次实现覆盖。现有 `canAutomaticallyVerifyGroups(capability)` 与旧实现同名，但现有实现使用原生授权能力、collector generation、事务回执和分批进度，支持专用模块内后台页、有限重试、无进展停机及两分钟六次限频。直接移植旧代码会产生重复入口和语义冲突。保留历史分支，用最新实现继续。

## 已复现的 P0 缺口

完成一次自动群核验后，如果 WhatsApp 列表在同一容器中新增一个没有稳定 JID 的群行，自动核验不会重新启动。

实际调用链如下。

- `ws-workbench.js` 的 `finishAutomaticVerificationBatch()` 在全量批结束后设置 `cycle.done=true`。
- `queueAutomaticVerification()` 只在 generation/layout revision 改变时重新激活该循环。
- Native renderer 的 `noteDirectoryMutations()` 会排入新的群行，`directoryRowObservation()` 对无稳定 JID 行返回 null。
- `refreshGroupDirectory()` 只在容器重新挂载/语言变化时提高 revision，新增未识别行不会触发，因此无法走后续主动核验。

在真实 Chromium 中执行生产 `BuildWsCollectorScript`，临时回归 `/tmp/zhike-new-group-probe.cjs` 把一个有群组头像但无 JID 的行加入当前 Groups 列表，经过 16 秒后 revision 仍为 `1 -> 1`。测试失败已保存到 `/tmp/zhike-new-group-probe.log`。该测试拦截全部页面网络，使用合成页面，无真实账号/数据访问。

命令为 `node --test --test-name-pattern='new unidentified dedicated group row' /tmp/zhike-new-group-probe.cjs`。测试统计 1 项失败。外层诊断命令包含 tail，退出码以测试日志为准。

## 修复范围建议

针对扫描之外新增的、确属群组候选但尚无可靠 JID 的列表行，安排有界的目录 revision 更新。保留当前 generation、原生授权、普通/专用角色及未读隔离。避免以任何昵称直接建档。新 revision 只唤醒既有主动核验，实际写入仍等待匹配的目录事务回执。

避免聊天预览、未读角标、头像网络刷新或扫描自身的 DOM 挂载不断重启。用同一目录内候选身份变化的稳定有界状态去重，并复用已有 15 秒 revision 节流和自动批次限频。确认新群失败后不会在相同内容下无限扫描。

必要回归应覆盖新增未识别群、相同节点重复通知、删除/重新插入、同名不同真实群由最终 JID 去重、普通私聊/未读/消息预览变化不触发、扫描内部 DOM 变化不触发、撤销/切号/会话失效不延续、目录回执才能提交，以及当前完整 WsGroupDirectoryBrowserTests 与 ws-independent-collector-runtime 行为测试。

普通 WS 原生能力仍明确 `AutomaticHistory=false`，更完整私聊历史采集属于后续核心工作。此次 P0 修复不能据此宣称完整闭环已交付。

## 已实施修复

本批在清理提交 `13c028e` 之后实施，修改 `LegacyUiHostPage.xaml.cs` 的群目录观察器和 `WsGroupDirectoryBrowserTests.cjs`。

- 当前专用目录在扫描之外出现新的未识别候选时，将既有 revision 更新排入同一 15 秒节流窗口。
- 候选指纹只比较可见标题及同名候选数量，不写入客户或群身份。实际身份仍使用原核验后的稳定 JID 与事务回执。
- 使用集合数量比较去除 DOM 节点重建噪声，同时允许同名第二候选唤醒核验。
- MutationObserver 只置重查标记，计算放入既有 450ms 防抖/最长 2 秒窗口。每次最多检查 200 个渲染行，筛选状态每批读取一次。稳定 heartbeat 和无关未读/预览变化不触发重查。
- 扫描内部 DOM 变动只更新随后基线，避免自动任务自己唤醒自己。撤销会话继续使整个目录能力失效。
- 原生生产能力 FROZEN、普通私聊未读保护、账号/授权世代、两分钟六次和无进展停止规则均由原入口继续约束。

最终专项运行 `node --test --test-name-pattern='Dedicated WhatsApp catalog mutations' desktop/tests/WsGroupDirectoryBrowserTests.cjs` 为 7/7 通过。覆盖新增候选、相同节点再挂载、同名节点替换、同名第二候选、私聊冲突、未读预览、扫描内部挂载、撤销、已有群增量保存、布局/语言变化和回执重试。

`node tests/ws-independent-collector-runtime.test.cjs` 和 `node tests/ws-group-discovery-contract.test.cjs` 通过，`git diff --check` 通过。

最终版本的浏览器验证范围为上述专项。较早实现快照的全量测试结果单独留存。真实 WhatsApp 待授权验收，Windows 原生检查通过独立分支工作流运行。修复提交为 `0ea1bc2`。
