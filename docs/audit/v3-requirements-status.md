# V3 全部 43 章需求完成度矩阵

基线：`9426b69077f622194dde2b44f75ba8f1a500ab90`。当前分支：`codex/v3-core-completion`。已完整阅读 `AGENTS.md`、`docs/product/core-business-v3.md`、`docs/product/convergence-v1.md`，并核查当前入口、调用、SQL、测试及前一批交付记录。审计不读取生产 SQLite、不登录真实 WhatsApp、不调用付费 AI、不执行真实客户合并或删除。

**不能把 V3 判为全部完成。** 当前已形成多个可靠的隔离业务链路，但存在明确代码缺口，也存在必须依赖真实平台能力和明确授权的验收边界。本轮本机统一回归已通过，实际范围见核心完善记录；下表的隔离证据不表示真实平台已验收。先前 `9426b69` Windows 构建/隔离运行/安装验证通过，也不能替代真实客户业务验收。

状态约定：**Q**＝已有隔离端到端/服务行为证据；**C**＝实现存在、业务覆盖仍需核实；**G**＝发现明确实现缺口；**B**＝受平台、实际账号授权或生产门禁限制；**P**＝产品原则，需要持续约束，不能一次性宣布完成。一个章节可同时具有多个状态。

## 证据索引

以下路径相对于仓库根目录，`modules/` 指 `resources/app/modules/`，矩阵引用证据编号时同时引用其代码和测试，避免用页面存在冒充链路完成。

| 编号 | 当前代码 / 实际责任 | 现有验证及其范围 |
| --- | --- | --- |
| E1 | `desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs`：独立群目录、稳定 JID 核验、授权世代、限频、成员采集；`resources/app/server.mjs` capture ingress；`modules/ws-group-index.cjs` | `desktop/tests/WsGroupDirectoryBrowserTests.cjs`、`tests/ws-capture-ingress-v2.test.cjs`：真实提取脚本的合成页面、真实临时 Sidecar/SQLite；不是 WhatsApp 真实布局验收 |
| E2 | `modules/ws-group-monitor-core.js`、server 成员事件写入、`customer_group_memberships`、`ws_group_membership_events` | capture-ingress-v2 的自动建档、已观察成员、明确退出/重新进群事件、重复事件、失败回滚、排除、旧身份、跨群主档场景；`tests/ws-dedicated-monitor-workflow.test.cjs`。没有完整成员集合对账缺席推断退出的端到端实现 |
| E3 | `LegacyUiHostPage.VisibleIncremental.cs`、`WsVisibleIncrementalCaptureState.cs`、`modules/ws-workbench.js`：QA 当前可信已读私聊可见增量 | `WsVisibleIncrementalCaptureRuntime` 真实 partial、`WsVisibleCaptureQueueRuntimeTests.cjs` 真实队列方法、`WsVisibleIncrementalCaptureBrowserTests.cjs`、`tests/cloud-browser-workflows.test.cjs`；前批执行结果见 `docs/audit/ordinary-private-incremental.md` |
| E4 | server 的 `wsAnalysisCustomer`、`wsLinkPendingPrivateChat(s)`、`modules/ws-visible-analysis-source.cjs` | capture-ingress-v2：先私聊后建档/先建档后完成私聊、最新完整快照、撤权、冲突、排除、人工关联、事务回滚、索引查询；普通私聊不能新建 CRM |
| E5 | server 的 `writeState` / `crmPhoneConflicts` / `repairCustomerPhoneIndex`，`migrations/019-crm-base-schema.sql`、`021-crm-authority.sql` | `tests/customer-phone-index.test.cjs`、`tests/ws-crm-link-trust.test.cjs`、`tests/ws-data-archive-api.test.cjs`；`app_state` 与 `customers` 是同事务投影，不是两套客户数据库 |
| E6 | `modules/customer-governance-core.js`、`ai-crm-suggestion-core.js`、AI 队列服务、server CRM review、`modules/ai-review-center-ui.js` | `tests/customer-governance-core.test.cjs`、`tests/ws-crm-sync-core.test.cjs`、capture-ingress-v2 的真实原文证据、review、锁定、撤权；AI 为候选/审核，生产消费者关闭 |
| E7 | `app.js` 的业务数组、`buildBusinessSummaryIndex` / `computeCrmProfile` / `customerTimeline`，`modules/business-rule-core.js`、`business-enhancements.js` | `tests/business-rule-core.test.cjs`、`tests/business-p1-regression.test.cjs`、`tests/customer-import-routing.test.cjs`；新增 crm-authority-runtime 及 customer-import-routing 回归覆盖人工阶段、确认口径与新导入待复核；合并见 E18 |
| E8 | `modules/ws-group-membership-summary.cjs`、`/api/ws/group-membership-summary`、`app.js` CRM/业务统计 | `tests/customer-group-membership.test.cjs` 保护跨账号接管后全局最新状态；本轮扩展 `tests/group-summary-server-link.test.cjs` 真实 API 回归，已覆盖每账号同群关系都保留 |
| E9 | `modules/ws-customer-reading-query.cjs`、server `/api/ws/group-manager/customer-reading*` | `tests/ws-customer-reading-query.test.cjs`：强制精确账号/群/消息授权、可靠身份、独立 attestation，默认 Unknown；当前生产查询未提供可信平台 `verifyReadEvidence` |
| E10 | `ws_group_exclusions`、server `wsImportGroupExclusions` / `wsGroupExclusionForCustomer`、普通 AI eligibility、群组统计排除 | capture-ingress-v2 排除/别名/不建档/不关联；`tests/ws-dedicated-monitor-workflow.test.cjs`；可批量预览导入、删除，迁移031新增全局变更审计，实际API故障回滚、幂等与重启验证通过 |
| E11 | `modules/customer-governance-ui.js`，server `/api/data-governance/*`，`migrations/010-ai-customer-governance.sql` | `tests/customer-governance-api.test.cjs`、`tests/customer-purge-completeness.test.cjs`：版本检查、软删恢复、15 分钟一次性永久删除令牌、当前关联数据清理；测试明确保留旧治理审计/快照等历史材料，不能声称已清除所有副本 |
| E12 | `migration-runner.cjs`、历史 migrations 004–030 与新增031 与 manifest；`device-migration-*`、`BackupRetention.cs`、`NativeBackupEnvelope` | `tests/cloud-migration-gate.test.cjs`、`device-migration-restore.test.cjs`、`native-backup-restore.test.cjs`、`backup-restore-drill.cjs`；旧账本升级、失败回滚、备份/恢复/换机，非复制 WA 登录状态 |
| E13 | `WsRuntimeService` / pool / coordinator、`LocalQueue`、Worker/Named Pipe/SQLite fencing、AI job lease | `tests/ws-native-capture-queue-sidecar.test.cjs`、`ws-task-lifecycle.test.cjs`、原生生命周期/隔离测试、stage1 IPC/fencing；崩溃/网络恢复有隔离证据，真实长期资源消耗仍需验收 |
| E14 | `modules/ws-workbench.js` / 独立 group-workbench 路由、account purpose、宿主前台/collector ownership | `tests/ws-independent-collector-runtime.test.cjs`、`tests/ws-background-isolation.test.cjs`、`WsCollectorForegroundIsolationRuntimeTests.cjs`、浏览器切号/离页/迟到回执 |
| E15 | `app.js` 客户列表/筛选/导入；server 账号范围导出、`dataArchiveResolveCustomer`；`modules/customer-governance-*` | `tests/customer-import-routing.test.cjs`、`delivery-s3-customer-identity.test.cjs`、`ws-export-complete.test.cjs`、`ws-export-streaming-contract.test.cjs`、`data-archive-summary.test.cjs` |
| E16 | `docs/audit/business-convergence.md` 及 UI/service/native/build 四份收敛审计、`AGENTS.md`、唯一 `docs/development/core-tasks.md` | 删除调用链与历史兼容已记录；GPT 通用聊天、代码助手、布局自定义用户已决定暂保留，F 类不能未经新授权删除 |

| E17 | `modules/customer-lifecycle-query.cjs`、`customer-lifecycle-ui.js`、`customer-state-audit.cjs` | `customer-lifecycle-api`、`customer-state-audit-api` 与真实浏览器；无正文、明确时间语义、分页变化拒绝、full/delta字段变更事务审计 |
| E18 | `modules/customer-merge.cjs`、`business-enhancements.js`、迁移031 | `customer-merge-api` 10项、UI runtime 11项、真实浏览器，以及加密设备恢复链路；预览hash、无损引用、故障回滚、精确undo、旧AI失效 |
| E19 | `modules/ws-chat-retention.cjs`、`chat-retention-ui.js`、正文写入保护 | `ws-chat-retention` 8项与真实浏览器；预览/确认、依赖与版本、旧正文/译文/preview/域别名重放、新消息、结果保留 |
| E20 | native Configure/status、`ws-workbench.js`、专用监测API | 原生真实方法8场景、UI46场景、实际DOM及服务端500/501容量与回滚；冷启动状态和预计周期真实展示 |

## 43 章逐项矩阵

| V3 章节 / 需求 | 当前代码与验证证据 | 完成度、真实缺口或阻塞 |
| --- | --- | --- |
| 1 核心定位：专用发现、普通补全、统一 CRM、AI 辅助 | E1–E6、E14、E16 | **P/Q/B**：职责已落实到独立路由、账号角色及同一主档；生产自动业务仍冻结，不能宣布完整产品目标达成。 |
| 2 主线闭环：建档→关系→私聊→资料持续完善 | E2/E3/E4/E6，capture 的 one-customer-master flow | **Q/B/G**：隔离真实 SQLite 链路已有；真实平台持续性未验收，后台完整私聊和自动 AI/自动补充尚未开放。 |
| 3 专用 WS 自动发现、成员建档及监测 | E1/E2/E14 | **Q/B**：已有自动群核验/授权成员链路；生产 observeOnly，真实 Web/Business 可访问成员完整度和登录后连续运行需授权身份验收。不以目录条目等于客户产生。 |
| 4 群目录、稳定 JID、重命名、不设 VIP 群产品 | E1、`tests/vip-scope-separation.test.cjs` | **Q/B**：群身份和历史标题分离、重命名复用及作用域有测试；历史 vip_only / vip_group 数据仅兼容，不授权新群正文画像。平台无 JID 的条目保持未核实。 |
| 5 可靠成员自动建档、唯一身份、原始来源 | E2/E5，verified-first-filing / opaque-presence 测试 | **Q/B**：可信手机号建档且复用已有主档、姓名不覆盖人工值；无可信手机号的 opaque/LID 不推断真实客户，身份扩展为平台/证据缺口。 |
| 6 进入/退出/重入与保留历史 | E2，明确事件、部分观察、去重和reentry测试 | **Q/G/B**：关系和事件分存，部分集合不推断退出，明确重入不再建客户；完整成员快照对账/缺席退出补偿尚未实现。离线期间退出且系统通知不再渲染时，当前扫描无法补回退出。安全实现还需要可靠完整性证据，不能假设当前可见名单完整。 |
| 7 多群关系、独立状态、客户和群双向查看 | E2/E5/E8，customer identity drawer | **Q**：分账号群统计已修并真实 API 验证，账号内去重与跨号全局最新关系并存；CRM人工阶段/资质已独立展示，退群/不活跃不再派生真实评级。 |
| 8 普通私聊工作、客户匹配、有效信息补充 | E3/E4/E6/E14 | **Q/B**：已打开可信已读私聊的可见增量已有；未打开/后台正文不是已完成能力，正常 WhatsApp 会话自身需真实账号验收。 |
| 9 授权私聊、未读/前台保护、待关联补偿 | E3/E4；普通私聊不建客户测试 | **Q/B**：可见原文累积、待关联保留和双方先后顺序补偿已有；AutomaticHistory=false，未支持全历史补采。缺可信身份/已读属性时失败关闭。 |
| 10 资料持续补全、人工优先、变化保留证据 | E6/E11 | **Q/B**：证据、空字段、锁定、冲突和review已有；本轮审核切号/ABA/迟到详情及write归属修复已过实际模块与Chromium事件。获准空字段自动消费者尚未启用。 |
| 11 唯一 CRM、长期独立主档、全模块关联 | E5/E2/E4/E15/E18 | **Q/B**：主档同事务投影，安全合并已验证跨模块引用与历史保留；适用同可靠手机号的活动主档和软删重复档。活动重复导致启动拒绝的旧库不在此在线修复范围。 |
| 12 可靠身份去重、人工纠错、安全合并 | E5/E18 | **Q/B**：唯一索引、可靠身份和冲突拒绝保留。服务端合并预览/事务/精确补偿已实现，原值与来源保留；不同身份、重叠不可无损引用及启动失败库不自动处理。 |
| 13 首次来源、归属、团队、来源历史 | E2/E5/E17 | **Q/C**：首次成员来源与人工归属保护已有；本机主档来源/助理等重要字段新增同事务变更审计。采用用户选定单用户独库模式，不建设共享团队服务。 |
| 14 多账号协作与账号数据独立 | E4/E13/E14 | **Q/B**：会话/JID/授权/队列按账号隔离，可靠身份可连同一客户；按账号群统计缺口已通过真实 API 修复。多真实账号并行长期运行仍需授权验收。 |
| 15 普通/专用真正独立、可同时运行 | E14，独立路由/role/collector，隔离测试 | **Q/B**：分入口/账号/任务/状态，暂停普通 watcher 不撤销专用scope；共享登录能力标为不支持，不能复制登录状态“补齐”。实际平台共享条件需验证。 |
| 16 AI仅私聊辅助、证据/审核、人工优先、不把意向当结果 | E6、direct-only policy、AI source proof | **Q/B**：群正文拒绝、证据和review隔离成立；生产消费者关闭。CRM确认统计已改显式确认白名单，意向/客户自述/取消不作实绩；无状态旧记录仍按既有兼容语义处理。 |
| 17 连续客户生命周期、当前状态与历史分开 | E2/E7/E11/E17/E18 | **Q/C**：统一只读时间线及实际抽屉分页已通过API/浏览器，覆盖群/私聊索引/AI/主档/合并/业务；时间未知保持未知，清理后只称消息索引，默认无正文。 |
| 18 每条业务事件的客户、时间、来源、状态，意向与实绩分开 | E7/E17 | **Q/C**：新业务录入默认待确认，可明确核实并选择是否修改阶段；新CSV业务和客户摘要声明保留原来源并待复核。实际handler/导入/回滚已验证，历史无状态记录保持兼容。 |
| 19 阶段/资质/VIP/群状态独立、不做退群综合判断 | E7 | **Q**：人工phase/qualification为权威，待评估保留；删除群变化、跟进和业务导入的隐式阶段晋级。VIP、群状态、阶段和资质分别展示维护。 |
| 20 跟进、待办、提醒、退群后历史、禁止自动发送 | E7/E6、`ws-followup-chain` / `ws-followup-intelligence` / `home-ws-followups-runtime` | **Q/C**：跟进数组/operatingTasks/经review提醒存在；新时间线展示任务实际记录时间，不把未来计划日期当已发生沟通。用户单机独库决定不需要团队访问模型；无自动发送授权。 |
| 21 指定群消息真实成员阅读信息 | E9 | **Q/B/G**：安全查询/导出和Unknown能力已实现；服务policy无可信平台 verifier，当前无法产出可靠成员级真实read。不能用在线/活跃/23版自报字段冒充。需要真实平台可访问证据再实现适配。 |
| 22 旧客户/群/沟通/业务/人工资料升级兼容 | E5/E12/E18 | **Q/B**：031向前迁移、旧checksum、加密备份恢复及新账本往返已验证；恢复不携带临时预览凭证。活动重复旧库保持拒绝，真实用户旧数据须明确授权与备份后验收。 |
| 23 统一白名单/排除、避免建档/合并/统计/自动跟进 | E10，E4 eligibility、E8排除 | **Q/C**：专用建档、普通关联/AI、群人数与阅读查询/CSV已统一排除。解除排除后当前可信重复presence补偿待关联私聊也已验证；root新增排除规则审计通过真实故障注入/重启。人工业务统计与历史存量须按各自语义保留。 |
| 24 增量、离线/重启、遗漏补偿、缺失真实标记 | E3/E4/E13/E12 | **Q/G/B**：持久队列、完整回执、幂等、私聊待关联补偿与重启fencing已有；成员完整集合对账缺席退出补偿未实现，未打开/历史消息不可恢复范围仍缺。旧运行授权不能在重启后自动继承。 |
| 25 多模块数据联动和双向定位客户 | E2/E4/E6/E15/E17/E18 | **Q/B**：隔离建档→私聊→审核→主档成立；统一历史、统计修正及安全合并跨模块引用均经实际服务和页面验证，真实平台整体闭环未验收。 |
| 26 自动化少重复点击、可暂停/恢复/控制 | E1/E3/E13/E14 | **Q/B/G**：专用目录自动核验、可见私聊心跳、状态/授权控制已有；完整后台私聊、自动AI获准补全未启用，部分身份/审核仍需人工；不能解除门禁来伪造自动完成。 |
| 27 后台/前台保护和资源约束 | E13/E14/E20 | **Q/B**：未读和前台隔离、限频、500目标容量与周期可见；冷启动显示需显式启动，不假装继承旧授权。真实规模和长期资源消耗仍需平台验收。 |
| 28 信息类型、冲突、纠错、人工最高优先 | E5/E6/E7/E18 | **Q/C**：人工锁、身份拒绝、审核异步归属、未核实业务区分及原子合并/撤销已验证；不自动关闭身份冲突。 |
| 29 每项重要信息可追溯来源和变化 | E2/E6/E11/E17/E18 | **Q/C**：成员、capture receipt、AI证据与治理历史保留；主档增量审计和合并账本补充重要变更，时间线只展示元数据与字段名，不伪造历史。 |
| 30 真实统计、客户去重、账号/群/渠道范围准确 | E5/E7/E8/E15 | **Q/C**：分账号群人数、人工CRM资质、显式确认入金/跟票三项已修并通过真实API/生产函数回归。更广统计口径仍需逐入口验收，统一主档去重不代表所有业务维度天然正确。 |
| 31 组合查询、必要导入/导出、保护人工与隐私 | E15/E19 | **Q/C**：组合筛选、导入预览和账号导出保留；手工聊天205条/13k正文、方向和中断幂等已验。原文保留管理已闭合，导出仍须明确范围。 |
| 32 独立桌面、长期数据、备份恢复/换机/升级 | E12/E13 | **Q/B**：数据和登录Profile分开，安全设备包、原子恢复、旧版本升级已有；Windows隔离运行通过不等于任意客户电脑/历史数据已验收。禁止不安全复制平台会话。 |
| 33 隐私、最小必要、账号/团队/用户隔离、保留/删除 | E10/E11/E12/E14/E19 | **Q/C**：按用户决定为本机单用户独库。默认保留原文，范围预览/一次性确认/依赖检查/逻辑清理及重放保护已验证；备份、导出、缓存和物理字节明确不在擦除范围。 |
| 34 自动化透明状态、完整/部分/失败/不支持 | E1/E3/E6/E14/E19/E20 | **Q/C**：回执后计数、部分覆盖、容量停止、真实监测状态、审核切号、清理回执保留均验证；不将配置或队列提交等同实际完成。 |
| 35 简单流程、减少无意义确认、独立模块 | E14/E16，实际browser事件 | **Q/C/B**：登录/授权/启动暂停、冷私聊receipt后定位已有；真实平台布局/身份不确定时不能用猜测减少确认。P29全面视觉升级仍不应取代核心缺口。 |
| 36 稳定持续运行、恢复、隔离、避免重复 | E13/E12/E3 | **Q/B**：相应故障注入、队列、租约、重启/恢复及Windows隔离回归已有；真实长期并行 soak尚未做，不能将测试数量作为稳定性结论。 |
| 37 辅助扩展仅服务主线，发送需授权 | E16 | **P**：GPT通用聊天、代码助手和布局自定义按用户“先保留，列为待确认项”保留；翻译与人工确认发送保留，自动群发或付费AI调用未获授权。 |
| 38 业务优先级 | E16、核心开发任务 | **P**：唯一任务入口已更新真实完成度和剩余P0缺口；先核心业务及数据可靠性，视觉和辅助能力不取代这些目标。 |
| 39 真实功能优先，页面/API/CI不是完成 | E1–E15 与本矩阵分层 | **P/B**：已有合成真实函数/SQLite证据应保留，尚不能替代平台真实授权验收。每批必须记录行为变化与数据结果。 |
| 40 开发价值判断 | E16、本轮差距/修复清单 | **P**：本轮统计范围、人工状态、审核切号直接提升准确性与减少误操作；合并治理设计服务长期安全；不另造重复平台。 |
| 41 完整自动化业务闭环 | E1–E15 | **Q/G/B**：隔离缩小范围的闭环可执行；全自动成员→后台私聊→持续AI→生命周期业务事件→所有统计仍未贯通，不得写“已全部完成”。 |
| 42 最终产品目标 | 全部矩阵 | **P/G/B**：本轮补齐确定可实现的业务与治理缺口；完整成员集合/后台历史/真实阅读证据及获准平台验收仍未达到最终产品目标。 |
| 43 最高产品约束和开发顺序 | AGENTS、V3、收敛审计、唯一task入口 | **P**：当前遵循，保留生产FROZEN/历史/有效功能/双WS独立/统一CRM；需要跨后续批次持续执行，不能以一轮勾选替代。 |


本轮实现和验证汇总见 [V3 核心完善记录](v3-core-completion.md)。合成回归、Windows安装验证与真实平台验收分别记录；不得互相替代。
