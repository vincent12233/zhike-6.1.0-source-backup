# 服务、业务规则、数据库与队列审计

审计基线 `74ead45444c3bda9d662dd760739753b8e90f68c`，工作分支 `codex/business-convergence-v3`。审计依据为用户提交的业务总纲 V3.0 和业务收敛指令 V1.0。使用源码、静态引用、现有 API 集成测试和临时合成 SQLite。生产数据库和账号未访问。

## 审计范围与分类

已核对 `server.mjs` 的 47 个显式路径字符串、15 个正则路由匹配器、20 个本地模块依赖、启动与退出、后台导出任务、环境开关和数据库读写。路径计数包括健康检查等非业务入口，正则可能覆盖多个操作。分类以业务链路为单位，逐 API 路径附在文末。

| 分类 | 模块与文件 | 调用/依赖证据 | 处置 |
|---|---|---|---|
| A | `server.mjs` 的 `/api/state`、`modules/business-rule-core.js`、`state-delta.cjs` | 前端 API 保存状态，经 `beginStateWrite`/revision 校验后由 `writeState` 在同一事务写 app_state 与 customers | 保留统一 CRM 及业务记录 |
| A | `modules/ws-group-index.cjs`、`ws-capture-ingress.cjs`、`ws-group-monitor-core.js`、`ws-group-member-query.cjs`、`ws-group-membership-summary.cjs` | group-catalog/group-members 原生带令牌采集进入 `/api/ws/ingest/batch`，鉴权世代、回执、目录、成员及 CRM 投影在写事务内检查 | 保留专用 WS 发现、监测及关系 |
| A | `modules/ws-workbench-core.js`、`ws-visible-analysis-source.cjs`、`ws-crm-sync-core.js` | direct-visible 入库，分析先核对普通账号、已读、正文来源和专用客户关系，再同步资料 | 保留普通 WS、待关联原文及客户匹配 |
| A | `modules/customer-governance-core.js`、`hot-chat-profile-core.js` | `/api/data-governance`、`/api/hot-chat/profile` 支持人工锁定、证据、审核、历史事件及纠错 | 保留。热聊档案通过 customer_id 绑定 CRM，属于带来源的资料投影 |
| A/B | `modules/ai-crm-suggestion-core.js`、`ai-job-pipeline-core.js` | AI 路由共享 ai_jobs，候选审核/证据/人工值保护，Stage4 写入有独立 fencing 门禁 | 保留。实际消费模式仍冻结 |
| B | `migration-runner.cjs`、`migrations/004..030` 与 manifest | 启动只通过清单迁移。fresh、upgrade、repeat、future-refusal 已运行 | 全部保留，任何历史 checksum 未修改 |
| B | `sidecar-write-coordinator.cjs`、`worker-fencing-gate.cjs`、`worker-queue-adapter.cjs` | Sidecar 独占写、租约/epoch fencing，旧队列映射只读并拒绝双消费者 | 保留，适配器不是第二份可写队列 |
| B | `device-migration-*.cjs`、快照及导出任务 | 备份、恢复、迁移、完整性及分阶段写出，旧包 v1 与 v2 解包仍有不同兼容契约 | 保留历史兼容 |
| B/C | `test-diagnostics.cjs`、健康/关机/诊断 API | 本机进程挑战、父进程回收、锁清理、测试定向诊断 | 保留安全启动/可观察性 |
| C | `modules/ws-media-core.js`、翻译、回复、发送审计 API | 显式用户确认生成账号内发送计划，经 Native Bridge 执行；单个会话也复用 broadcast 路由 | 有实际用途，保留必要发送与附件生命周期 |
| C/F | `modules/ws-group-manager-core.js`、`ws-group-mock-transport.js` | 普通入口提供已有目录和成员查询；隔离 Mock 写接口由两个开关及临时目录约束，现有 Stage3/4 和 Worker 契约仍依赖 | 未证明被新实现完整替代，保留并记为未来协调项 |
| D | `server.mjs#writeJsonArray` | 全仓引用仅定义与旧静态断言，生产 `streamWsExport` 实际调用 `writeJsonArrayArgs` | 已删除 |
| D | `server.mjs#wsAiEligibleConversation` | 全仓无调用、无 export、未被路由或动态配置注册；实际 eligibility 使用 `wsAnalysisEligibility`/`wsRequireAiConversation` | 已删除 |
| D | `modules/ws-crm-sync-core.js#titleIsIdentity` 及两个局部派生量 | 仅局部计算无任何消费；真实姓名只取显式事实，列表标题已不参与资料赋值 | 已删除 |
| E | 服务层本轮无可证明整套无价值、无有效依赖的业务链路 | 群消息发送/附件等不能只按名称判为营销工具；人工显式沟通属于 V3 第37章允许辅助能力 | 未进行整套删除 |
| F | `app_state` 与 `customers` 的存储演进，Stage3/4 隔离辅助系统，人工群发辅助入口 | 前者由同一 `writeState` 事务维护；后者有真实测试/桥接/安全依赖 | 不执行结构性删除。若要停用有实际价值的入口需用户确认 |

## 删除项明细

| 功能 | 文件 | 实际用途/调用 | 删除原因及影响 | 历史数据/安全/确认 | 结果/验证 | commit |
|---|---|---|---|---|---|---|
| 旧单账号 JSON 数组写出辅助函数 | `resources/app/server.mjs` | 无调用方，实际导出使用带参数数组和 predicate 的 `writeJsonArrayArgs` | 清除重复写出实现，流式导出入口与背压实现保留 | 无数据迁移，无安全行为变化，按用户无依赖清理授权直接执行 | 已删；流式契约更新为核验实际函数与调用；完整导出测试通过 | 13c028e |
| 未使用的分析会话包装函数 | `resources/app/server.mjs` | 只定义，抛错转 null 的函数未被调用 | 保留实际 eligibility/来源/账号鉴权函数，移除死包装 | 无历史数据或安全机制删除，直接执行 | 已删；ws-workbench-api、CRM trust、capture ingress 通过 | 13c028e |
| 旧会话标题身份推断局部计算 | `resources/app/modules/ws-crm-sync-core.js` | `conversationTitle`→`titleDigits`→`titleIsIdentity` 无消费 | 姓名已按显式事实生成，这段计算不改变任何输出 | 无客户写入、无兼容影响，直接执行 | 已删；ws-crm-sync-core、CRM trust 通过 | 13c028e |

本轮没有删除路由或数据库表，也没有启用消费者。

## 核心链路实况与下一阶段缺口

1. 专用目录发现已有真实调用链。`/api/ws/ingest/batch` 的 group-catalog 经 `wsCapture.prepareInTransaction` 验证会话/世代/回执后更新 `GroupIndexRepository`。完整目录和增量目录、改名及重启的合成测试通过。真实 WhatsApp 多布局覆盖仍取决于桌面适配器实际取证，不能凭 API 判定完成。
2. 成员建档与进退群投影实现集中在 `wsGroupMonitorApplyEventsInTransaction`。使用排除名单、成员可信身份、事件顺序、幂等、人工锁定和新档快照，已有群关系按账号+群+成员更新。成员不明时保留事实和待审核记录。组内缺失不能自动当退群，来源必须是可信成员/事件证据。
3. 生产自动 CRM 写入仍冻结。`autoApply = wsGroupCrmFixtureAutoApply || pilotMemberCapture`。普通 S5 是 observeOnly；V9 专属目录、父进程、标记文件、捕获令牌验证通过且原生 group-members 有当前目录证明才进入 pilot 自动建档。默认生产会落到人工审核，仍需受控真实业务验收以及后续明确生产启用授权。
4. 普通私聊先保存原文。`wsAnalysisCustomer` 在专用群关系/手机号中确认唯一客户，未建档返回 `WS_CUSTOMER_LINK_PENDING` 并保留聊天。已退出的群成员客户仍可关联。opaque 身份没有可靠别名时不强行关联。当前关联主要随分析/资料同步重新计算，待关联历史原文在专用 WS 新建档后自动批量回填的独立后台协调尚未确认，列 P0。
5. AI 只消费可证明的私聊范围。`wsAnalysisSource` 拒绝群聊、未读、旧指纹、旧方向，`wsAnalysisCustomer` 再核对客户来源和排除名单。V9 本机资料试点仅提取年龄、职业、投资年限的显式自述。Stage4 自动消费者保持关闭，自动空字段补充的生产闭环需继续开发/验收。
6. CRM 存储具有历史冗余表示，但同一 `writeState` 事务统一写 app_state 和 customers，customer_id 关联群关系、证据和热聊资料。不能当作两个独立客户库随意去掉其中一套，先建立向前兼容迁移方案。
7. 指定群消息阅读 API 保留。默认生产回传保守 unknown/未核实，成员级阅读仍缺可信平台回执路径。Mock read evidence 只用于隔离契约。
8. 自动建档现要求可信手机号以避免跨账号重复。稳定但无手机号的 opaque 成员可保存观察并匹配可靠映射，但不会凭它创建新客户。V3 允许可靠唯一身份，后续可设计作用域身份+人工冲突治理扩展，需先确定可跨账号合并的证据。
9. 普通与专用白名单需继续核对完整链路。当前 `ws_group_exclusions` 被专用建档、已有客户别名及普通 AI/CRM 关联同时检查；既有原文保留契约未变。

## 历史兼容和保留原因

- 004–030 共 27 个登记迁移保持原样。静态扫描得到 50 个 CREATE TABLE 名称，含 `ws_group_index_next` 的过渡表，不能将静态名字数量视为最终库表数量。
- `app_state`/`customers` 的行版本、phone 索引和同事务写入维持主档一致性。
- 旧 phone 派生客户 ID 只用作冲突信号，避免号码再分配时误关联；`wsLegacyGroupCustomerId` 必须保留。
- groupMembershipMappings 与 wsGroupMemberMappings 双读用于历史人工绑定升级。
- 旧消息 external id、方向、完整性字段、来源标签及旧队列状态转换用于已有记录读取/恢复。
- ws_group_messages/read_evidence/send_audit/hot_chat_outbox 保存已有业务/审计数据，本次不删除历史表或字段。
- 发送接口包含显式 confirm、账号限制、幂等和未知结果禁止重发，不能拆掉安全部分后只留下调用入口。

## 必要回归结果

全部在本机临时合成数据中运行。

- `node --check resources/app/server.mjs` 通过。
- `node tests/ws-export-streaming-contract.test.cjs`、`ws-export-complete.test.cjs` 通过。
- `node tests/ws-crm-sync-core.test.cjs`、`ws-crm-link-trust.test.cjs`、`ws-direct-only-policy.test.cjs` 通过。
- `node tests/ws-group-monitor-core.test.cjs`、`ws-group-monitor-api.test.cjs`、`ws-group-monitor-ingest.test.cjs` 通过。
- `node tests/ws-capture-ingress-v2.test.cjs` 50/50 通过，涵盖作用域、失效授权、重启回执、投影原子性、排除名单、群成员建档及同一主档私聊资料补充。
- `node tests/ws-dedicated-monitor-workflow.test.cjs`、`ws-workbench-api.test.cjs` 通过。
- `node scripts/cloud/check-migrations.cjs --base 74ead45444c3bda9d662dd760739753b8e90f68c` 通过 fresh/upgrade/repeat/future schema refusal。此命令未测试备份恢复或实际降级，输出明确 NotTested。初次调用漏传必填 --base 返回 Usage，已用上述命令纠正。
- `node scripts/stage2/worker-queue-adapter.test.cjs` 通过，旧行不变、双消费者拒绝、生产队列无写入。
- `git diff --check` 通过。

真实 WhatsApp、付费模型、生产数据库、Windows 原生运行及客户机器验收均未在本子任务运行。

## 路由逐项盘点

- `/`
- `/api/data-archive/customer`
- `/api/data-archive/summary`
- `/api/data-governance/audit`
- `/api/data-governance/customers/batch-soft-delete`
- `/api/diagnostics`
- `/api/health`
- `/api/shutdown`
- `/api/snapshot`
- `/api/snapshots`
- `/api/state`
- `/api/state/version`
- `/api/ws/accounts`
- `/api/ws/ai-jobs`
- `/api/ws/analyses`
- `/api/ws/analysis-candidates`
- `/api/ws/analysis-eligibility`
- `/api/ws/analysis-transcript`
- `/api/ws/broadcast`
- `/api/ws/collection-items`
- `/api/ws/collection-runs`
- `/api/ws/conversations`
- `/api/ws/crm-sync`
- `/api/ws/diagnostics`
- `/api/ws/export`
- `/api/ws/export-jobs`
- `/api/ws/fencing`
- `/api/ws/fencing/write`
- `/api/ws/followup-action`
- `/api/ws/followup-alerts`
- `/api/ws/group-exclusions`
- `/api/ws/group-membership-events`
- `/api/ws/group-membership-summary`
- `/api/ws/group-monitors/profiles`
- `/api/ws/import`
- `/api/ws/ingest/batch`
- `/api/ws/ingest/dedicated-slot-history`
- `/api/ws/media`
- `/api/ws/messages`
- `/api/ws/messages/batch`
- `/api/ws/messages/translate`
- `/api/ws/replies`
- `/api/ws/send`
- `/api/ws/send-audit`
- `/api/ws/settings`
- `/api/ws/workspace/audit`
- `/api/ws/workspace/contacts`

正则路由入口

- `const accountMatch = url.pathname.match(/^\/api\/ws\/accounts\/([^/]+)$/);`
- `const groupExclusionMatch = url.pathname.match(/^\/api\/ws\/group-exclusions\/([0-9]{8,15})$/);`
- `const groupCatalogAliasMatch = url.pathname.match(/^\/api\/ws\/accounts\/([^/]+)\/groups\/([^/]+)\/alias$/);`
- `const groupCatalogMatch = url.pathname.match(/^\/api\/ws\/accounts\/([^/]+)\/groups$/);`
- `const groupMonitorMatch = url.pathname.match(/^\/api\/ws\/group-monitors\/([^/]+)(?:\/(.*))?$/);`
- `const stage4AiRoute = url.pathname.match(/^\/api\/ws\/(ai-pipeline|ai-review)(?:\/([^/]+))?(?:\/(.*))?$/);`
- `const mediaMatch = url.pathname.match(/^\/api\/ws\/media\/([^/]+)$/);`
- `const exportJobMatch = url.pathname.match(/^\/api\/ws\/export-jobs\/([^/]+)(?:\/(download))?$/);`
- `const hotProfileMatch = url.pathname.match(/^\/api\/(?:ws\/)?hot-chat\/profile(?:\/(facts|confirm|events|diagnostics|sync-retry))?$/);`
- `const governanceProfileMatch = url.pathname.match(/^\/api\/data-governance\/customers\/([^/]+)\/profile$/);`
- `const softDeleteMatch = url.pathname.match(/^\/api\/data-governance\/customers\/([^/]+)\/soft-delete$/);`
- `const restoreMatch = url.pathname.match(/^\/api\/data-governance\/customers\/([^/]+)\/restore$/);`
- `const purgeRequestMatch = url.pathname.match(/^\/api\/data-governance\/customers\/([^/]+)\/purge-request$/);`
- `const purgeConfirmMatch = url.pathname.match(/^\/api\/data-governance\/customers\/([^/]+)\/purge-confirm$/);`
- `const restoreSnapshotMatch = url.pathname.match(/^\/api\/snapshots\/(\d+)\/restore$/);`

## 历史迁移建表名称索引

- `ai_crm_suggestions` — `024-ai-pipeline-crm-review.sql`
- `ai_customer_field_evidence` — `010-ai-customer-governance.sql`
- `ai_job_evidence` — `024-ai-pipeline-crm-review.sql`
- `ai_jobs` — `020-ai-schema-authority.sql`
- `ai_task_audit` — `024-ai-pipeline-crm-review.sql`
- `app_state` — `019-crm-base-schema.sql`
- `crm_identity_conflicts` — `021-crm-authority.sql`
- `customer_delete_requests` — `010-ai-customer-governance.sql`
- `customer_governance_actions` — `010-ai-customer-governance.sql`
- `customer_group_memberships` — `022-ws-group-identity.sql`
- `customers` — `019-crm-base-schema.sql`
- `hot_chat_events` — `011-hot-chat-profile.sql`
- `hot_chat_profile_fields` — `011-hot-chat-profile.sql`
- `hot_chat_profiles` — `011-hot-chat-profile.sql`
- `hot_chat_sync_outbox` — `011-hot-chat-profile.sql`
- `state_snapshots` — `019-crm-base-schema.sql`
- `ws_account_settings` — `008-ws-accounts.sql`
- `ws_accounts` — `008-ws-accounts.sql`
- `ws_ai_analyses` — `005-ws-workbench.sql`, `008-ws-accounts.sql`
- `ws_capture_authorities` — `027-ws-capture-receipts.sql`
- `ws_capture_epoch` — `027-ws-capture-receipts.sql`
- `ws_capture_receipts` — `027-ws-capture-receipts.sql`
- `ws_capture_retired_sessions` — `027-ws-capture-receipts.sql`
- `ws_capture_scans` — `027-ws-capture-receipts.sql`
- `ws_collection_items` — `007-ws-collection-followup.sql`, `008-ws-accounts.sql`
- `ws_collection_runs` — `007-ws-collection-followup.sql`, `008-ws-accounts.sql`
- `ws_conversations` — `005-ws-workbench.sql`, `008-ws-accounts.sql`
- `ws_export_jobs` — `018-ws-export-media.sql`
- `ws_followup_alerts` — `009-ws-resume-alerts.sql`
- `ws_group_audit` — `023-ws-group-manager.sql`
- `ws_group_catalog` — `017-ws-group-catalog.sql`
- `ws_group_exclusions` — `026-ws-account-purpose.sql`
- `ws_group_index` — `028-ws-group-index.sql`
- `ws_group_index_next` — `029-ws-opened-group-evidence.sql`, `030-ws-opened-group-header-evidence.sql`
- `ws_group_members` — `023-ws-group-manager.sql`
- `ws_group_membership_events` — `015-ws-group-monitor.sql`
- `ws_group_messages` — `023-ws-group-manager.sql`
- `ws_group_monitor_checkpoints` — `015-ws-group-monitor.sql`
- `ws_group_monitor_profiles` — `015-ws-group-monitor.sql`
- `ws_group_monitor_targets` — `015-ws-group-monitor.sql`
- `ws_group_read_evidence` — `023-ws-group-manager.sql`
- `ws_group_sync_errors` — `023-ws-group-manager.sql`
- `ws_group_sync_runs` — `023-ws-group-manager.sql`
- `ws_ingest_batches` — `006-ws-workbench-hardening.sql`, `008-ws-accounts.sql`
- `ws_media_assets` — `018-ws-export-media.sql`
- `ws_messages` — `005-ws-workbench.sql`, `008-ws-accounts.sql`
- `ws_replies` — `005-ws-workbench.sql`, `008-ws-accounts.sql`
- `ws_send_attachments` — `018-ws-export-media.sql`
- `ws_send_audit` — `016-ws-send-audit.sql`
- `ws_settings` — `005-ws-workbench.sql`, `008-ws-accounts.sql`

## 清理后 P0 续作实施

清理基线提交为 `13c028e`。补充 `wsLinkPendingPrivateChats`，在 V9 的原生 group-members 确认成员并写入 CRM/群关系后，同一个现有写事务内处理已保存但 customer_id 为空的普通私聊。候选只来自启用的普通账号、未读数为零且存在对应有效 direct-visible 授权的会话。复用 `wsAnalysisCustomer` 核验唯一专用客户、白名单和冲突，复用 `readVisibleAnalysisSource` 核验本次运行的完整回执及逐条原文来源。关联记录增加来源指纹和触发原因，以便追溯。

本次回填只更新会话与已有客户的关联。人工绑定、已有绑定、缺少可靠手机号、撤权、未完成采集、篡改原文、未读以及不同号码继续保留原状。多个普通账号分别证明自己的捕获原文后可关联同一主档，各自消息保持原有账号。关联更新与群成员、主档及采集回执整体回滚，失败可重试，重放不重复写入。

生产入口仍由原有 FROZEN 门禁限制，此补偿只由 `wsCustomerQaMode` 下的 pilotMemberCapture 确认事件触发。它覆盖先采集私聊、后专用建档的当前已授权会话。已撤销或旧运行的私聊需要重新取得有效捕获证据，普通 S5 和默认生产仍不自动回填。

新增行为回归在 `tests/ws-capture-ingress-v2.test.cjs`。首次定向执行 7/7 通过，覆盖双账号各自来源、异号不关联、重放/重启、撤权、不完整、篡改、未读、人工绑定、SQLite 回执失败回滚、重试、生产冻结、身份冲突和排除名单。此轮结果见下方最终验证。

P0 最终实际验证完成。完整 `ws-capture-ingress-v2` 为 57/57 通过。`ws-dedicated-monitor-workflow`、`ws-crm-link-trust`、`ws-workbench-api`、`ws-direct-only-policy` 均通过，`git diff --check` 通过。日志位于 `/tmp/zhike-pending-link-regression.log`。关联实现提交为 `aa1f3df`，查询范围改进提交为 `81887c3`。

### P0 复核后的候选查询改进

补偿查询改为先从本次 confirmedCustomers 的群成员账本读取 member_phone，保留现有身份规范允许的 00、91 拨号前缀和 WhatsApp 域别名，再通过 `(account_id, external_id)` 唯一索引查找待关联会话。候选使用 iterator 逐个处理，完整身份关联和逐条原文证明只对候选执行。

新增 10,000 条无关待关联会话的实际 SQLite 回归，执行生产候选 SQL 的 `EXPLAIN QUERY PLAN` 验证 `SEARCH c USING INDEX ... (account_id=? AND external_id=?)`，查询只返回目标会话，建档后其余 10,000 条保持待关联。同时补充 91/00 前缀和 `@s.whatsapp.net` 域别名行为回归，两项通过。

查询改进后完整采集回归 59/59 通过，CRM 信任边界和专用监测工作流再次通过，`git diff --check` 通过。
