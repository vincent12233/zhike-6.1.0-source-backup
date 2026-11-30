# 普通 WS 可见私聊持续增量

本轮接续用户 V3.0 总纲第九章及第二十四章，基线为 `ff85a68dbeea7dd5ee96fed893fdcda3d2ad8dc2`，开发分支为 `codex/ordinary-private-capture`。生产入口继续 FROZEN。GPT 通用聊天、代码助手及工作台布局自定义按用户决定保留，仍列为待确认项。

## 本轮范围

普通 WS 已有已渲染聊天列表同步，以及用户手动触发的当前可见消息采集。本轮沿用现有授权、持久队列和 `direct-visible` 回执，增加用户主动开启和暂停的当前私聊持续采集。运行范围限定在隔离 QA 客户工作区、当前已打开并能核实稳定身份与已读状态的普通私聊。

原生既有心跳负责调度。采集范围绑定账号、会话标识、页面导航及授权世代，切换或失效后停止。页面清楚区分等待保存与已确认写入。消息以稳定标识去重，后续可见窗口缩小时保留先前合法保存的原文。AI 的可用证据继续限定为当前授权下完整提交的可见快照。

本轮同时处理私聊快照与专用 WS 建档先后顺序造成的待关联遗漏。快照完整提交后，只为该会话重新核验可靠身份与已有客户关系，既有排除项、身份冲突及授权校验继续生效。

## 仍未覆盖的范围

- 未打开私聊、自动滚动历史、完整聊天历史及后台正文采集仍未开放，`AutomaticHistory=false`。
- 缺少可信会话身份或已读证据的页面停止采集，并提示实际限制。
- 真实 WhatsApp Web／Business 布局、真实账号登录和长期运行需在授权测试身份下另行验收。
- 生产 AI 消费者、主分支、已验证 QA 更新渠道及正式发布保持原有门禁。

## 已验证的服务边界

`node tests/ws-capture-ingress-v2.test.cjs` 为 67/67 通过，0 跳过。新增覆盖持续快照窗口变化、重复回执、重启后旧运行授权失效、累计原文保留、AI 可见证据范围、建档先于快照完成、跨账号、身份冲突、排除名单、人工关联保护，以及原文／回执／客户关联同事务回滚后重试。

服务修复提交为 `d8e392c`。快照完整提交不代表完整历史。相同消息标识下的冲突原文不会覆盖已有原文，冲突快照不获得 AI 来源证明。QA 重启保留数据，但未完成的旧运行快照需要重新授权采集。

## 原生与界面验证

以下命令使用 `source scripts/cloud/env.sh` 加载工具，在临时合成数据中运行。

| 命令 | 实际结果与范围 |
| --- | --- |
| `node scripts/run-tests.cjs ws` | 最终 189/189 通过。首轮发现既有展示测试缺少新增暂停接口的宿主依赖，补齐并增加隐藏时暂停的行为断言后完整重跑通过 |
| `dotnet run --project desktop/tests/WsVisibleIncrementalCaptureRuntime/WsVisibleIncrementalCaptureRuntime.csproj -c Release` | 通过，链接实际原生 partial，覆盖 14 个宿主场景以及回执状态。包括启动等待中暂停、仅当前私聊 scope 撤权、待回执期间身份校验、迟到回执及终态失败 |
| `node desktop/tests/WsVisibleCaptureQueueRuntimeTests.cjs` | 5 项通过，编译实际队列交接方法。覆盖回执早于持久化调用返回、等待授权时失主、持久化期间失主、保存失败及手动采集兼容 |
| `node --test desktop/tests/WsVisibleIncrementalCaptureBrowserTests.cjs` | 最终 5/5 通过。覆盖新增消息／预览／在线状态不误停、明确已读证据、瞬时身份或未读变化、文档节点替换、同批次移除恢复、其他会话未读隔离及互相矛盾的 aria/title 未读证据 |
| `node desktop/tests/WsPresentationRuntimeTests.cjs` | 生产和 QA 各 36 项通过，隐藏当前页面会在 QA 停止持续采集 |
| `node tests/ws-independent-collector-runtime.test.cjs` | 43/43 通过，包含启动、暂停、切号、在途取消、迟到回包与原有后台列表边界 |
| `node scripts/run-tests.cjs stage55b` | 修复后 3/3 通过。首轮 Linux CI 发现切号暂停等待推迟了旧账号摘要清空；恢复首个等待前清空和取消 AI，保留原同步断言，并新增暂停尚未完成时的账号隔离回归 |
| `node --test --test-name-pattern='Current private incremental\|Cold ordinary chat' tests/cloud-browser-workflows.test.cjs` | 2/2 通过。生产页面事件验证完整回执后显示冷会话、旧状态和回执不复活、连续切号只采用最新选择、离页暂停及普通／专用隔离 |
| `node scripts/cloud/check-migrations.cjs --base ff85a68dbeea7dd5ee96fed893fdcda3d2ad8dc2` | 新库、升级、重复运行及未来版本拒绝通过。Schema 仍为 30，无迁移变更；本命令未执行备份恢复和实际降级 |

队列测试另外在临时生成源码中故意把预留待回执状态移至持久化之后，能按预期失败，证明能够捕获提前回执竞态。原生浏览器测试执行生产采集函数，并拦截外部网络，不使用真实登录资料。

新增检查已进入默认 WS、Linux 浏览器及 Windows 验证。Windows 工作流在生产安装包验证和产物收集完成之后独立编译 QA 配置，输出位于 `work/qa-compile/`，不打包或上传 QA 版本。CI 结果以对应提交的工作流记录为准，真实 Windows WhatsApp 操作仍需独立验收。

持续采集功能及行为测试提交为 `11bdf44`，默认 CI 接入提交为 `28f7ae3`。独立审查发现的启动／暂停竞态、入队前后回执竞态、隔离失败后永久等待、页面瞬时切换及明确未读冲突均已修复。生产门禁和历史迁移未变。
