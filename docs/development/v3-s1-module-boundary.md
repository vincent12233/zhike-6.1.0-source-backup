# V3.0 S1 普通 WS 与专用 WS 边界审计

审计源提交为 `6304295b08e60f64109bba5044d0e11317917bb5`。当前任务先确认两模块是否独立，并定位影响账号安全和数据完整性的缺口。S1 和后续本地保护修正在 `codex/zhike61-v3-s1` 分支，原候选保存在私有候选分支和已验证的本地 Git bundle。生产 `main` 在本轮核查时为 `2bf417e8ae4ebd6ed601c29e6e5fbd93b8e32fcf`。

## 基线事实

| 层面 | 当前实现与证据 | V3 验收状态 |
| --- | --- | --- |
| 入口、导航、页面 | 主侧栏只有「WS 工作台」。群组监测位于这个根路由的内部导航。现有「群组管理」归 CRM，需保留其职责。 [主侧栏](../../resources/app/index.html#L38) · [路由处理](../../resources/app/app.js#L2202) · [WS 控制器](../../resources/app/modules/ws-workbench.js#L3887) | **Failed** |
| 模块控制和任务 | 一个 JS 控制器、一组选中账号、同一后台定时器。当前用途决定该定时器走普通采集还是群监测。切换账号会重置两类页面状态，显式关闭会停止共享调度。原生池按账号键缓存一个会话，原生服务仅有一项前台选择。 [前端调度](../../resources/app/modules/ws-workbench.js#L426) · [原生服务](../../desktop/src/Zhike.Desktop/Services/WsRuntimeService.cs#L73) · [会话池](../../desktop/src/Zhike.Desktop/Services/WsWebViewSessionPool.cs#L79) | **Failed** |
| 同账号与不同账号 | 前台和采集分别使用不同用户数据目录。账号记录仅有一个互斥 `purpose`，变更会暂停原群监测目标、重置相关设置。原生缓存按忽略大小写查找，SQLite 账号键按区分大小写查找，需检测旧数据里的大小写冲突。 [Profile 管理](../../desktop/src/Zhike.Desktop/Services/WebViewProfileService.cs#L18) · [迁移 026](../../resources/app/migrations/026-ws-account-purpose.sql) · [用途变更](../../resources/app/server.mjs#L2868) | 同账号复用 **Failed**，真实不同账号隔离 **NotTested** |
| 登录资料保护 | 基线的 `clear-session` 先关闭控件，再进入按路径推断的递归清理，覆盖旧 collector 目录。切换到共享 Profile 前须禁用此入口并保全全部旧目录。 [桥接命令](../../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs#L1714) · [路径清理](../../desktop/src/Zhike.Desktop/Services/WebViewProfileService.cs#L58) | **Failed** |
| 普通私聊 | 可按用户显式操作读取当前已打开私聊的渲染内容。基线心跳和观察器还会调度自动补采，在隐藏页面点击聊天行并强制滚动。现有未读再检查无法满足 V3 的无隐藏导航要求。固定脚本和原生定时频率也未证明历史描述中的 B5.2 退避。 [点击路径](../../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs#L4739) · [自动调度](../../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs#L4987) | 已打开私聊真实验收 **NotTested**。未打开私聊的合规完整采集 **Unsupported** |
| 专用 WS | 已有角色检查、群目录、目标和成员账本。现有启用目标只授权成员监测。生产群组管理正文写入仍关闭，隔离 Mock 群正文测试不代表真实群消息能力。未知身份和不完整成员快照不得用于断定退群或手机号。 [生产群管理](../../resources/app/server.mjs#L917) · [群监测目标](../../resources/app/server.mjs#L2973) | 本地群成员能力 **Partial**。真实群发现、授权、正文和成员 **NotTested** |
| Checkpoint 和故障窗口 | 历史和群事件在 JSON 入队后即向页面 ACK，先于后续 HTTP 入库和 SQLite 提交。后续 flush 根据 HTTP 成功移除队列项。合成复现中，更旧的普通历史 chunk 还可以把已完结的 cursor 和完整性状态回退。 [提前 ACK](../../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs#L3022) · [队列 flush](../../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs#L3140) · [游标写入](../../resources/app/server.mjs#L3566) | **Failed，P0** |
| 归属、授权和 fencing | 批次协议没有模块、控件会话和授权世代，服务按投递时账号用途分流。撤销后重授缺少区分旧批次的证据。Worker fencing 的隔离回归通过，生产 Worker 继续关闭。 [批次协议](../../desktop/src/Zhike.Desktop/Services/ApiClient.cs#L79) · [入库分流](../../resources/app/server.mjs#L3441) | 原生采集端到端提交边界 **Failed，P0** |
| CRM、VIP 与白名单 | 身份不确定时保留现有去重与人工审核。VIP 是客户标签。基线合成复现中，先绑定客户再加入白名单，仍可通过普通 AI 资格检查并在确认后写 CRM。白名单当前缺少专用变更审计，TXT 与批量默认排除尚待核对或补齐。 [分析资格](../../resources/app/server.mjs#L2303) · [CRM 确认写入](../../resources/app/server.mjs#L4363) | 白名单实时保护 **Failed，P0** |
| SQLite 与备份 | 现有私聊、群目录、群成员、群消息和 CRM 账本可复用。设备包当前明确处理 Schema 025/026。Schema 026、028、035 有同编号不同校验和，后续仍需独立的跨链协调方案。 [迁移登记](../database-migrations.md) · [设备包兼容读](../../resources/app/device-migration-snapshot.cjs#L47) | 同链基线 **Passed**，跨链集成 **Blocked** |

浏览器合成测试在基线实际验证当前单工作台、互斥账号角色和 SQLite。群监测、群消息生产门禁、前端桥接和迁移检查均使用隔离数据。真实 Windows 上的两个模块、同账号一处扫码、不同账号并行和 WhatsApp 采集均为 **NotTested**。

## 最小拆分

保留侧栏现有项目、标题、顺序和行为。在「WS 工作台」之后只加一个「专用 WS」入口。原入口进入普通私聊根路由。专用入口拥有独立根路由、控制器、导航、账号选择、任务、日志和故障恢复。群组监测退出普通工作台内部导航，CRM「群组管理」继续承载既有业务。

```mermaid
flowchart TD
  A[现有 WS 工作台入口] --> B[普通 WS 控制器与 WebView2]
  C[新增专用 WS 入口] --> D[专用 WS 控制器与 WebView2]
  B --> E[账号登记与官方 Profile 管理]
  D --> E
  B --> F[普通私聊任务与隔离检查点]
  D --> G[专用群组任务与隔离检查点]
  F --> H[现有队列 Worker IPC 与 Sidecar]
  G --> H
  H --> I[(现有 SQLite 分域账本)]
  I --> J[按可信身份关联 CRM]
```

- 登录身份与模块用途分开。以稳定账号身份选取已确认的规范 Profile。不同账号各有唯一 Profile。使用 WebView2 官方持久化 Profile 与用户数据目录复用同账号认证。每模块创建独立控制器和控件。旧 Profile 原位保全，遇到账号键冲突要求用户确认归属。共享浏览器进程、真实 WhatsApp 窗口竞争和账号退出影响需 B5.3 实测。 [Microsoft Profile 文档](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/multi-profile-support)
- 模块状态、任务、停止与释放按 `module + accountId + sessionGeneration` 区分。授权和提交另带群组或会话范围及授权世代。群正文默认关闭，启用、批量启用和撤销分别审计。继续复用现有 Sidecar、Worker、SQLite 和 IPC。
- 按 `accountId + module + target + sessionGeneration + grantEpoch + batchId` 验证批次。事实写入、完整性和单调 checkpoint 在同一事务确认。只有逐批提交回执可推进当前会话。重复已提交的批次返回已确认回执。失效授权、旧会话及旧代 ACK 不更新现有记录。旧队列无法安全判定归属时在隔离区待核对。
- 群成员和私聊账本继续分开。合法关联通过 CRM 已确认身份。先保留现有与白名单、人工字段、去重、SQLite 失败和旧 Worker 相关的回归。新增并行账号、模块关闭、过期授权和重新授权的断点故障夹具。

用户已委托在 V3 范围内持续推进，S2 先实施这一处最小入口调整。S2–S7 分别提交并验证。B5.3–B5.5 需要受授权的 Windows 测试环境和测试账号。P29、群发、匿名 @ 及生产 Worker 保持冻结。下一阶段建议 GPT-6.2-astra 高推理，重点审查会话键、授权世代和迁移兼容。

## S1 本地安全验证

- `9d22c49e11dfa423849aa74bcbb5bae6febb7f73` 在普通 WS 资格与同步的共同门禁即时校验白名单。新增测试先建立可信关联并保存分析，再加入白名单，校验后续分析、已审核同步、既有聊天与 CRM 保留，以及删除名单条目后的资格恢复。
- `b6495f2aef38fb5a12273254db96758470fddc0f` 把普通后台观察限制到已渲染的私聊列表。原生和脚本拒绝未打开私聊的批量补采，拒绝清除 Profile 的旧桥接请求。45 轮合成心跳和页面变动未发生后台点击、滚动和正文查询。保留手工读取当前已打开私聊及专用群组监测。
- 在隔离检出对 `b6495f2` 运行 `node scripts/run-tests.cjs ws`，181/181 项通过。SQLite 迁移、隔离 fencing 和 AI Mock 另行运行并通过。真实 Windows 双模块与 WhatsApp 数据采集仍为 **NotTested**。

## 云端 CI 的实际基线

当前运行环境已应用修订 4，模式为 `unrestricted`。GitHub REST 的 CONNECT 和源站均返回 200，复用现有认证完成 Run、Job、真实失败日志和历史构件下载及来源校验。前一份修订 3 是仅添加 `api.github.com` 的受限草稿。

| 当前候选 `6304295b08e60f64109bba5044d0e11317917bb5` | 结果 |
| --- | --- |
| Windows | WinUI x64、原生测试、安装、实际启动、卸载均通过。GitHub Actions 存储配额使安装包和诊断上传失败，整条运行 **Failed**。运行器记录未签名包 114327104 字节及 SHA-256 `7367D3C70ACAA85FBD50F8E180613120597C3516DA6B127D81A7951CCAA73D5D`。该构件当前无法下载和复算。 [Windows Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45338822461) |
| Linux | 托管 runner 缺少 `rg`，原运行准备步骤 **Failed**。在独立 CI 分支固定安装 ripgrep 后，修复提交 `a66f553ae89679a1f5213e15f294e87041ffdb0a` 通过浏览器、业务、WS、群组、模拟 AI 和 SQLite 回归。 [原 Linux Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45338827442) · [修复后 Linux Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45341704800) |
| 草稿验证 PR | 仅用于隔离验证，当前候选及验证基线各自独立。 [PR #4](https://github.com/vincent12233/zhike-4.2-ws-workbench/pull/4) |

候选已固定在私有分支 `codex/zhike61-candidate-6304295`。首次私有草稿请求因 GitHub 源站 403 失败。改用经核验的固定候选分支作为草稿目标后，Windows 恢复作业实际检出原候选，通过安装验收并交付。下载复算的 SHA-256 为 `73d41846b0d6d02badc367f8a50d8d5d45cc65a499c773df1b5348e374d7aa7a`。两次安装回归均在隔离 Windows Runner，真实共享登录和 WhatsApp 采集仍待验收。 [原候选源码](https://github.com/vincent12233/zhike-4.2-ws-workbench/tree/codex/zhike61-candidate-6304295) · [Windows 恢复记录](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45343119258) · [原候选安装包](https://github.com/vincent12233/zhike-4.2-ws-workbench/releases/tag/untagged-41a0451bc59e163340c8)

## S2 双入口与展示边界

原侧栏「WS 工作台」进入普通 WS，「专用 WS」入口紧邻其后。普通和专用各自创建控制器、路由、页面、账号选择、调度和设置。普通专属的聊天和分析页面与专用的群监测、白名单分别挂载。两个控制器复用现有模块的渲染和通信实现，各自保存选择和内部页面。切换入口只移除上一模块的界面，后台会话按既有控制保留。

WinUI 的展示仍使用一个物理外层。可信壳路由、模块、页面、账号和序号必须与请求呈现的控件匹配。一个晚到的原生账号打开可能覆盖当前原生全局选择，现有校验阻止把另一模块的控件展示到错误入口，但可能暂时隐藏正确视图。S3 将原生选择和动作世代分别归属两个模块，S4 才处理经证实的共享认证。

本地最小复现还发现 v1 较早的私聊历史 chunk 在排队时缺失归属和世代。SQLite 可能用先前扫描的行数判定本次历史已完整，停用普通账号后投递旧队列也可能被接收。两项均纳入 S3/S6 的 Checkpoint 端到端验收。

| S2 验证 | 实际结果 |
| --- | --- |
| 本地提交 `e66391a2ea8e2ff5f6e78d35f43a34589b6f88fb` | WS 181/181。Chromium 使用临时 SQLite，验证专用启动保持普通闲置、独立选择、群监测绑定、白名单文件在刷新期间仍可预览，以及保存与删除。合成桌面桥接不会登录 WhatsApp。 |
| GitHub 验证提交 `ae47c5780a8ab3fb5aeb1c7dcae4a015f23310cd` | 与 S2 的唯一源码差异是 Linux runner 的 ripgrep 安装。Linux 迁移、安全、WS、群组、模拟 AI 和 Chromium 回归 **Passed**。 [Linux Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45343858176) |
| 同一 GitHub 验证提交的 Windows | WinUI x64、隔离 WS/SQLite、Worker/IPC、安装后启动和卸载通过。构件和诊断上传均因 Actions 配额失败，Run 整体 **Failed**。 [Windows Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45343862014) |
| 真实功能 | Windows 下两个模块同时运行、同账号扫码复用、不同账号隔离、真实群组和私聊采集，均为 **NotTested**。普通 WS 未打开私聊的完整历史采集为 **Unsupported**。 |

补测修正了独立工作区的手动刷新夹具。监测重启的测试使用每次 Sidecar 实例自身的时间，保留历史事件重放不能令监测恢复、真实新观测能够恢复及统计保持不变的断言。
