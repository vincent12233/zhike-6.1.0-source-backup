# V9 专用 WS 与客户主档架构审查

产品决策来自 2026-11-26 的 V9.0 指令和用户对空目录首次识别的说明。本轮审查起点为 S5 开发提交 `73d5c4b0508a8eb4fd1c80494ef02cbf308b8d16`。V9 是产品目标版本，先用隔离测试频道验证核心业务。以下状态注明适用版本和环境。

## 阶段 0 · 业务边界与数据流

客户只维护一份正式主档。专用 WS 在当前已授权的 WhatsApp 会话中识别群组。即使本机目录为空，也要能够核实首个新群。群名、头像和未读数供显示，群身份须有平台标识及当前账号的来源证据。目录用于记录核实结果和恢复操作。绑定监测需操作员选择已经核实的目标。群组排除通讯录适用于建档及客户群状态更新。

下图是目标业务流程。实线表示业务先后，具体接入与验收状态见下表。

```mermaid
flowchart TD
  D["专用 WS 当前授权账号"] --> G["实时群证据与稳定群标识"]
  G --> I["按账号保存核实结果"]
  I --> T["操作员选群并授权成员监测"]
  T --> E["授权群的成员观测或明确进退事件"]
  E --> V{"排除名单及可靠成员身份核验"}
  V -->|排除| X["仅保留允许的监测审计"]
  V -->|冲突或证据不足| R["人工核实"]
  V -->|可靠| C["以内部客户 ID 查重并首次建档或关联"]
  C --> M["客户群关系、事件历史与整体在群状态"]
  C --> CRM["统一 CRM 主档"]
  M --> CRM
  O["普通 WS 授权的一对一聊天"] --> P["保存消息证据、来源账号和会话"]
  P --> AI["分析候选、字段依据和身份核验"]
  AI -->|未关联| Q["待关联客户池"]
  AI -->|关联已有客户| H["审核允许补齐的空字段"]
  H --> CRM
```

| V9 业务 | 已有实际入口或写入位置 | 本轮起点的差距及通过条件 |
| --- | --- | --- |
| 专用登录、实时发现、授权 | 宿主 `HandleCollectorActionAsync`、`ProjectGroupDiscoveryRows`、`GroupIndexRepository.applyCapture`、`wsEnableVerifiedGroupTargets` | 截图证实登录账号能显示群列表。真实核实曾在第一个群前停止。需从空目录取得可信群标识并单独启用一个授权群。旧界面 `groupMonitorDiscoveredGroups` 混合已保存目录与当次发现，容易让人把旧候选当成现场发现。 |
| 成员采集、群人数与发言权限 | 群目标授权世代、原生 `groupMonitorCurrentIdentity`、成员观测事件、`ws-group-member-query.cjs` | 可见成员覆盖为 Partial。记录来源、观测时间及可读取的权限。未知人数与发言权限应显示未知。需以首见成员、已离开的成员及同名群复核。 |
| 建档、身份冲突、进退与统计 | `server.mjs` 的成员事件处理、`wsPersistCustomerGroupMembershipLedger`、`customer_group_memberships`、`app_state` 及其客户投影 | S5 起点的隔离模式会返回 `qa-crm-disabled`。已入成员事件库不能证明已建档。应先在测试库验证排除、首见、跨群同人、退出后再加入、乱序及身份冲突。首次发现与真实进群分开记录。 |
| 群消息、群发与已读 | 已有群管理模型与 `ws-group-mock-transport.js`。原生发送另有独立操作保护 | 测试传输记录不能记作平台发送成功。群消息需与私聊分析队列隔离。真实群发需要发送范围、发言权限、预览、人工确认和平台结果。网页逐成员已读回执当前 Unsupported。 |
| 普通 WS、客户关联、AI 及跟进 | `WsCollectionCapability` 限定可见私聊采集，`ws-workbench.js`、AI 队列、审核与 CRM 更新已有不同入口 | 未关联聊天保留待处理。只补已有主档的允许空字段。验证消息原文、身份、证据、审核和人工锁均贯通后才算完成。未打开私聊的完整历史 Unsupported。 |
| 日常启动、任务、恢复与维护 | WinUI 调用 `LocalServiceManager.StartAsync` 启动随包 Sidecar。独立会话池、Worker 控制器、采集回执和 SQLite 事务处理为现有恢复基础 | 应从安装后的桌面入口完成。真实账号重启持久化、双账号并行收发、上传文件时不得抢焦点以及长时间运行仍需目标 Windows 证据。 |

代码核查入口：[WebView2 宿主](../../desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs) · [本地服务](../../resources/app/server.mjs) · [工作台](../../resources/app/modules/ws-workbench.js) · [群目录](../../resources/app/modules/ws-group-index.cjs) · [采集事务](../../resources/app/modules/ws-capture-ingress.cjs) · [普通与专用能力](../../desktop/src/Zhike.Desktop/Services/WsCollectionCapability.cs) · [原验收矩阵](../release/acceptance-matrix.md)

## 阶段 1 · 已定位的故障

用户的实际报告显示确认列表耗时 7063 毫秒，候选访问尚未尝试，稳定群标识、首次保存及监测均为零。此前六行抽样的行级与嵌套标识数均为零。样本不能证明账号没有群组。停止原因来自网页适配器的 `switching-filter/render-not-attested`，当次故障发生在成员采集和 SQLite 写入之前。

开发分支的 Chromium 合成回归重现两条相同停止路径。其一，有群筛选工具栏时，读取搜索框可见中文提示的路径遗漏编辑框所属的 DIV。其二，邻行虚拟重绘导致连续采样一直等待所有行对象稳定。相应修复位于 `70ac30b` 和 `54d71c0`，在原账号与会话范围内重新确认受控搜索与列表归属，点击前核对目标行，打开后用独立群证据核实 JID。身份不明确时留在待核实。两种布局都可能导致同一停止码，实际设备命中的具体布局仍待复测。用户设备上旧尝试为 Failed，新候选的真实识别、绑定和成员监测为 NotTested。[生产适配器与 Chromium 实例](../../desktop/tests/WsGroupDirectoryBrowserTests.cjs) · [实机入口与证据](v3-s5-windows-acceptance.md)

## 阶段 2 · 桌面架构选型

本轮选择 **A，保留 WinUI 3、WebView2 和应用自动托管的 Node Sidecar**。已有现场故障可以在列表取证边界重现。更换 UI 渲染库或数据库写入语言不能给页面补充群标识。继续在业务边界内分离模块，保留对真实故障的可观察性。

| 方案 | 浏览器兼容、账号与并行 | 服务、资源、维护与迁移 |
| --- | --- | --- |
| A · 现有 WinUI 3、WebView2、Sidecar | 软件内嵌扫码，按账号和用途创建 Profile、前台与采集控件。实际登录页可见。仍需双账号真实桌面验收。 | 沿用认证回环、Named Pipe Worker、单一 SQLite 写入者、现有安装升级与备份。可独立更新适配器和验证契约。已有资源样本见下。 |
| B · WinUI 3、WebView2、React/TypeScript、.NET 服务 | 同一浏览器内核，真实平台识别限制仍存在。若逐步采用 TS，先覆盖适配器协议与空值语义。 | 可在受控 API 下替换单个服务。全面迁移要重验 SQLite 事务、迁移 checksum、AI 与 CRM 审核、异常恢复和客户端兼容；尚无 B 的可比数据。 |
| C · WPF、CEF、.NET | 另一个嵌入宿主，需合法重新扫码验证兼容性、独立缓存、撤销、焦点和后台寿命。 | 新增 Chromium 随包分发与安全更新职责，重做 WinUI 输入、窗口与安装测试。CPU、RSS、稳定性尚无同工作负载实测。 |
| D · A 加可选商务官方适配器 | 仅为有资格的商务号码启用单独适配器。分别保存提供方、号码范围和群标识，禁止猜测与网页 JID 的映射。 | 可用官方 webhook 减少页面访问；涉及商务资质、权限、外部回调与计费。当前为提案，现有扫码流程继续保留。 |

**本机服务分工。** WinUI 管理应用生命周期、DPAPI、账号 Profile、页面授权和焦点。Worker 处理可取消、可重试的后台任务，任务键绑定账号、用途、授权世代和工作类型。采集事件通过受控接口提交，Sidecar 在一个事务里验证操作范围并提交业务数据、回执和进度。正式数据继续由一个写入者持有。CRM/群关系/审计适合先从 `server.mjs` 拆为同进程事务模块。若迁到 .NET，应先离线回放相同合成事件，对照客户 ID、关系、来源时间与审计，验证备份恢复后切单一写入者。避免双写两个主档。AI 作业保留独立租约与结果审核。历史迁移清单按谱系校验，新结构前向追加，恢复使用升级前一致性备份。[SQLite 谱系和回退演练](v3-s5-migration-lineages.md) · [本机进程启动](../../desktop/src/Zhike.Desktop/Services/LocalServiceManager.cs) · [Worker 通信](../../desktop/src/Zhike.Desktop/Services/WorkerIpcProtocol.cs)

**浏览器和焦点。** 宿主 `IsGroupIdentityVerificationContext` 和 `OwnsGroupFilterScope` 校验专用账号、会话、页面及授权。独立控件收起后会驻留在不可交互的采集宿主，实机需验证普通窗口输入、光标和文件发送全过程；遇见人工接管、页面归属改变、不可见页面不再提供可靠证据时停止该项任务。此行为是待检查的焦点边界，不能借隐藏新窗口、身份伪装、复制 Cookie 或读取私有存储强行采集。首选明确、可见的用户授权和平台支持的能力。若某布局确实只能在交互页操作，提供专用页前台或操作员空闲时的显式核实，禁止切走普通 WS 当前聊天。[会话池](../../desktop/src/Zhike.Desktop/Services/WsWebViewSessionPool.cs) · [Profile 隔离](../../desktop/src/Zhike.Desktop/Services/WebViewProfileService.cs)

**资源样本。** 本轮对 `73d5c4b` 执行 `node scripts/development/run-performance-baseline.cjs 15`。Linux x64、4 个逻辑 CPU、Node 24.22.3、Schema 030，临时库内加入 4 个合成账号和 10,000 个客户。冷启动到健康 177.40 ms，恢复到健康 211.66 ms 且成功回读，15.09 秒观察期 CPU 时间 240 ms，进程寿命峰值 RSS 94,080 KiB。不同工作负载的历史 Windows 样本仅有桌面主壳，工作集峰值 1,049,247,744 B，未激活 WS 控件。真实双账号长时 WebView2 CPU、内存、前台响应及文件发送耗时仍为 NotTested。验收时按单账号、双账号、持续 60 分钟采样，保留掉线恢复及前台输入延迟。[本轮原始数据](evidence/v9-schema030-feasibility.json) · [既有 Windows 测量范围](../superpowers/reports/s3-performance-final.md)

### 官方平台能力与账号适用范围

2026-11-26 直接读取 Meta 的 Groups API 概览、入门、群管理和群消息参考。官方概览要求 Official Business Account，列出每群最多 8 名参与者，并明确 WhatsApp Business app 号码及部分多方案号码不适用。官方接口按业务号码查询活跃群，返回群 ID、名称和创建时间，支持分页。需在 Cloud API 使用符合资格的号码，具备 `whatsapp_business_messaging` 权限，并配置应用订阅和 webhook。已扫码的个人网页版或 Business app 不因此获得该接口。此项目未提供符合资格的测试号码和官方适配器凭据，当前接入状态 Blocked。[官方 Groups API](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups) · [入门与权限](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/get-started) · [群组查询](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/reference#get-active-groups)

符合资格的集成可通过邀请使成员加入，并接收成员更新、群消息和相关状态 webhook。官方文档说明群消息按条计费。真实发送须单独确认收件群、发言权限、用户授权、费用和发送结果。网页没有可信完整成员或逐成员阅读证据时显示 Partial 或 Unsupported。MVP 仍以扫码账号所能合法取得的群与成员为范围。用户的现有群是否属于官方商务号码可管理的集合保持 Unknown。[群消息参考](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/groups-messaging) · [资格与费用](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups)

## 后续阶段与真实验收

以下为 V9 审查起点的阶段交接，后续代码与交付另按完整提交号记录。

| 阶段 | 已有验证点 | 剩余验收 |
| --- | --- | --- |
| 0 / 1 / 2 架构、故障、可行性 | 架构与平台资料已核对。真实失败阶段已记录。两种布局可在 Chromium 重现，隔离本地服务已跑通启动、读写、重启。 | 用修复候选确认设备能取得一个群的稳定标识。 |
| 3 / 4 主档模型与群核实 | 现有内部客户 ID、群证据索引与成员关系。空库可在合成页面从首个群身份建立目录。 | 给不同账号、同名群、改名、无本机目录与缓存过期分别录证。 |
| 5 / 6 成员、首次建档与进退 | 原生证据、账号/授权世代、去重与观测账本已有入口。 | 隔离测试库建档、同人多群、仅退出一个群、部分名单缺员、撤销授权后迟到事件及重启回放。 |
| 7 群发 | Mock 传输和审计已有基础。 | 正式发送通道、账号对应权限和真实授权未验收。当前不启用。 |
| 8 / 9 普通 WS、AI 补充 | 私聊可见数据、审核和资料维护有现成路径。 | 以测试客户验证未关联池、证据归属、人工值保护、重放去重；无依据字段保持空。 |
| 10 / 11 并行与工作台 | 独立用途、账户及会话；空目录可进入群组核实。 | 真实聊天输入/发送文件中并发采集，复用既有 CRM 客户页，验收导航、断网、撤销及重开。 |
| 12 / 13 / 14 回归、实机、交付 | 已有 Linux、Windows 与隔离安装 CI，旧基线有私有更新频道。 | 将最新候选的测试、人工实机结果、安装包哈希、完整 bundle 和回滚步骤绑定同一提交。 |

实机录证使用两只独立授权账号、两个测试群和合成客户。先取一个群的当前标识并只授权这一个群，再记录首见成员、排除联系人、多群复用同一客户以及明确进退事件。随后在普通 WS 输入和发送已授权的测试消息，核对聊天过程中后台采集、私聊资料审核及 CRM 关联。退出和重启后对照授权、客户主键及最后已提交进度。只保存版本、计数、脱敏原因、授权范围和时间，真实姓名、号码、凭据和聊天内容保持在测试设备。[S5 真机验收步骤](v3-s5-windows-acceptance.md)
