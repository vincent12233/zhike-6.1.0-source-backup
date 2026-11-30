# 知客 6.1 A+B 基础设施进度

> 历史计划与进度记录。当前任务由[核心开发任务](core-tasks.md)接续，产品范围以 V3.0 总纲为准。本文中的旧阶段执行顺序已归档。

## 当前接续位置

2026-11-25 在 `codex/zhike61-v3-s5` 继续。已交付的私有隔离验收包是频道第 3 版 `49d2d18912cce705ea905b84e53915c786df6468`。这一轮从该版修复普通 WS 授权、专用 WS 目录与成员、CRM、Sidecar 和 SQLite 边界。Schema 030 已整合。新包以私有频道的实际清单为准，源码和历史流水线的结果各自保留。真实 WhatsApp 和目标机应用内更新待验。正式发布和 P29 保持 FROZEN。[当前版本](../current-release-index.md) · [当前功能与 V3 S1–S7 矩阵](../release/acceptance-matrix.md)

| 批次 | 来源和已执行证据 | 接续点 |
| --- | --- | --- |
| 普通和专用 WS 运行 | 独立 Profile、双控制器、切号、迟到回调、关闭/重开和连接失败隔离等 21 项链接生产 C# 的合成回归通过。普通账号分析须匹配当前可信私聊，授权变更使旧任务租约失效。 | B5.3 在授权账号实测独立和同时登录、前台切换、多账号后台采集、一侧关闭、掉线和应用重启。同账号复用待可信身份核验来源。 |
| 专用目录与 WhatsApp 平台证据 | 已核验可见页面身份路径、人工批量打开后的目标群页头以及持久目录和增量回执。早期用户布局的群身份计数仍为零，当前修改在 Chromium、C# 投影及临时 SQLite 中验证。 | B5.4 用用户遇到的 Web/Business 布局和测试群复验，记录新旧证据、已核实与待核实数量及重启后的目录。继续核对明确授权、未读角标、成员同一身份、排除通讯录、真实进退与部分覆盖。 |
| 私聊、CRM、AI 和治理 | 已执行普通/专用业务、CRM 关联、跟进、客户治理、清理、快照和采集提交等定向回归 26 项，使用实际 Sidecar 与临时 SQLite。并发版本冲突保护、明确审核、撤销 fencing、删除关联及恢复路径已覆盖。模型校验只用隔离样本。 | B5.5 验证获准联系人真实采集、独立范围和客户匹配。回读未授权候选及人工值保护、跟进提醒和进退关系。生产无人值守 CRM、自动 AI、自动消息和外发保持 FROZEN。[AI 样本与边界](ai-evaluation.md) |
| 本机服务、SQLite、队列与恢复 | 当前 Sidecar 通过真实 Node 与 C# 探针核对随机挑战、子进程、启动、并发、取消、清理和故障重试。迁移、设备包和采集回归 46 项通过。029→030 和 025→030 升级与备份恢复通过。029 拒绝 030，从迁移前备份副本可启动。 | B5.6 复验 Sidecar/Worker/WebView2、重启、断网以及故障后账号/模块隔离。Windows Named Pipe ACL 未在 Linux 执行。保留旧的备份和安装包验证状态。[Schema 030 与谱系](v3-s5-migration-lineages.md) |
| 云工具及构建 | 继续复用 `scripts/cloud/setup.sh`、`doctor.sh` 及本机锁定工具。已实查 18 个远端 heads，14 份版本化迁移清单的 SQL checksum 均对应。频道分支承载更新指针。Windows 工作流已接入独立全量回归。 | 在同一候选源码提交调度 Linux、Windows 全量验证和 Windows 安装。记录结论、测试范围及原始运行 ID。发布、安装包和历史分支保持各自的版本绑定。[开发环境](../cloud-development-environment.md) |
| Windows 安装、升级、卸载与更新 | 第 3 版的 Windows 安装运行 `45500729969` 和 Linux 运行 `45500730219` 已通过。该私有测试包未签名。受控 GitHub WebView2 回归走源码中的登录、重定向和下载校验链路。 | 实机验证普通权限的安装、启动、升级、保留数据及卸载，更新窗通过 GitHub 官方登录/2FA 下载，应用退出后覆盖安装。安装来源、SHA-256、字节数、签名和证据对应同一候选。实际账户授权与正式发布单独确认。[Windows 验收步骤](v3-s5-windows-acceptance.md) |
| 性能、可用性与安全治理 | 已有双账号 Chromium 项目资源、增量与 SQLite 性能基线。历史 Linux 稳定性为 15 分钟，涵盖 4 个合成账号、10,000 位客户及 Sidecar 强制退出恢复。静态安全、锁定依赖、SBOM 与测试工具按实际 CI 留证。 | 目标 Windows 在正常交互和双模块后台同时运行时采样启动、切换、错误恢复、CPU、内存、帧响应和退出，完成各 DPI/主题以及长时间观察。P29 视觉升级和群消息发送暂保持原有冻结状态。[性能基线](performance-baseline.md) · [群组专项](group-discovery-baseline.md) |

## 风险和恢复工作

- **P0 数据和账号边界。** 已验证的专项覆盖跨账号、跨模块、旧授权、失败重试后的重复提交、CRM 覆盖/孤儿以及错进程发布。接续验收发现串号、丢失或非法写入时，保留当前库和源码证据，暂停该候选的分发或生产启用。安装回退使用升级前备份副本和与之匹配的旧程序。跨谱系仍 **Blocked**。历史 SQL 保持不可改写，S5 下一迁移号为 031。[谱系与回退演练](v3-s5-migration-lineages.md)
- **P1 核心功能。** 首先用获准的 Windows 测试账号复现群列表归属和稳定 JID。再验收同账号可信复用、不同账号独立登录、普通采集重连及实际 GitHub 更新。真实证据不足时记录所在阶段、版本、现象及计数，沿当前修复路径复验。群阅读统计和匿名 @ 要有平台官方能力证据。[功能验收矩阵](../release/acceptance-matrix.md)
- **接续顺序。** 开工时检查工作树、提交、现用频道清单与 Actions。先重跑受影响专项，再对同一冻结源码运行 Linux 门禁、Windows 全量及安装门禁。归档版本、测试分层、故障阶段、签名与哈希，完成目标 Windows 的 B5.3–B5.6。量产前保留现有人工确认要求。[测试策略](../testing-strategy.md) · [发布流程](../release-process.md)

## 历史 A+B 基础设施批次

该轮开发使用 `codex/zhike61-infrastructure`，基线为安装测试源提交 `e2d75297106142c1e0269f480a6ca9a74efa83e8`。原工作区的 `work` 位于 `3e8b74ff4052e6abf01278734f2b31195661968f`，审计时共有 93 个修改文件和 4 个未追踪文件。当时远端 `main` 为 `2bf417e8ae4ebd6ed601c29e6e5fbd93b8e32fcf`。该轮读取并登记 12 个远端分支。[迁移登记](../database-migrations.md)

### 历史验证记录

| 项目 | 状态 | 证据或边界 |
| --- | --- | --- |
| 云工具 | Installed | `scripts/cloud/setup.sh` 和 `doctor.sh` 实际运行。复用 Git 2.56.1、gh 2.46.0、Node 24.22.3、npm 11.19.1、.NET 10.0.100、Chromium 156、Playwright 1.62.1、Python 3.12、curl、jq、rg。项目内安装 SQLite 3.46.1、ShellCheck 0.10.0、actionlint 1.7.7、Gitleaks 8.24.3。 |
| Git 远端读取 | Connected | `git ls-remote` 得到各分支和精确提交。 |
| 云 MCP 与配置 | Blocked | 云实例可用。GitHub Actions API 返回 `Forbidden`。请求的 MCP 当前无对应端点，详情见 [云环境](../cloud-development-environment.md)。新实例自动安装需后续分支上传和配置审批。 |
| AGENTS.md | Passed | 既有规范文件缺失，已建立长期规则，阶段记录独立。 [开发规范](../../AGENTS.md) |
| 迁移 | Passed | 各分支按其源码独立从 Schema 025 升级。验证全新初始化、重复启动、已有数据、备份恢复及拒绝降级。五个门禁负向和正向用例实际运行。 |
| 迁移合流 | Blocked | Schema 026、028、035 使用了互不兼容的编号和 checksum。需要独立的向前协调设计与审批。 |
| 浏览器 | Passed | Chromium 与 Playwright 实际运行真实页面、Node Sidecar 和临时 SQLite。桌面采集桥接使用合成数据。 [测试策略](../testing-strategy.md) |
| Linux 业务回归 | Passed | WS 181/181，群组阶段 61/61，AI Mock 阶段 62/62，Stage 5.5B 3/3。 |
| Windows 专属附加检查 | Blocked | Stage 5 在 Linux 的 8/10 项通过，2 项需要 Windows Worker 的 `.exe`。Stage 5.5C-1A 的 5/6 项通过，DPAPI 需要 Windows `crypt32.dll`。Stage 5.5A 原生视觉套件主动拒绝在 Linux 上启动。 |
| 故障注入 | Passed | 实际 SQLite FULL 回滚、持久队列损坏、真实 Node Sidecar 崩溃及重启。用提取的生产 C# 逻辑验证模拟 WebView2 进程异常后的会话保留。 |
| 安全 | Passed | Gitleaks 本机历史扫描 0 命中。ShellCheck、actionlint 和隔离安全回归已执行。按固定 Windows x64 图运行 NuGet 严格还原及公告检查。Linux 上 `dotnet list package --no-restore --vulnerable` 的 JSON 子命令另报 SDK 枚举错误，独立执行了还原审计。 |
| SBOM | Passed | 实际 win-x64 依赖图生成 22 个组件，通过 CycloneDX 1.6 JSON Schema 校验。覆盖标为部分。 |
| AI 评估 | Passed | 隔离 Mock fixture，通过字段证据、提示注入、超时、重试、幂等、预算和人工审核检查。 [AI 评估](ai-evaluation.md) |
| 性能 | Passed | 120 秒基线和 900.07 秒稳定性观察完成。15 分钟测试中 4 个合成账号、10,000 条客户记录保留，Sidecar 峰值 RSS 94,500 KiB，强制退出后 315.16 ms 恢复。 [基线](performance-baseline.md) |
| 既有 Windows 安装、启动、卸载 | Passed | 仅对应基线提交。新装及复装后实际 WinUI shell 处于 `ready`，约 15.7 秒，随后正常关闭。 [基线 Windows 构建记录](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45330635482) |
| 本分支托管 Windows CI 和新安装包 | NotTested | 工作流处于本地，Windows 任务与包需同一提交的授权运行。 |
| Linux 上编译 WinUI | Blocked | 已实际还原 Windows x64 图并尝试编译。WinUI Windows XAML 编译器在 Linux 上返回 `Exec format error`。 |
| FlaUI 原生交互 | NotTested | 本机仅能验证探针构建和测试逻辑，需带交互桌面的隔离 Windows 环境。 |
| 真实 WhatsApp、真实 AI、生产 CRM、正式发布 | Blocked | 每项需要独立授权及实际验收。 |

### 该批次后续验证记录

先对安全审批允许的候选完成新提交的 Windows 安装和真实首页启动，再做合成 WebView2 原生交互、跨候选数据升级和中断回滚。Windows Worker、小时级原生稳定性与真实多账号应保留逐项证据。完整的上游分支合流须先解决迁移冲突。 [发布流程](../release-process.md)

当前分支可以继续运行合成的普通 WS、专用群监测和人工审核回归。此轮开发的命令、提交历史和逐批改动可由仓库内 `git log --stat e2d7529..HEAD` 查询。正式发版由维护者单独确认。
