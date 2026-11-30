# 桌面端业务收敛审计

审计基线为 `74ead45444c3bda9d662dd760739753b8e90f68c`，工作分支为 `codex/business-convergence-v3`。依据用户 V3.0 产品总纲与 V1.0 收敛指令。桌面源文件、XAML 事件、项目依赖、Bridge 路由、服务方法调用及全仓测试/脚本引用已交叉检索。运行仅涉及合成测试与项目编译。

## 真实入口与依赖

`App.OnLaunched → MainWindow → LegacyUiHostPage` 是当前桌面运行入口。`LegacyUiHostPage.HandleNativeBridgeAsync` 显式分派 `ws.accounts`、`legacy.api`、`ws.*`、`tools.*`、`ai.*`。无按 ApiClient 方法名反射调用。XAML 的 OnShellSizeChanged、OnWebViewHostSizeChanged、RetryHost、ShowHostDiagnostics 是有效事件绑定，虽 C# 文本中仅声明一次仍保留。

普通和专用 WS 使用独立路由及账号 purpose，原生层校验账号归属，拒绝跨工作区动作。每账号 session 持有 foreground 和 collector 两个 WebView，collector 单独认证。`WsRuntimeService → WsWebViewSessionPool → WsRuntimeCoordinator` 分别处理平台 UI 生命周期、有限容量资源池、调度状态/租约，职责不同。`LocalQueue` 保存尚未获 Sidecar 确认的采集包及撤权回执，区别于 SQLite 业务任务队列，不能合并删除。

`LegacyUiHostPage`、`LegacyApiAdapter`、`LegacyBridgeScript` 的 Legacy 名称来自嵌入页面契约，实际用于当前 WinUI。全仓未发现第二套活动 Electron 客户端或 Docker 桌面依赖。保留旧协议拒绝分支和历史 Profile 禁用方法，用于安全失败和旧调用兼容。

## 实际删除

| 标识 | 功能、文件 | 实际用途与调用 | 删除原因与结果 | 数据、安全、确认 | 验证 |
| --- | --- | --- | --- | --- | --- |
| N-D1 | ApiClient.cs 中 PreviewImportAsync/CommitImportAsync、3 个 ImportPreview DTO、2 个本地缓存、其独占转换/去重/PUT helper | 全仓无运行调用者，仅 ApiClientLocalContractTests 和 DesktopSmokeTests 静态断言。Bridge 通过 LegacyApiAdapter.SendAsync→ApiClient.SendJsonAsync 转发 API。有效导入在 app.js 的 commitCsvImportWithSnapshot/智能导入链 | 删除第二套未接入的 CRM 导入逻辑，其昵称匹配和本地业务转换已脱离当前统一导入规则。保留 GetCustomersAsync（NativeReadinessProbe 使用）、业务读 API、所有获授权 API 转发及网页导入 | 不涉及磁盘数据、表/迁移、凭据或历史格式。无用户可用入口变动，无需额外确认 | 当前网页导入、业务规则、原生契约通过，链接 ApiClient 的 NativeReadinessProbe 编译通过 |
| N-D2 | LegacyUiHostPage.xaml.cs 的 WsCollectionBlocked 私有方法 | 全仓仅声明，Bridge/事件/脚本无引用。有效状态使用 CollectionCapabilityFor(accountId) | 删除过时的固定普通账号 capability 响应 helper | 不涉及任何调用行为或数据，无需额外确认 | WS lifecycle、session pool、group monitor、P0 collector 契约通过 |
| N-E1 | AiBridgeService.cs 的 selectworkspace switch 与 STAGE51 白名单例外 | 固定返回 canceled=true、files=[]；与前端「选择代码文件夹」按钮对应，未实现真实选择能力 | 与前端审计同步删除空壳动作，其他 Provider/分析/审核能力保留 | 无文件读取、业务数据或凭据操作，删除不涉及有用入口确认 | AiBridgeProviderRuntime C# 编译通过。Linux 执行到 DPAPI 保存合成凭据时因 crypt32.dll 缺失停止，需 Windows 运行 |

N-D1 同步更新两个静态契约测试，移除仅要求废弃实现存在的断言，保留 Sidecar、读 API、认证转发、WinUI 启动及关闭断言。测试新增明确约束 Bridge 使用统一 API 转发，避免恢复第二套原生导入。

## 保留与暂不能删除

- A 类核心业务包括 WsAccountStore、WsRuntimeService/Coordinator、WsProfileInitializationService、WsDedicatedLoginHandoff、WsDedicatedRelinkGuard、WsGroupFilterPolling、WsCollectorIngress、WsCollectionCapability、AiBridgeService。承载双模块身份、授权采集、可靠群 ID 证据与客户分析入口。
- B 类基础设施包括 WebViewProfileService、WsWebViewSessionPool、WsNavigationLifecycle、LocalServiceManager、ApiClient、BridgeContracts、DesktopBridgeService、LegacyApiAdapter、LegacyBridgeScript、LocalQueue、WorkerRuntimeController、WorkerSupervisor、WorkerFeatureFlags、WorkerIpcProtocol、NativeBackupEnvelope、BackupRetention、S5QaRuntime 及更新验签/隔离/导航/下载组件。需要鉴权、持久化、账号/模块隔离、备份恢复和已验证 QA 安装能力。
- C 类辅助包括 DesktopToolsService（本机备份和客户提醒）、WindowLayoutService、WorkspaceWindowPresentationService、WsCollectorDiagnosticLog、Stage51Isolation/InputDiagnostics、Stage53DragDiagnostics。诊断仅隔离编译配置执行，仍被原生验收调用。
- F 类暂保留包括 ApiClient 其余部分无当前 UI 调用的公开 AI/跟进读接口、ForceDetachWsOverlay/Abort 应急释放链、内嵌旧 read-history 调度代码。前者仍受隔离 Worker 与契约调用保护，应在完整调用兼容评估后分批处理。应急释放由安全回归保护，尚需明确生命周期契约。read-history 具有大量独立回归和未来核心业务用途，当前 automaticHistoryEnabled=false，不能按停用判断为无关并删除。
- E 类已确认空壳只有 N-E1，未依据命名推断其他桌面功能无关。

## 核心业务状态和缺口

1. 专用 WS 登录、独立采集 session、群过滤发现、可见群稳定 JID 核验、成员/进退事件投影、排除联系人、按账号授权入队链存在。群成员采集范围明确为 rendered-members/rendered-events-only；平台完整数据可得性和真实长期运行仍待授权 Windows 验收。
2. 群身份自动核验当前 native 操作仍被限定于 S5 QA。客户端群组资料必须通过可见目标与可信身份验证，不能以昵称代替 ID。生产 FROZEN 保留。
3. 普通 WS 当前只同步已渲染私聊列表，`WsCollectionCapability.AutomaticHistory=false`、`automaticHistoryEnabled=false`，`collect-all-read` 直接返回 `WS_UNOPENED_HISTORY_UNSUPPORTED`。当前可主动采集打开的一对一消息，后台完整私聊历史采集是既有缺口。
4. 普通 WS 的 identify-visible-direct 仅在客户档案 S5 验收工作区开放。真实跨账号客户匹配和后续补偿需与 Sidecar 核对，不能把原生目录同步等同消息采集闭环完成。
5. App 中 WorkerSupervisor 显式 Enabled:false，生产 AI 消费者/自动写入仍冻结。必要 Worker、Pipe、租约与 fencing 继续保留。
6. Microsoft.WindowsAppSDK 2.6.4 和 Microsoft.Web.WebView2 1.0.3719.77 均由项目/控件实际使用。QA/Stage51 编译常量互斥，QA manifest 和更新组件涉及当前测试包，应保留。

## 执行验证

通过的定向检查为 ApiClientLocalContractTests、DesktopSmokeTests、LocalBridgeContractTests、Stage4 api-client contract、customer-import-routing、smart-import-classification、phone-registry-import、business-rule-core、WsBackgroundLifecycleContractTests、WsProcessSessionPoolContractTests、StorageModeContractTests、ServerConnectionFlowTests、WsGroupMonitorNativeContractTests、WsCollectorP0ContractTests、ws-native-account-registration、save-error-regression。

`dotnet build scripts/stage51/NativeReadinessProbe/NativeReadinessProbe.csproj -c Release` 成功，0 warning、0 error，编译链接实际 ApiClient 源码。

`dotnet build desktop/tests/AiBridgeProviderRuntime/AiBridgeProviderRuntime.csproj -c Release --no-restore` 成功，0 warning、0 error。相应 runtime 执行受到 Linux 缺少 Windows crypt32.dll 阻塞。完整 WinUI XAML 构建与 Windows 凭据运行验证由主代理安排。

清理提交为 `13c028e`。
