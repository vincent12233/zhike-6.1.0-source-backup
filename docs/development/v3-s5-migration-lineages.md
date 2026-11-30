# S5 迁移谱系复核

2026-11-24 只读检查远端 17 条分支引用。远端 V3 验证尖端与 S5 起点均为 `3ca491dbe16b2b698b5b24384b5ef308802f3c03`，登记上限 027。`main` 仍是 `2bf417e8ae4ebd6ed601c29e6e5fbd93b8e32fcf`，登记上限 025。这里只核对源代码声明和临时库。现有部署的实际版本未知。

| 活跃谱系 | 远端来源 | 登记及差异 |
| --- | --- | --- |
| S4 验证 | `codex/zhike61-v3-validation` `3ca491d` | 026 账号用途及手机号白名单，027 本机采集授权、扫描及回执 |
| C | `feature/ws-ai-crm-integration` `a0a3d6b` | 026 群成员建档及提醒，027 群消息已读证据，028 私聊分析和身份链接 |
| D | `feature/v101-claude-core` `10dcc20`，`feature/v101-gpt-ui` 与 `feature/zhike61-ws-completion` `97a096e`，`claude/fervent-goldberg-cps40b` `ee85a85` | 026/027 排除规则及命中记录，028 工作区模式，029–035 扩展群、AI 授权及运营数据。四个引用的迁移目录一致 |

其余当前远端 026 包括 `codex/zhike61-verified-aaffedf`、`codex/zhike61-candidate-6304295`、`codex/zhike61-ci-base-6304295`、`codex/zhike61-infrastructure` 与 `codex/ws-windows-installer`。远端 `claude/peaceful-dirac-m7bg1u` 和 `codex/restore-independent-ws-collection` 也停在 025。三个内联迁移分支不带清单。两个本地缺失的 commit 仅获取到临时裸仓库，核对其清单后保留原分支工作树及引用。

三条谱系 004–025 的登记一致，026 和 027 各有三种不同的 checksum。C 与 D 的 028 也不同，035 只属于 D。S4 027 的 SQL SHA-256 为 `ba461ce89f26d309bc0e9d7da3b485f58a452d4212757c350cf84a5ecf7932d9`，完整 S4 清单 SHA-256 为 `b70290280c5d2b8a151ad3722fb16df1a59992ae021c060e9179a541ef8af8a0`。各历史文件散列见 [迁移登记](../database-migrations.md)。

## 可重复证据

在获取表中 Git 对象的 S5 检出执行。检查器仅打开它创建的临时 SQLite，且不启动应用进程或网络服务。运行环境为 Node 24.22.3。

```bash
git ls-remote --heads origin
node scripts/cloud/check-migrations.cjs --audit 3ca491d --audit a0a3d6b --audit 10dcc20 --audit 97a096e --audit ee85a85
node scripts/cloud/check-migrations.cjs --base aaffedf --candidate 3ca491d
node scripts/cloud/check-migrations.cjs --base 2bf417e --candidate a0a3d6b
node scripts/cloud/check-migrations.cjs --base 2bf417e --candidate 10dcc20
node scripts/cloud/audit-ws-migration-lineages.cjs
node --test tests/cloud-migration-gate.test.cjs tests/device-migration-snapshot.test.cjs tests/device-migration-restore.test.cjs
```

- 审计按预期以状态 `Blocked` 和退出码 1 报出 026–028 的同编号冲突。三条独立路径均通过新建、升级、重复执行、备份恢复和拒绝降级。
- 临时 C/028 和 D/035 库由真实迁移文件建立。S4 runner 以 `SCHEMA_VERSION_UNSUPPORTED` 拒绝打开。演练只在另一临时清单中增设 028–035 的探针，绕过上限后立即以 `MIGRATION_CHECKSUM_MISMATCH` 拒绝 `026`。设备迁移导出对两个来源均返回 `SNAPSHOT_SCHEMA`。当前设备包仅接受审核过的 025/026 及带精确 S4 027 登记的库，格式仍为 026。
- 合成事实映射从只读源库到各自新建的 S4 候选库，保留客户、账号、会话、消息 ID、私聊采集原 cursor 和群监测 cursor。相同外部消息 ID 的不同账号保持隔离。重复映射不重复插入，晚发生的客户手工值冲突回滚整批。源库字节和目标迁移登记一致，目标无活动采集授权和回执。C 私聊分析断点和 D 待审别名规则单独保留为证据，未进入 S4 运行数据。三组迁移、快照及恢复套件共 26 项通过。

这些验证覆盖明确列出的合成数据。演练脚本没有真实数据库入口，也不提供跨谱系生产移植功能。

## S5/029 再验证

远端 `codex/zhike61-v3-validation` 在本轮核对时指向 `49d2d18912cce705ea905b84e53915c786df6468`。主线仍是 025，C 和 D 仍使用上表的 028 和 035 登记。S5 的迁移清单 SHA-256 为 `9ad7b64d76c87190c2a6ff69001ac8d529c1188b38c0049c7bb4263363f29cbf`。跨分支检查另外发现 S5 与 D 的 029 同编号不同 SQL。

`node scripts/cloud/check-migrations.cjs --base 2bf417e --candidate 49d2d18` 验证了主线 025 到 S5 029 的前向升级、备份恢复、重复启动和拒绝降级。在 S5/029 运行上面的谱系演练时，合成 C/028 库因 026 checksum 不同被拒绝，合成 D/035 库因版本超过 029 被拒绝。两个源库在演练后字节一致。S5 的 027–029 设备快照兼容分别依赖精确登记，便携包的目标格式仍为 026。

## S5/030 升级与回退演练

候选 `e1388ade4aadd83d88f096cac9fbf697fec022b1` 保留了 `49d2d18` 的历史登记。S5/030 清单 SHA-256 为 `59544496bf1083416e11419d8897cc037a04c91c1b85f3f729abe943a6a7f4de`，新增 SQL `030-ws-opened-group-header-evidence.sql` 的 SHA-256 为 `c51ee31b90bca36708f1a7206d4fe68a74029c3ad23f0833d13f6f56808a466d`。D 的 030 为 `030-ws-ai-authorization-budget.sql`。跨谱系审计以 `Blocked` 报出 026–030 的同号冲突。C/028 仍因 026 checksum 不同而拒绝，D/035 因超过 030 而拒绝。合成源库字节一致。

```bash
node scripts/cloud/check-migrations.cjs --base 49d2d18 --candidate e1388ad
node scripts/cloud/check-migrations.cjs --base 2bf417e --candidate e1388ad
node scripts/cloud/check-migrations.cjs --audit e1388ad --audit a0a3d6b --audit 10dcc20 --audit 97a096e --audit ee85a85
node scripts/cloud/audit-ws-migration-lineages.cjs
node --test tests/cloud-migration-gate.test.cjs tests/device-migration-snapshot.test.cjs tests/device-migration-restore.test.cjs tests/ws-capture-ingress-v2.test.cjs
```

- 主线 025→030 和 S5 029→030 均通过新建、升级、重复打开、迁移前备份恢复和拒绝降级。四组回归共 46 项通过。S5/030 设备快照仍按精确迁移登记投影为便携格式 026。
- 用正式源码中的两个 Sidecar 版本启动临时数据库。新 Sidecar 将带有五条混合身份依据的 029 库升级到 030，保留跨账号的同一群 JID、历史群名、人工别名、普通采集和群监测游标。030 再次启动时复用已升级数据库，只保留一份迁移前备份。
- 029 Sidecar 打开升级后的库时以 `SCHEMA_VERSION_UNSUPPORTED` 退出，库文件 SHA-256 保持一致。将自动备份复制到另一个临时目录后，029 Sidecar 正常启动，恢复前的登记和业务行可完整读回，备份原件 SHA-256 保持一致。演练仅覆盖应用进程和 SQLite 的回退边界。Windows 安装包回滚、真实会话及生产数据未在此处验证。

## 向前移植路径

1. S5 沿 030 清单前向追加，新迁移下一号为 S5/031。D 的同号迁移 `031-workspace-restore-audit.sql` 属于 D 的登记。通过完整登记和 checksum 判定待转换来源的谱系，保留其原 SQLite、原清单及 `schema_migrations` 账本。选择性移植功能可重用已审核的约束、规则和测试。历史 SQL 和 SQLite 登记由各自谱系保留。
2. 需要接入历史业务数据时，为 C 和 D 分别定义输入契约。先冻结待转接的来源实例并从一致性备份或快照只读提取。同一批次附上源登记、来源快照摘要、范围、计数和映射证据，用已审核的新候选工作区演练。现有 `.zkdevice` 导出拒绝这些谱系。若要支持，须增加独立的受审来源策略及往返验证，保留原设备包兼容。记录迁移历史只能作为来源证据写入审计，与目标本地已应用账本独立。
3. 首先迁移受信账号、CRM 客户、会话及消息。以 `app_state` 为客户事实，同步重建 `customers` 投影并保留客户 ID、人工字段锁、关系状态及原始事件。账号、模块、会话贯穿映射，外部消息键不得跨账号去重。ID 及自然键一致且内容完全相同才允许重放。发现同号异客、已有人工值冲突或账户归属不明时，保留原记录并暂停相关映射。D 的 `dedicated` 可映射到 `group-monitor`，仍须核对真实账号归属和每个目标的授权。C 没有相同用途列，需要单独确定角色。仅有别名、显示名或旧 `vip_only` 值不会产生授权。
4. 保留按 `account_id`、模块和会话绑定的业务采集游标。C 的 `ws_private_analysis_checkpoints.last_message_id` 必须能连接同一账号与同一私聊的耐久消息 ID，方可在将来私聊分析契约中用作恢复位置。当前先保存原值与映射结果。S4 `ws_capture_scans.ordinal`、授权世代、回执、Worker/AI 租约和本机退役会话属于运行状态，不能由历史 cursor 派生。迁移后这些权限保持冻结，下一次经过核验的授权使用新世代。
5. 对 C 的客户提醒按源事件去重；保留未证实的已读证据状态。对于 D，启用且可信的手机号规则可转成 S4 白名单。失效规则、JID/opaque 规则、命中审计、托管群无账号别名与其历史记录需要独立留存和审核，不能静默改成激活手机号、群目标或自动建档。测试覆盖授权撤销、交叉账号冲突、部分观察缺失不推断退群、重复导入、原子发布与回滚。待审数据或无法验证关联的断点不启动新任务。发布前再启用经过审查的候选并验证读取与恢复。

## 平台证据

C 的 `ws-group-read-receipts.cjs` 明确记录没有可信成员级平台适配器，真实同步返回 `RECEIPT_SYNC_DISABLED`。保留 `observed_at` 与平台 `read_at` 的差异、`delivered` 与 `read` 的差异，以及 `mock` 和未核验状态。C 的私聊分类允许缺少机器 JID 时使用存量 `direct` 声明，需要 S4 的可信采集来源约束才可作为自动分析依据。D 的 `ws_managed_groups` 没有 `account_id`，其别名与候选 JID 不具备账户归属证明。Windows 上 WhatsApp 身份、完整成员观测和真实已读适配均未在本轮演练验证。
