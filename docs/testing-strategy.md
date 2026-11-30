# 测试策略与故障注入

测试使用新建临时目录、合成身份和独立 SQLite 数据库。进程退出类用例只操作测试启动并持有句柄的子进程。共享客户库、默认应用数据目录及真实 WhatsApp 登录资料均不参与自动化测试。测试失败应返回非零退出码，记录文件、版本、测试入口和失败阶段。

## 测试层级

| 层级 | 运行入口 | 验证对象 |
| --- | --- | --- |
| 单元和模块 | `node tests/ws-workbench-core.test.cjs` | 会话身份、未读判断和消息处理规则 |
| HTTP 与数据库集成 | `node tests/ws-dedicated-monitor-workflow.test.cjs` | 真实 Node sidecar、临时 SQLite、账号用途、成员计数、白名单和 CRM 关联 |
| 事务和 fencing | `node scripts/stage1/sqlite-fencing-coordinator-failure.test.cjs`、`node scripts/stage1/sqlite-fencing-sidecar-integration.test.cjs` | 单事务写入、业务数据与检查点一致、SQLite 写失败、租约隔离 |
| 迁移及恢复 | `node scripts/stage1/migration-runner-fresh-atomic.test.cjs`、`node --test tests/device-migration-restore.test.cjs` | 新库原子初始化、真实 SQLite 回滚、设备迁移恢复 |
| 工作台交互与保存恢复 | `node scripts/run-tests.cjs workspace-ux` | 侧栏检索与折叠、20 个业务入口、客户筛选、VIP 故障重读、WS 账号隔离、并发写入与恢复。默认使用隔离 WebView2。设置 `ZHIKE_TEST_DOTNET` 可指定本机 .NET SDK 可执行文件，设置 `ZHIKE_VISUAL_BACKEND=edge` 可单独验证 Edge。 |
| 合成页面 | `node desktop/tests/WsGroupExclusionRuntimeTests.cjs`、`node tests/ws-independent-collector-runtime.test.cjs` | 运行实际采集脚本和页面模块，以 VM 中的合成 DOM、桥接响应和测试账号验证行为 |
| 浏览器端到端 | `node --test tests/cloud-browser-workflows.test.cjs` | Chromium 加载生产页面，表单及文件操作通过真实 HTTP 写入临时 SQLite；桌面桥接使用合成响应 |
| C# 链接测试 | `dotnet run --project desktop/tests/WsQueuePayloadRuntime/WsQueuePayloadRuntime.csproj -c Release`、`node tests/rd02-authenticated-profile-boundary.test.cjs` | 直接编译使用生产 C# 的队列、协议和会话池，按边界使用替身 |
| 真实本机进程 | `NativeReadinessProbe`，见下节 | 启动打包的 Node、校验原生 C# 宿主的进程管理并做本机 HTTP 回验 |
| Windows 原生 UI 和安装 | `node scripts/run-tests.cjs stage51`、Windows CI | WinUI／WebView2 隔离宿主、安装器以及临时数据保留。桌面交互须使用有桌面会话的 Windows 机器 |
| 性能和长时稳定性 | `node tests/performance-scale.test.cjs`、`node scripts/stage5/performance.test.cjs`、`node scripts/stage52/worker-repeat.cjs` | 合成数据性能与隔离 Worker 重放。同一版本、设备、数据规模和采样条件才可比较 |
| 真实平台验收 | [群进出监测验收路径](release/ws-monitor-workflow.md) | 单独授权的 Windows 测试身份、真实 WebView2 页面、独立扫码、账号并行和退登。记录实际完成的用例和限制 |

仓库目前复用 Node 内置 `node:test` 与 `node:assert/strict`，C# 测试通过项目链接生产代码并直接运行。浏览器合成验收复用 Playwright。Windows 隔离宿主承担既有原生检查，可选 FlaUI 5.0.0 探针用于核验安装后的窗口。当前故障注入无需引入 xUnit、fast-check、FsCheck、Coverlet、c8、ReportGenerator 或 Stryker。覆盖率和变异测试可以辅助定位断言缺口，真实平台验收以操作和观测结果为准。 [FlaUI 运行方式](release-process.md#隔离的-windows-专用-runner)

普通 WS 可见私聊持续增量使用 `desktop/tests/WsVisibleIncrementalCaptureRuntime/WsVisibleIncrementalCaptureRuntime.csproj` 验证回执状态，使用 `desktop/tests/WsVisibleIncrementalCaptureBrowserTests.cjs` 在合成 Chromium 页面执行生产采集脚本。前端生产事件与账号切换由 `tests/cloud-browser-workflows.test.cjs` 验证，持久队列和客户关联由 `tests/ws-capture-ingress-v2.test.cjs` 验证。实际覆盖范围见[该轮记录](audit/ordinary-private-incremental.md)。这些检查不代表真实 WhatsApp 已支持同样的 DOM 证据或完整历史采集。

V3 后续批次增加同授权可见窗口累积、专用监测容量、人工业务确认、生命周期、主档变更审计、安全合并和原文保留回归，见[该批记录](audit/v3-core-completion.md)。对应 API 和原生测试进入默认 `ws` 组；`customer-lifecycle-browser`、`customer-merge-browser`、`chat-retention-browser` 三个实际页面测试进入 Linux `check-ci.sh`。合并及清理测试仅操作临时合成数据库，覆盖版本冲突、故障回滚、迟到响应与重复操作，不授权真实客户删除或合并。

## Chromium 界面回归

从仓库根目录运行，使用 Node 24、Playwright 1.62.1 与 Chromium。优先使用云环境已有的 Playwright。没有该版本时，可在忽略目录 `.tools/browser` 安装锁定版本，应用依赖清单无需变动。

```bash
npm install --prefix .tools/browser --no-save --package-lock=false --ignore-scripts playwright@1.62.1
ZHIKE_TEST_CHROMIUM=/usr/bin/chromium node --test tests/cloud-browser-workflows.test.cjs
```

Linux 默认使用 `/usr/bin/chromium`。其他安装位置通过 `ZHIKE_TEST_CHROMIUM` 指定。测试创建独立浏览器上下文和临时数据库，只允许访问本次启动的本机服务。通过标准输出记录实际浏览器版本和通过的操作。

| 操作 | 前置数据 | 页面及持久化断言 |
| --- | --- | --- |
| 客户中心新增客户 | 空数据库 | 保存后表格显示客户，国际区号形式的重复号码被拦截，刷新后只保留一条 |
| 新建监测账号和维护白名单 | 默认普通账号、带引号逗号及重复号码的合成 CSV | 切换到监测页并隐藏前台聊天入口；预览无写入；确认后保存正确单元格；刷新和移除后数据库与页面一致 |
| 发现并绑定群组，转换用途 | 合成独立桥接提供一个群组标识 | 登录容器可打开和收起；发现后仍无绑定；选定目标后才写库；改为普通账号保留账号并暂停原配置和群组 |

该回归使用真实浏览器、生产页面、Node 服务和 SQLite。扫码、群组发现数据及 WebView2 桥接为合成输入。安装器、WinUI 窗口、真实扫码、外部 AI 和真实客户资料按各自验收流程验证。

## 从安装资源运行 Sidecar 探针

Windows CI 用打包目录运行探针。它创建独立数据目录，启动真实 Node 进程，核对 SQLite 健康、正常关停、启动取消以及强制终止后的恢复。命令中的目录必须是本轮构建的资源目录，包含官方 Windows x64 `node.exe`。

```powershell
dotnet run --project scripts/stage51/NativeReadinessProbe/NativeReadinessProbe.csproj -c Release -- work/winui-bundle/zhike-winui-6.1.0-win-x64/resources/app
```

探针断言不依赖 WinUI 消息泵。安装／重装／卸载冒烟检查验证安装文件与外置合成数据保留。窗口加载、WebView2 进程重建和实际扫码在独立的原生界面验收中记录。

## 故障验收清单

| 场景 | 已有可执行证据或当前缺口 |
| --- | --- |
| Sidecar 崩溃 | [NativeReadinessProbe](../scripts/stage51/NativeReadinessProbe/Program.cs) 强制终止自己持有的进程并重启，同一临时 SQLite 仍可读到已提交账号 |
| Worker 崩溃 | [WorkerSupervisorRuntime](../scripts/stage1/WorkerSupervisorRuntime/Program.cs) 由隔离子进程退出，验证 IPC 通道重新建立 |
| WebView2 进程异常 | [C# 界面运行时](../desktop/tests/WsPresentationRuntimeTests.cjs) 向生产处理函数注入进程异常事件，验证关闭主页面控件、清除旧导航且保留 WS 会话。[导航生命周期](../scripts/stage52/navigation-lifecycle.test.cjs) 覆盖失败和旧回调。真实 WebView2 进程异常及恢复仍需在隔离 Windows UI 验收 |
| 网络中断 | [Sidecar 探针](../scripts/stage51/NativeReadinessProbe/Program.cs) 控制本机健康请求挂起并取消，[导航生命周期](../scripts/stage52/navigation-lifecycle.test.cjs) 注入导航失败。真实 WhatsApp 断网和恢复需单独验收 |
| 账号退出 | [账号恢复](../tests/ws-account-runtime-recovery.test.cjs) 验证重启后运行状态回到未连接，[链接 C# 边界](../tests/rd02-authenticated-profile-boundary.test.cjs) 检查显式关闭和重开。手机端退出须经授权实测 |
| 账号切换 | [监测切换竞态](../tests/ws-group-monitor-account-race.test.cjs) 覆盖过期回包和三账号切换 |
| 授权撤销 | [链接 C# 边界](../tests/rd02-authenticated-profile-boundary.test.cjs) 和 [Worker 原生探针](../scripts/stage1/WorkerSupervisorRuntime/Program.cs) 覆盖代次及过期来源或旧会话 |
| 任务重复执行 | [任务生命周期](../tests/ws-task-lifecycle.test.cjs) 和 [监测集成](../tests/ws-dedicated-monitor-workflow.test.cjs) 核对重复数据、检查点及进出计数 |
| 任务超时 | [Worker 原生探针](../scripts/stage1/WorkerSupervisorRuntime/Program.cs) 通过延迟响应验证超时和取消 |
| 消息乱序 | [采集包测试](../desktop/tests/WsHistoryPacketRuntimeTests.cjs) 核对异步包边界与顺序；[本机采集集成](../tests/ws-local-ingest-runtime.test.cjs) 核对重放及权威时间和方向证据 |
| 消息迟到 | [会话增量](../tests/ws-conversation-delta-runtime.test.cjs) 验证晚到更新在后续扫描中恢复，[本机采集集成](../tests/ws-local-ingest-runtime.test.cjs) 保留已有权威证据 |
| SQLite busy | [fencing 故障测试](../scripts/stage1/sqlite-fencing-coordinator-failure.test.cjs) 在独立连接持有写锁时验证提交失败 |
| SQLite 写入失败 | 同一 fencing 测试注入业务回调失败并回验真实 SQLite 事务、事实与检查点回滚。[设备恢复](../tests/device-migration-restore.test.cjs) 覆盖真实唯一索引冲突 |
| 磁盘空间不足 | fencing 测试用 SQLite 单文件页数上限触发真实 `SQLITE_FULL`，回验原子性并解除限制后重试。操作系统磁盘耗尽需在隔离虚拟磁盘单独验证 |
| 程序强制关闭 | [迁移原子性](../scripts/stage1/migration-runner-fresh-atomic.test.cjs) 和 Sidecar 探针验证受控子进程强退恢复。完整 WinUI 进程关闭、重开以及页面待提交数据需在 Windows 继续验证 |
| 队列文件损坏 | [C# LocalQueue 运行时](../desktop/tests/WsQueuePayloadRuntime/Program.cs) 验证隔离队列原始损坏字节留档，后续记录仍可入队 |
| 软件升级中断 | 迁移原子性和设备恢复用例覆盖 SQLite 中断与数据目录切换恢复。安装器写文件途中断电／强退需在可回滚的 Windows 测试机验证 |
| 备份恢复失败 | [设备恢复](../tests/device-migration-restore.test.cjs) 和 [备份还原演练](../tests/backup-restore-drill.cjs) 覆盖校验失败、冲突和回滚 |

托管 Windows 的安装冒烟结果仅记录实际运行和回验的步骤。定期长时间、大数据和真实 WhatsApp 用例应记录构建提交、系统版本、测试身份范围、起止时间、子进程状态及恢复依据。未经授权的账号和生产数据不得进入故障注入。
