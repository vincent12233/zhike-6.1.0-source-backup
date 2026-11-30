# 构建、脚本、测试与交付审计

基线为 `74ead45444c3bda9d662dd760739753b8e90f68c`，工作分支为 `codex/business-convergence-v3`。本次只检查版本化源码和临时测试数据。操作前工作树干净。未调用任何发布、QA promote、真实账号或客户库入口。

## 分类与保留依据

| 类别 | 范围 | 真实调用及业务依据 | 处理 |
| --- | --- | --- | --- |
| A/B | `scripts/run-tests.cjs`、`tests/ws-*`、客户/AI/设备迁移回归 | run-tests 的 ws/all/stage 分组按业务路径运行，各测试直接调用 Sidecar、模块或生产代码提取/链接。保护专用建档、普通私聊匹配、CRM和AI审核 | 保留有效用例。禁止按历史阶段名称删测试 |
| B | `scripts/cloud/{setup,env,doctor,check-quick,check-ci}.sh` | Linux workflow 调用 setup/check-ci，check-ci 依次调用安全扫描、迁移、业务和浏览器回归。setup 以摘要验证SDK和静态工具 | 保留。本机已实际 setup 成功 |
| B | `scripts/cloud/{check-migrations,audit-ws-migration-lineages,write-sbom}.cjs`、迁移门禁和NuGet锁文件 | 检查不可变历史迁移、各谱系与包依赖。Windows 收集产物步骤执行 write-sbom | 保留。迁移门禁已运行 |
| B | `.github/workflows/linux-validation.yml`、`windows-validation.yml` | Linux验证、Windows真实WinUI编译、Worker ACL、运行时和安装验证。默认 Windows delivery=none，只有显式 private_draft 才有 contents write | 保留。actionlint通过。未改QA边界 |
| B | `scripts/build-winui-{bundle,installer}.ps1`、`verify-winui-installer.ps1`、两个 `.iss` | 正式与S5 QA构建路径分别保护版本、来源、资源清单和外置数据，Windows workflow实际调用 | 保留。两套安装标识隔离生产和QA，具有明确用途。静态资源清理由前端审计负责对应清单变更 |
| B | `scripts/verify-winui-s5-qa-installer.ps1`、`test-s5-installer-{finish,recovery}.ps1`、`scripts/delivery/promote-s5-qa.py` | 独立安装目录、认证下载、版本签名/摘要及QA更新指针防降级 | 保留。promotion 的12项合成测试通过。未执行 promote |
| B | `scripts/stage1`、`stage2` | Named Pipe ACL、Worker生命周期、fencing、租约和迁移兼容真实生产保护 | 保留。Worker integration项目在Linux编译成功，Windows apphost执行待Windows |
| B | `scripts/stage3`、`stage4`、`stage5` | 群组、AI和跨业务队列隔离。Mock只在显式隔离测试路径工作，运行时关闭状态也有断言 | 保留。未将测试Mock视作生产重复系统 |
| B/C | `scripts/stage51`、`stage52`、`stage55*`、`scripts/windows`、`scripts/delivery/*visual*` | C#/WebView2隔离宿主、原生输入/页面布局、观测和资源恢复。tests/helpers的 isolated-edge-runner 实际require edge-exit-observer | 保留。页面布局和原生故障复现有实际用途 |
| C | `scripts/development`、`scripts/diagnostics`、`create-zhike-icon.ps1` | 性能、AI评估、群目录基线、诊断聚合、产品安装图标。按实际CLI和CI/辅助测试调用 | 保留必要入口，优先级低于核心业务 |
| C/F | `scripts/stage0` | worker-probe是一次性独立Node可行性探针，audit-queue-mapping仅静态读源码，历史报告引用它们。不是活动生产Worker，但尚不能证明全部复现价值已被新用例替代 | 暂保留，标记历史诊断用途。未当作第二套生产Worker删除 |
| B/C | `scripts/repair-ws-direction-effects.cjs`、`repair-ws-identity-effects.cjs` | 三组修复回归实际require，打包契约要求隔离修复入口。通过精确目标/基线/备份处理历史错误关联 | 保留历史客户纠错能力，未运行修复CLI |
| B | `scripts/publish-github-prerelease.ps1`、`publish-github-prerelease-guards.ps1` | 当前通用发布计划调用，guard被publisher dot-source且有精确资产恢复测试，默认预检 | 保留作为必要交付设施，未执行发布 |
| D | `.github/workflows/publish-rc3.yml` + `scripts/publish-verified-rc3.py` | 只绑定旧源码 bddb8ae、run 44510928815、release 451230083、固定hash。唯一活动入口为固定workflow→脚本；唯一外部文档说明它是当次专用交付记录 | 两个当前执行文件已实际删除，Git历史与历史发布/证据保留 |
| E | 无额外已确认项 | 未发现无需兼容且与产品无关的构建工具 | 未为删除数量删除其他脚本 |

## 删除链路说明

功能名称为一次性 rc.3 草稿恢复发布。所属模块为历史发布自动化。删除文件共两项，workflow固定从旧run下载artifact并运行`--publish`，Python脚本只接受一个固定commit/tag/release/hash集合。与当前核心客户管理无直接关系，也不提供下次候选的通用发布能力。搜索全仓（包括隐藏.github路径）确认没有产品代码、安装器、任务队列或测试动态调用脚本。文档 `docs/release/runtime-release-plan.md` 第9行的引用已交给主agent更新。

删除影响是当前候选不再提供固定旧版的一次性发布入口。无数据库、客户、会话、安全认证修改。通用publisher和所有其资产校验护栏保留。按用户对失效脚本/配置的直接清理授权执行，无额外确认需求。清理提交为 `13c028e`。

## 验证记录

- `bash scripts/cloud/setup.sh` 成功，Node 24.22.3、.NET 10.0.100、Chromium 156、Playwright 1.62.1、SQLite 3.46.1、ShellCheck 0.10.0、actionlint 1.7.12、gitleaks 8.24.3 可用。
- `source scripts/cloud/env.sh && actionlint` 通过。
- `shellcheck -x scripts/cloud/*.sh` 通过。
- `node tests/desktop-packaging-contract.test.cjs` 通过。
- `node tests/release-gate-contract.test.cjs` 通过。
- `python3 -B tests/s5-update-promotion.test.py` 12/12通过，合成fixture，无远端变更。
- `node scripts/cloud/check-migrations.cjs --base 74ead45444c3bda9d662dd760739753b8e90f68c` 通过，Schema030 fresh/upgrade/repeat/future-refusal均通过，migration manifest摘要 `59544496bf1083416e11419d8897cc037a04c91c1b85f3f729abe943a6a7f4de`。
- `node tests/github-prerelease-resume-guards.test.cjs` 无法完成，当前Linux没有PowerShell `pwsh`。静态部分先通过，启动PowerShell fixture时status=null。未降低断言。
- `node scripts/stage2/worker-controlled-integration.test.cjs` 的 .NET 构建通过（0警告、0错误），后续Windows `.exe` apphost不存在而失败。测试明确使用Windows apphost；属于平台限制。保留失败原始输出 `/tmp/zhike-build-checks.log`。

## Windows运行路径

本地Linux可以运行 `source scripts/cloud/env.sh` 后的跨平台Node/SQLite、C#合成测试。完整WinUI编译需要Windows XAML编译器。当前Windows workflow的普通 `workflow_dispatch` 接受 `installer_delivery=none` 和 `expected_source_sha=<完整提交>`，会执行构建与安装检查，产物上传仅在development/required时请求，QA发布仅限private_draft专属job。正式all回归分支检查限定原私有validation分支，不能因当前分支不匹配就绕过其检查。主agent可选择当前分支默认验证，或如实记录需要迁移回归分支契约的后续任务。

本轮无需修改QA渠道或恢复旧版。CI存储配额为已知外部交付问题，本审计未通过删除已验证安装包释放配额。
