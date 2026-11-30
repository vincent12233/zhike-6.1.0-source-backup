# 前端业务审计与精简

基线为 `74ead45444c3bda9d662dd760739753b8e90f68c`，工作分支 `codex/business-convergence-v3`。核对了用户 V3 总纲和收敛指令、主入口 index.html、app.js 的 render 路由、脚本顺序、WS 双实例路由和状态、公开 window 对象、事件委托、Native Bridge、CSS url、服务静态白名单、安装必需列表以及测试引用。历史证据未修改。

## 分类和保留依据

| 分类 | 功能/文件组 | 实际调用和业务依据 |
| --- | --- | --- |
| A | `app.js` 的 customers/intake/segments/hot/groups/vip/tickets/registrations/deposits | index.html 主侧栏 data-view 经主 render 分发，记录和编辑统一客户、客户标签及业务表。VIP 页面管理客户标签，不能按 VIP 字样删除。 |
| A | `ws-workbench.js`, `ws-business-pages.js`, `ws-group-reading-ui.js` | mountWsWorkbench 分别创建 ordinary/group-monitor 实例。各自 workspaceRoute、workspaceStorageKey、账号及 view 集合独立。普通排除 group-monitor/groups/members，专用保留群目录/成员/监测并用客户中心入口。保存、读取、Native Bridge、事件委托均有真实调用。 |
| A | `ai-review-center-ui.js`, `gpt-assistant.js` 的客户分析、Provider 设置、审核、来源及失败恢复 | WS 的设置调用共享 GPT 模态框，客户抽屉通过 data-gpt-customer 进入分析。不能整文件删除。 |
| A | `operations-ui.js`, `operations-upgrade.js`, `business-enhancements.js`, `smart-import.js`, `customer-governance-ui.js` | 任务/阶段/业务去重与导入、数据治理的正常入口依赖。render/bind 与 host.state 真实读写。 |
| A/B | `business-rule-core.js`, `ticket-record-core.js`, `ws-workbench-core.js`, `ws-crm-sync-core.js`, `hot-chat-profile-core.js`, `customer-governance-core.js`, `operations-core.cjs` | UI 通过 window 导出调用，部分同源模块还由 Sidecar require。业务core精简归服务审计，不按浏览器 script 标签缺席判为死代码。 |
| B | `desktop-host.js`, `ws-scope.js`, `workspace-shell.js`, `scroll-coordinator.js` | 运行宿主、账号范围、工作区路由及原生绘制位置/滚动依赖。 |
| B | `v4-data-center.js`, `vendor/xlsx/xlsx.js` | 备份恢复、设备迁移入口、业务表格解析。vendor 的包导出含 ESM/CJS、编码扩展和格式库，不能只根据 index.html 的 script 标签删除其余依赖。 |
| C | `productivity.js`, `performance-enhancements.js`, `desktop-performance.js`, `accessibility-enhancements.js`, `customer-avatar.js`, `metrics-charts.js` | 客户工作快捷操作、性能、键盘及读屏、头像和真实统计辅助，存在事件/host 调用。 |
| C | `styles.css`, `v4.css`, `gpt-*.css`, `business-*.css`, `v41-ui.css`, `operations-*.css`, `ui-refresh.css`, `ws-workbench.css`, `design-system.css`, `horizon-atelier.css`, `global-6.css`, `home-6.css`, `scroll-system.css` | index.html 明确按序加载。历史命名层仍有当前选择器和覆盖职责，不适合在业务精简轮强行合并全套CSS。 |
| C/F | `phone-registry.js/css` | 独立号码/设备位置/接码渠道台账，有增删编辑/表格导入和已保存数据。源代码明确不写客户中心。作为有历史数据的有效台账暂保留，其与统一排除规则的关系仍需业务确认。 |
| C/F | `runtime-customizer.js` | 三个独立段。GPT 布局定制有有效配置保存/重置，需确认删除。动效偏好和业务 JSON 备份引导仍有效，应保留。 |
| D | 四个旧装饰资源 | 删除见下表。 |
| E/D | GPT 选择代码文件夹 | Native selectworkspace 固定 canceled=true，完整空壳删除见下表。 |
| F | GPT 通用助手、代码助手和布局修改 | 有模型请求和配置写入，属于超出客户分析的方向，但现有使用价值删除须用户确认。 |

前端函数声明做逐文件引用检查，未发现仅定义无引用的具名函数。没有据此机械删除任何模块。

## 已执行删除

| 功能 | 文件与调用链 | 原用途、删除理由和影响 | 数据/安全/确认 | 结果/验证 |
| --- | --- | --- | --- | --- |
| 旧首页和侧栏视觉资源 | `resources/app/assets/horizon-ridge-6.png`, `horizon-rock-6.png`, `horizon-topline-6.png`, `horizon-sidebar-shell-6.svg`；`server.mjs`静态列表；`scripts/build-winui-bundle.ps1`, `build-winui-installer.ps1`；`tests/static-assets-contract.test.cjs`, `release-gate-contract.test.cjs` | 全仓活动代码搜索只在静态白名单、打包必需列表和保留旧资源断言中命中。实际CSS图只用 atelier-dawn.svg 和 horizon-flow-6.png，index 使用 logo。运行配置仅接受颜色/密度/文本/菜单，不支持动态文件路径。删除文件、路由字面量、安装列表和 obsolete assertions，继续验证真实CSS图与missing-artwork反例。 | 不涉及数据库、用户设置、权限或历史数据。历史安装器和验收log保存。已获主agent确认无调用依赖后执行。 | 已执行。52 HTML资源和2 CSS图片契约通过、release-gate通过、packaging通过、隔离HTTP smoke通过。 |
| 无功能代码文件夹选择 | `resources/app/modules/gpt-assistant.js` 按钮及workspace click分支；`gpt-modern.css`, `v41-ui.css` 选择器；`scripts/delivery/s1-ws-visual.test.cjs` 无效控件枚举；`tests/css-cleanup-contract.test.cjs` 控件要求；Native `AiBridgeService.cs` 空返回由native审计agent同步删除 | 真实调用到 selectworkspace action 后始终返回 canceled=true, files=[]，用户点击无法执行任何选择。保留取消模型请求事件、客户分析、文件附件、Excel导入和Provider设置。 | 无用户业务数据、凭据或登录状态影响。删除空壳不需有效功能审批。 | 已执行。JS语法、CSS契约、GPT工作区契约、Provider健康契约、设置运行时和11项Provider异步竞态通过。 |

上述测试使用源码/隔离样本。本机无 pwsh，PowerShell分支动态运行由Windows CI执行，Linux契约测试只跑跨平台路径。清理提交为 `13c028e`。

## 待确认的具体删除方案

1. 通用聊天/代码助手。`gpt-assistant.js` 的 assistantMode 默认/general/code、模式选项、localStorage 恢复、modeLabel、request assistantMode；`AiBridgeService.cs` 的 code 提示分支。它们仍发出实际模型请求。用户确认后将入口收敛到客户运营分析，旧本机对话不主动删除，Provider配置、权限确认、客户抽屉快捷入口、请求取消、附件解析和客户分析保留。
2. GPT工作台布局自定义。`gpt-assistant.js` 的 context.workspaceConfig/menuRegistry、update_workspace_config plan过滤和执行分支；`runtime-customizer.js` 首个IIFE及配置变更事件；`AiBridgeService.cs` 管理prompt/schema中的 update_workspace_config/action fields。用户确认后整条移除；runtime-customizer 余下的动效偏好和备份引导可保留并重命名。现有 settings.runtimeCustomization 历史值不执行删除/迁移。相关契约按真实客户操作断言保留。
3. 群发与翻译目前仅面向已读一对一会话，创建计划后逐条确认并写审计。V3允许明确授权的沟通辅助，不能仅因“群发”字样判定未经授权自动营销。待业务确认收敛需求，当前保留完整授权链。

## 业务缺失和下一阶段

- 普通/专用独立界面已经存在。专用群目录、成员、进退监测、CRM入口和排除设置已有调用链，实际平台全量数据仍需验证。
- 最新候选已有自动群ID核验批次循环、事务回执和限频，旧分支三提交的目标已被覆盖。下一项检查新群出现后自动核验能否继续。
- 普通私聊保护、身份匹配与AI审核已有路径，生产无人值守仍FROZEN。
- 实际双账号长期运行、成员完整性、真实进退/重新进群、私聊历史补偿不能从UI和合成测试推断完成，需要获准平台验收。

用户已明确选择保留GPT通用聊天、代码助手和工作台布局自定义，并将三项继续列为待确认。
