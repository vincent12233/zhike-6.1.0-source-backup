# V3 S4 分支与实机验收

S4 从私有验证分支的 `aaffedfe205b1f8a504e282f67d87ccde2d0d82f` 开始，使用独立工作树。Linux Run 45346262321 通过。Windows Run 45346266421 通过构建、隔离原生测试、安装、启动和卸载，Actions 因存储配额拒绝安装包及诊断上传。 [Linux Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45346262321) · [Windows Run](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45346266421)

## 并行开发线

三个功能分支与 S3 都从 `3e8b74ff4052e6abf01278734f2b31195661968f` 分叉。下表的两列提交数分别为 S3 独有和对方独有。使用临时 SQLite 执行各自从共同基线的迁移门禁。

| 分支 | 完整 SHA | S3 与对方独有提交 | Schema | 独立迁移门禁 |
| --- | --- | ---: | ---: | --- |
| `feature/v101-claude-core` | `10dcc20790bcfe55bcaddbca7e3eb52753236ec8` | 31 / 192 | 035 | 通过 |
| `feature/ws-ai-crm-integration` | `a0a3d6b4ab732971671ebc0c97a99162b260ea69` | 31 / 4 | 028 | 通过 |
| `feature/zhike61-ws-completion` | `97a096ede44407023e1106028a65d0093becc13a` | 31 / 163 | 035 | 通过 |
| `codex/zhike61-v3-validation` | `aaffedfe205b1f8a504e282f67d87ccde2d0d82f` | 基线 | 026 | 已有 S3 CI |

| 能力 | S3 验证分支与其他开发线 |
| --- | --- |
| 授权世代 | S3 有原生路由、打开和观察器世代。采集 v1 投递仍缺少持久包授权与提交回执。Claude 线已有登录观测超时拒写，035 线另有 AI 授权预算和修订号。S4 在本链引入采集授权世代。 |
| AI 证据和 CRM 审核 | 共同迁移 024 已定义 AI 任务、证据、人工审核和 fencing，025 添加关联 ID。S3 CRM 回归验证引用证据、保护人工值及实时白名单。028 的私聊画像任务、身份降级和拒绝记录形态未合入。 |
| 群成员快照与已读回执 | S3 的专用 WS 已处理可信成员事件及在群关系。028 从原生增加带范围证明的成员快照与指定消息阅读证据。S4 测试必须单独核验 partial 不推断退群，当前平台未提供可信回执时保留 Unsupported。 |
| 身份冲突与台账 | 共同 021 提供 CRM 冲突台账，S3 使用可信 JID、排除名单和人工关联。028 增加专门的私聊身份链接，035 两条线增加身份冲突模块。登录绑定要求同一账号的可信平台身份，禁止以可见名称替代。 |
| Worker fencing | 共同基础的 Worker 租约、fencing token 和 SQLite 协调器仍覆盖。S4 原生采集直接到 Sidecar，Worker 的生产消费者继续冻结。 |

同编号历史分歧包括 026 的三个 checksum，027 的两种现存迁移以及 028 的两种现存迁移。跨链审计按预期以非零结束。S4 的后续版本沿 S3 自己的清单连续追加，所有历史登记保留。其他开发线须另行设计迁移映射并验证历史库，在此阶段没有合并。

## 独立 Windows 实机清单

使用隔离的 Windows x64 环境、Evergreen WebView2 Runtime、授权测试 WhatsApp 账号、测试群与测试 CRM。先记录测试包来源 SHA、Run ID、签名和 SHA-256，再记录每个动作结果。二维码及身份凭证不得进入诊断报告。

| 动作 | 核对项 | 状态 |
| --- | --- | --- |
| 普通 WS 和专用 WS 分别扫码 | 各自窗口完成官方登录，两个角色行和运行状态分别显示 | NotTested |
| 同账号复用 | 平台提供可信的稳定自身份，配对两个独立控件，只扫码一次；观察 WhatsApp 是否要求接管窗口 | NotTested |
| 不同账号与快速切换 | WebView2 Profile、Cookie、任务、授权和对话互不串用；快速切换时迟到结果不改变所选账号 | NotTested |
| 应用强制关闭、重启和连接恢复 | 重新打开后核对 Profile 登录状态、采集范围以及未提交包的去重和可恢复状态 | NotTested |
| 权限撤销、重新授权、账号退出 | 暂停对应授权，重授后旧包不写；分别记录两个独立控件关闭以及共享 Profile 官方登出的影响 | NotTested |
| 普通 WS 私聊与未读 | 用户显式打开已授权私聊，保存可见正文，核对一个未读会话和群聊均未被后台打开；核对 CRM 冲突停在审核前 | NotTested |
| 专用 WS 群识别与成员 | 使用可信群 JID，绑定别名；以不完整名单测试不误判离开，再使用可靠进出事件验证关系、名单排除和幂等建档 | NotTested |
| 已读回执 | 在官方界面检查指定测试消息能否读到可靠阅读证据，缺乏可信来源时记录 Unsupported | NotTested |
| Checkpoint 故障恢复 | 在测试包已入队、SQLite 未提交和提交后回执丢失三个时间窗口断开或关机；核对行数、记录归属、可见状态和恢复水位 | NotTested |
