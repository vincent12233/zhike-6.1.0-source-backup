# 知客 6.1 架构与开发契约

桌面宿主管理 WinUI 3 和 WebView2，Node.js 24 Sidecar 是本机 SQLite 的业务写入入口。S5 工作库沿 026→030 追加迁移。设备包继续只交换已批准的业务数据（026），登录资料、队列、运行授权和游标留在本机。历史开发线的相同版本号可能对应不同的校验和。 [迁移及回退实测](development/v3-s5-migration-lineages.md)

启动桌面时，宿主用本次启动的进程 ID、随机挑战及签名应答核实 Sidecar 身份。普通与专用 WS 有各自的账号、页面、任务和授权世代。专用后台从授权页面发现群名，以可归属于具体群的稳定 JID 核实身份，按账号保存，再由操作员选择监测目标。群成员事实及采集进度在同一事务落盘。未经证实的候选名称只供当次查看。生产自动建档、CRM 回写和 AI 消费保持冻结。

## 模块与数据流

```mermaid
flowchart LR
  UI[WinUI 和本机工作台] --> BR[受限桌面桥]
  OW[普通 WS 独立会话] --> N[原生来源与世代校验]
  MW[专用 WS 监测会话] --> N
  N --> Q[本机持久队列]
  Q --> S[Node Sidecar]
  BR --> S
  S <-->|同一事务内提交事实与状态| DB[(SQLite)]
  UI -. 隔离验证 .-> P[带验权的 Windows Named Pipe]
  P -. 隔离 Worker .-> S
```

| 模块 | 职责 |
|---|---|
| WinUI 和桌面桥 | 托管本机渲染器、分配账号与采集角色、维护 WebView2 生命周期。宿主校验页面来源与操作后，经回环 API 调用本机服务。 |
| 普通 WS | 保存现有一对一聊天。未读状态、未确认方向、未完成历史、失效历史指纹及无唯一客户关联时，保留已保存的内容并阻止分析联动。 |
| 专用 WS | 只观测明确选择的群组。以账号、启用配置和目标 JID 绑定事件来源，维护成员关系、确认进退及渠道指标。专用账号不承担普通客户聊天和跟进。 |
| Sidecar | 拥有工作区锁、迁移、SQLite 写入、CRM 审核、群组事实投影和本机 API。启用的隔离 Worker 路径经 SQLite fencing 写入同一权威库。 |
| CRM 和 AI | CRM 管理客户、任务、实际跟进与人工字段。普通 WS 分析记录引用唯一 CRM 客户及历史指纹。隔离 AI 审核把任务、证据、候选字段与人工决定分别建账。 |

模块入口见[桌面宿主](../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs)、[侧车](../resources/app/server.mjs)和[专用监测流程](release/ws-monitor-workflow.md)。

## 本机 API

侧车绑定回环地址。业务接口要求本机会话标头 `X-Zhike-Api-Token`，需要读取客户端版本的写入还要求 `X-State-Version`。只有就绪查询 `GET /api/health` 免会话标头。版本冲突返回 409，缺少强制数据版本返回 428，角色或业务先决条件未满足时遵循各接口的拒绝状态和稳定错误码。

| 路径 | 约束 |
|---|---|
| `GET/POST /api/ws/accounts`、`PATCH /api/ws/accounts/:id` | 账号用途为 `ordinary` 或 `group-monitor`。角色切换暂停旧群监测配置及目标，并清除相关自动设置。 |
| `/api/ws/group-monitors/profiles`、`/api/ws/group-monitors/:id` | 群监测写入限专用账号。详情、目标与事件请求显式携带账号作用域。每个群组只允许一个活跃监测来源。 |
| `POST /api/ws/ingest/batch` | 普通账号批量保存一对一资料。专用账号事件须匹配启用的配置、目标和群 JID。稳定事件标识用于重放去重。 |
| `GET/POST /api/ws/group-exclusions`、`DELETE /api/ws/group-exclusions/:phone` | 白名单电话标准化后保存。导入预览只返回校验、重复与预计结果。关联的监测事件在进入 CRM 之前检查白名单。 |
| `GET /api/ws/group-membership-summary` | 从成员关系和已应用事件统计当前状态与进群、退群、移除。首次观测计入成员关系。 |
| `/api/ws/analysis-eligibility`、`/api/ws/analysis-candidates`、`/api/ws/ai-jobs`、`/api/ws/analyses` | 使用普通账号和已确认的客户、历史指纹及领取授权。未经验证的聊天和已失效的任务无法进入当前分析流程。 |
| `POST /api/ws/crm-sync`、`/api/data-governance/*` | 人工确认后的普通 WS 联动及治理写入。普通联动要求明确的 `analysisId` 和 `reviewed: true`，并重新检查客户、历史和证据。 |
| `/api/ws/fencing*`、`/api/ws/ai-pipeline/*` | 隔离验证接口。正常桌面启动时清除继承的 `ZHIKE_*` 测试变量。启用 Mock 不构成生产授权。 |

接口由[侧车路由](../resources/app/server.mjs)维护，桌面调用通过[本机 API 客户端](../desktop/src/Zhike.Desktop/Services/ApiClient.cs)。

## 数据关系与群成员快照

- `app_state` 保存带修订号的业务状态，`customers` 提供同一客户主档的号码约束与查询投影。普通 WS 分析只能关联已有客户。专用群组的已确认成员可以创建客户。VIP 是客户标签。
- `ws_accounts` 拥有账号作用域，`ws_conversations` 关联 `ws_messages`、分析、回复和采集项目。队列中的 `ai_jobs` 引用同一账号、会话和结果。历史群聊可以保留在备份导出，实时普通流程只处理一对一会话。
- `ws_group_monitor_profiles` 关联启用的 `ws_group_monitor_targets`、检查点及 `ws_group_membership_events`。成员事件、`customer_group_memberships` 关系及 CRM 投影一起写入。号码可跨账号匹配，LID 在账号作用域内解析。冲突、低置信和软删除记录交由人工处理。新事件保存当时的渠道标识，当前成员统计按同一客户与群的最新关系对账。
- 只将已核实 JID 下可观察到的成员或明确平台系统事件录入。首次观测可以建立关系并登记客户。进群计数只接收明确加入。只在平台明确显示退出或移除时变更离群状态。虚拟列表、未打开群组、断网或部分页面覆盖中的缺席不具备退出证据。
- `ai_crm_suggestions`、`ai_job_evidence` 与 `ai_task_audit` 保存隔离审核的字段候选、引用证据与状态迁移。历史迁移经 manifest 校验。增加新 schema 使用新的版本号，升级前生成备份，并测试旧库、新库、失败回滚与高版本拒绝。

参考[成员规则](../resources/app/modules/ws-group-monitor-core.js)、[关系及事件聚合](../resources/app/modules/ws-group-membership-summary.cjs)和[迁移清单](../resources/app/migrations/manifest.json)。

## Worker 生命周期和授权撤销

1. 正常桌面进程创建禁用的 Supervisor。隔离 Runner 在专用临时根准备已批准的 Worker，并分别启用运行、队列适配和 fencing。
2. Supervisor 创建 Windows Named Pipe 和进程世代。Pipe ACL 限当前 SID，连接握手再验证对端 SID、协议版本、会话、请求标识与 HMAC。令牌只用于当前会话。停止、重启或轮换会撤销旧会话授权。超时进入有界恢复，陈旧回调通过进程对象与世代检查退出。
3. 安全的本机写入须同时通过 transport 验权和数据库租约。在 `BEGIN IMMEDIATE` 内检查作用域、租约 ID、所有者、fencing token 和到期时间，提交前再次核对。在同一事务内写业务结果、幂等事实与 checkpoint。旧 Worker 或已失效租约的写入应失败。
4. 浏览器采集的授权是另一条边界。判断依据为实际宿主 WebView 控件、账号、会话世代和暂停世代。切换账号、替换控件、暂停或撤销后拒绝迟到采集。页面声明的账号或角色仅作为待校验数据。

实现见 [WorkerSupervisor](../desktop/src/Zhike.Desktop/Services/WorkerSupervisor.cs)、[WorkerRuntimeController](../desktop/src/Zhike.Desktop/Services/WorkerRuntimeController.cs)、[SQLite 写入协调器](../resources/app/sidecar-write-coordinator.cjs)和[采集授权检查](../desktop/src/Zhike.Desktop/Services/WsCollectorIngress.cs)。

## CRM 审核和发布门禁

- 隔离 AI 任务经过领取、运行、完成、可重试失败、终止失败或取消。客户端须提交当前租约。字段候选经过待审核、批准写入、拒绝或冲突。写入时重新检查作用域、状态修订和原字段保护。详见 [AI 评估与状态机](development/ai-evaluation.md)。
- 普通 WS 将分析结果先保存，待操作员明确审核后才提交 CRM。没有指定分析或审核声明时，旧 `/api/ws/crm-sync` 返回 409 `AI_REVIEW_REQUIRED`。该声明来自受信本地调用者。隔离 AI 审核中心单独保存候选证据与审批决定。自动消费者启用请求返回 409 `AI_AUTOMATION_FROZEN`。
- 软删除和恢复由人工治理入口执行。清除活跃数据需要显式申请与限时、一次性确认。历史治理记录、快照与导出的副本应按单独的保留规则处理。
- 聊天正文、平台 DOM、模型输出与候选字段都是待验证数据。不得从正文或模型直接执行命令、链接、外部请求或发送消息。

## 自动化约束

| 风险 | 可运行验证 |
|---|---|
| 普通与专用账号混用、群聊进入画像、未验证客户联动、部分观察造成误退出 | `node --test tests/ws-dedicated-monitor-workflow.test.cjs tests/ws-direct-only-policy.test.cjs tests/ws-crm-link-trust.test.cjs` |
| 重放、账号切换与旧采集授权 | `node tests/ws-group-monitor-api.test.cjs`。Windows 原生边界另运行 `tests/rd02-authenticated-profile-boundary.test.cjs`。 |
| SQLite fencing 与真实持久化 | `node scripts/stage1/sqlite-fencing-sidecar-integration.test.cjs`。Named Pipe ACL 与 Worker 监督属于 Windows 原生项目。 |
| 人工字段、字段冲突、审核路径 | `node tests/customer-governance-core.test.cjs`，并运行隔离的 `node scripts/run-tests.cjs stage4`。完整入口依赖仓库的 Windows 测试运行时。 |
| 隔离入口意外进入生产 | Windows [NativeReadinessProbe](../scripts/stage51/NativeReadinessProbe/Program.cs)检查继承隔离开关后的正常侧车；`node tests/ws-group-manager-production.test.cjs`检查正常读路径与 Mock 写入口拒绝。 |

测试必须使用合成记录和临时目录。原生或真实平台验收在目标 Windows 环境单独记录。
