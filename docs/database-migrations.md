# SQLite 迁移登记与分支集成门禁

版本化 SQL 位于 `resources/app/migrations`。该目录的 [manifest.json](../resources/app/migrations/manifest.json) 是当前分支的迁移登记表，逐项记录版本、文件和 SHA-256。哈希与 [迁移 runner](../resources/app/migration-runner.cjs) 一致。仅将 CRLF/CR 规范化为 LF，末尾换行仍属于内容。已应用版本的原始记录保留在 `schema_migrations`，生效版本另记录在 SQLite 的 `PRAGMA user_version`。S3 验证提交最高为 026，生产 `main` 的核查版本为 025。

S4 沿 S3 的历史登记追加 [027-ws-capture-receipts.sql](../resources/app/migrations/027-ws-capture-receipts.sql)。该版本使用本地授权世代、扫描序号、会话撤销记录和逐包回执保护采集。新建、026 升级、重复启动、备份恢复和实际降级拒绝均通过临时 SQLite 门禁。

设备迁移包保留 026 的业务格式。读取 S4 SQLite 时核对已应用的 027 checksum 和新增列及表边界。授权、已退役会话、扫描、回执及目标授权世代保留在来源设备。恢复到 027 时重新建立独立运行状态。设备转移测试同时验证业务记录保留、旧授权不迁移和目标世代重置。

V3 S5 沿 027 追加 [028-ws-group-index.sql](../resources/app/migrations/028-ws-group-index.sql)。新表记录专用采集会话提交的群组身份、已观察名称及历史、显示别名和范围证据。已有目录记录继续保留，等待实际采集核实身份。026 设备迁移包继续携带目录业务记录。本机核实记录和显示别名保留在来源设备。028 读取路径同时校验 027 和 028 的登记哈希。此处的 028 属于 V3 S5 登记，表中的其他 028 分支使用各自的历史。

V3 S5 的 [029-ws-opened-group-evidence.sql](../resources/app/migrations/029-ws-opened-group-evidence.sql) 保留群组索引数据及外键，并登记两种已打开群组的机器证据。仅凭已显示消息核实群 JID 时只记录标识。手动批量还可记录与目标行及新页头一致的显示名。设备迁移包仍为 026，读取来源 029 时核对 027 至 029 的登记哈希。下表其他功能分支的 029 属于各自的迁移历史。

## 分支盘点

以下是 2026-11-24 任务中用 Git 只读获取的远端分支尖端。引用取至临时裸仓库，原有开发检出、分支及远端保持原样。表中的 schema 指代码声明或历史启动代码的上限。在数据库验证表中另列实际启动结果。

| 远端分支 | Commit | Schema | 登记 |
| --- | --- | ---: | --- |
| `main` | `2bf417e8ae4ebd6ed601c29e6e5fbd93b8e32fcf` | 025 | A |
| `claude/peaceful-dirac-m7bg1u` | `492faf20387b1fbee2bb8721fc1280c8a276b0cd` | 025 | A |
| `codex/restore-independent-ws-collection` | `b4c746bbef97ad4bf4aad7df6f8848d05fc06361` | 025 | A |
| `codex/ws-windows-installer` | `2a581e75e769def5826eda4f1e7a7b8ae27f8028` | 026 | B |
| `feature/ws-ai-crm-integration` | `a0a3d6b4ab732971671ebc0c97a99162b260ea69` | 028 | C |
| `feature/v101-claude-core` | `10dcc20790bcfe55bcaddbca7e3eb52753236ec8` | 035 | D |
| `feature/v101-gpt-ui` | `97a096ede44407023e1106028a65d0093becc13a` | 035 | D |
| `feature/zhike61-ws-completion` | `97a096ede44407023e1106028a65d0093becc13a` | 035 | D，与上行同一 Commit |
| `claude/fervent-goldberg-cps40b` | `ee85a85d55d6e9bf3f89bda01cd6d40038293f49` | 035 | D |
| `codex/6.0-horizon-20261114` | `6c03d7460c4139f36795edb4f868e6b2a4c8239f` | 013 | 旧版 `server.mjs` 内联迁移 |
| `codex/6.0.1-horizon-home-20261114` | `f4af112e8d186a60127de74f9181a474d5208143` | 013 | 旧版 `server.mjs` 内联迁移 |
| `feature/ws-workbench-hardening-4.2.1` | `8dac93a0941d32d415144f69924f5a655f320089` | 006 | 旧版 `server.mjs` 内联迁移 |

| 登记 | SQL 文件数 | Manifest SHA-256 |
| --- | ---: | --- |
| A | 22 | `206cf5eb70ab31eb81d46341eeb141fa6cb6e2579cf5eb50f22334780025a5d5` |
| B | 23 | `ba977f0e9f84870c9b7cf0be05e65332c3323808aabe9a1f4555e0e9f48014ac` |
| C | 25 | `43e1670f9bce30048664722ddee24fdb2748ec80794208d3f1e3c06d8d69955d` |
| D | 32 | `407a3f35d7658ffab28bccf7ccb3b54ddf14cd5ceb1e5f0f6882497ede5f3616` |

A 至 D 的 004–025 文件与哈希一致。已验证全部 9 个版本化远端分支没有漏登记 SQL、编号缺口或清单哈希不匹配。基础设施工作起点 `e2d75297106142c1e0269f480a6ca9a74efa83e8` 与 B 的迁移登记一致。原有开发检出停留在 `work` 的 `3e8b74ff4052e6abf01278734f2b31195661968f`，提交登记为 A。开始核查时其工作树含 93 项已跟踪变更和 4 项未跟踪文件，工作树登记为 B。

### 026–035 分歧

| 登记 | SQL 文件 | SHA-256 |
| --- | --- | --- |
| B | `026-ws-account-purpose.sql` | `b22e19c09a52e13f2e31a649f6a67884432cdf95a1f889b935fe959ba3cbb7fb` |
| C | `026-ws-group-member-provisioning.sql` | `6c1dca3f7934dc0baacadc71229f046f3d0fd5bff117331833026a9d063e2fa2` |
| C | `027-ws-group-read-receipts.sql` | `9d83fca9f7670b903b3c7fda77297e02f206e2c4ec59be25c55222b8112048af` |
| C | `028-ws-private-profile-pipeline.sql` | `319e0113a3611c03505236a3a96b476e5bb3a82b267eb5fed6f03e41572097b4` |
| D | `026-ws-contact-exclusion.sql` | `c2b2d788f1ef3e2dbd91cab882c00c1f822769eccb1512efb5af6cba5458d20b` |
| D | `027-ws-exclusion-hit-retention.sql` | `3532abd29127d9c0423bd732e8528f3ddc75dddc47c7f817888f29dc6daa04da` |
| D | `028-ws-account-workspace-mode.sql` | `de11272a832363dcc34a739d29fb772f2de1bc758a518a1a1ecf9de41f70d934` |
| D | `029-ws-group-drafts.sql` | `e81586a81047e07e811dd5d1786ef699cb890eebaf6195feee8cc6ae3b776d66` |
| D | `030-ws-ai-authorization-budget.sql` | `eb3dacf2b6c559c0f4c396b91b8e8005c9aea1df0544b3308f4d335ee2d62b00` |
| D | `031-workspace-restore-audit.sql` | `85d453aafa711f2495b62c5d99ce18bc478863c6b3c0013489263b611ada793c` |
| D | `032-ws-contact-directory.sql` | `72c97586b7d3e8b869001c433f8b4029fe66117afa78de201240ecf04a3c8fca` |
| D | `033-ws-open-unread-groups.sql` | `dcf6ab7a3eaecb049392fb53598543e0ba19f1c1719af2a2c809e89899dc4c69` |
| D | `034-ws-group-channel-config.sql` | `e9a4f49ae4ab2b7b5ec625200e52c5c005a69660e0b39bc6ac8a438c2e16507e` |
| D | `035-ws-managed-groups.sql` | `a5e0d2df0a531a1c8c45d1aa15bf32642e6b4a0423c5b77533b0380ef89a937e` |

- **跨分支数据库集成 · Blocked。** B、C 与 D 使用三个不同的 026。C 与 D 的 027、028 也冲突。实测分支集成检查拒绝 026→028、028→035。合并这些分支前，先决定统一的后续迁移路径与数据所有权，保留三套历史来源并分别验证。已经写入数据库的版本和校验和属于历史证据，禁止用改记录、手动降 `user_version` 或覆盖 SQL 绕过迁移门禁。
- **账号角色与白名单。** B 使用 `ws_accounts.purpose` 的 `ordinary` / `group-monitor` 和共享 `ws_group_exclusions`。D 使用 `workspace_mode` 的 `ordinary` / `dedicated`、`ws_contact_exclusions` 和排除命中留存。集成前须确定一个角色值来源，并验证现有白名单和命中历史的转换。
- **CRM 身份与群证据。** C 在 026 加入成员身份来源和信任、群成员快照、建档设置及 CRM 提醒，在 027 增加群阅读证据，在 028 增加私聊身份链接、分析断点和拒绝记录。D 追加群渠道、托管群、通讯录和草稿。共同的 CRM 客户唯一约束仍由 021 提供，群成员关系由 022 提供。不同分支的新增读写契约须按业务来源验证，尤其保留人工字段锁定。
- **AI 任务和授权。** 四种登记都包含 `ai_jobs` 及 024 的队列租约、`worker_owner_id`、`fencing_token`，025 添加 `correlation_id`。D 的 030 另外维护 AI 授权的 `revision`、`runtime_id`、撤销状态、预算尝试与审计。队列字段、会话授权和 AI 授权各有写入边界。SQLite 结构存在不证明旧授权世代被拒绝或 Worker fencing 在运行中有效，须运行隔离 IPC、fencing、授权撤销和人工审核回归。

## 数据库验证

全部实测均使用临时 SQLite。表、索引计数排除 `sqlite_*` 对象，包含迁移登记表。每套新建库的 `foreign_key_check` 均返回零异常。升级矩阵采用同一版 runner 对各分支的登记执行检查，随后从实际分支代码启动隔离 sidecar，通过本地 `/api/health` 核实版本。

| 登记 | 表 / 显式索引 | 冷启动 | 025 升级后启动 | 025 备份恢复、重复启动、降级拒绝 |
| --- | --- | --- | --- | --- |
| A | 43 / 80 | Passed | 同版本 | NotTested |
| B | 44 / 80 | Passed | Passed | Passed |
| C | 50 / 87 | Passed | Passed | Passed |
| D | 57 / 94 | Passed | Passed | Passed |

D 的两个不同 commit 都通过启动验证。同一 commit 的 `feature/zhike61-ws-completion` 共享证据。其他仅登记一致的远端分支及三个内联迁移旧分支未启动。Schema 026 设备迁移包只覆盖审核的业务数据，冻结恢复不启用 Worker 或外部会话。未来的业务库备份转接须验证原始备份与恢复后状态，保留审批记录。

## 集成前执行

在候选检出中运行。使用已获取的目标分支 commit 作为基线。CI 失败时保留错误与源 SHA。

```bash
node scripts/cloud/check-migrations.cjs --base <目标分支-SHA>
node --test tests/cloud-migration-gate.test.cjs
node --test scripts/stage5/migration-drill.test.cjs scripts/stage51/checksum-compatibility.test.cjs scripts/stage1/migration-runner-fresh-atomic.test.cjs
```

检查器复用生产迁移 runner，要求候选保留此基线的历史文件及 checksum，新增版本必须连续。新建与升级共用临时目录，核对 schema、已应用登记、完整性与外键、重复执行、未来版本拒绝。有新迁移时，用实际迁移前备份恢复到独立临时库，并让旧 runner 拒绝升级后的库。没有新迁移时，实际备份恢复和旧版本降级用例显示 `NotTested`，可另跑上文演练。测试覆盖历史迁移改写、重复建表及访问额外 SQLite 文件的拒绝。列、表或索引冲突以真实 SQLite 执行结果和新建/升级差异为依据。

可用以下命令直接比较任意已获取的版本化分支，`--audit` 会输出每条 migration 的编号、文件名和 checksum。存在同编号冲突时返回非零。用 `--candidate` 检查另一个 Git 引用的 SQL，无需切换工作区。

```bash
node scripts/cloud/check-migrations.cjs --audit <ref-a> --audit <ref-b>
node scripts/cloud/check-migrations.cjs --base <ref-a> --candidate <ref-b>
```

发现冲突时暂停集成。为每条来源链保留已应用清单，设计向前兼容的转换、新版本号及恢复材料，验证带合成历史记录的升级、冲突、重复执行和恢复后再交付。生产库的启用、备份及回滚另行审批。
