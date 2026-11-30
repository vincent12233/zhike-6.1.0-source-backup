# 知客桌面版发布流程

应用和安装器使用 `主版本.次版本.补丁`。不兼容变更升级主版本，向后兼容的新功能升级次版本，兼容性修复升级补丁。正式标签为 `vX.Y.Z`，候选标签为 `vX.Y.Z-rc.N`。同一应用版本的各个候选可以使用相同的安装器文件名，以标签、完整源码提交和 SHA-256 区分。已发布的标签与安装包应保留原样，变更后创建下一个候选。[当前版本索引](current-release-index.md)

## Windows 构建与验收

[`Windows installer and isolated WS validation`](../.github/workflows/windows-validation.yml) 在 PR 或人工启动时验证检出的源码。GitHub 托管 `windows-2025` 提供 Windows SDK，项目目标为 Windows `10.0.22621.0`，项目文件锁定 Windows App SDK 和 WebView2 SDK。CI 使用 .NET SDK `10.0.100`、Node.js `24.22.1` 和经 SHA-256 核验的 Inno Setup `7.1.1`。如果需要安装 WebView2 Evergreen Runtime，先验证微软安装器的 Authenticode 签名。

工作流构建 WinUI 3 Release x64，验证同 SID Worker 与 Named Pipe 协议、SQLite fencing、LocalQueue 和临时空数据库上的随包 sidecar HTTP。全新安装后，实际运行安装目录中的 EXE，等待同进程写入可信页面的 `ready` 状态。还验证同包覆盖安装、过时程序文件清理、卸载及安装目录外合成哨兵文件保留。检查失败会标记工作流失败，并在构件服务可用时保留诊断。

默认工作流执行完整验收，上传两天的精简测试报告，失败诊断保留三天。人工调度选择 `development` 可尝试上传三天的开发测试包。选择 `required` 后填写预期完整源码 SHA，安装包上传失败会使本次交付失败。构建、验收、报告和安装包交付状态在 Step Summary 中分别记录。 [S4 构件与交付记录](development/v3-s4-ci-delivery.md)

已取得的 Windows 实测证据对应源码 `e2d75297106142c1e0269f480a6ca9a74efa83e8`。当次未签名测试安装包的安装、同包覆盖安装、卸载均通过，已安装工作台于 15.703 秒达到 `ready` 并正常关闭。新工作流、新候选的实测结论取自各自提交的运行记录。[Windows 测试运行 45330635482](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45330635482)

交互式 FlaUI 窗口验证、第二个 SID 的隔离、目标电脑验收及跨候选业务库升级需单独记录。托管运行已证明已安装页面可启动。交互桌面中的窗口查找、键盘操作及多显示器行为仍需实测。真实 WhatsApp、真实 AI 服务及生产 CRM 各自验收。

## S5 隔离版更新及回退

1. 冻结私有验收分支的完整提交，核对 Linux、Windows 安装验收及所需的全量回归均针对该提交。保存真实失败步骤。Windows 默认安装验收和全量项目测试有独立的运行记录。
2. 下载私有草稿中的安装器，复算 SHA-256、核对来源提交、运行号、软件版本、大小和签名状态。通过验收后追加新的 S5 通道序号，保留以往的私有包。已安装版本从「工具与设置 → 检查 S5 更新」获取通道文件。[当前交付索引](current-release-index.md)
3. 更新时关闭旧实例并保留升级前 SQLite 备份。若需回退 030，在隔离目录从经过完整性检查的 **029 升级前备份副本** 启动旧程序；保留 030 原件以供核对升级后写入的数据。旧程序检测到较新库会拒绝启动。已验证的数据库回退步骤和 Windows 安装器的实测范围分别记录。[迁移核验](development/v3-s5-migration-lineages.md) · [Windows 实机清单](development/v3-s5-windows-acceptance.md)

## 隔离的 Windows 专用 Runner

使用可还原快照的 Windows 11 x64 测试 VM，安装所需 SDK 与 WebView2，在独立的非管理员桌面会话下运行。将 Runner 限制在此私有仓库的受限 Runner 组，以人工批准的候选 SHA 启动。安装与交互检查期间不接触生产用户账户、凭据、浏览器 profile 或数据库。每次运行后回到干净快照。注册 Runner 和配置组织权限须由仓库管理者确认，不能复用用户的生产电脑。

FlaUI 5.0.0 窗口探针已通过编译，交互运行状态为 `NotTested`。在经批准的、可用交互桌面的临时 GitHub 托管 Windows 任务中，构建探针后为安装冒烟命令添加 `-FlaUiProbePath work/flaui-probe/FlaUiInstalledWindowProbe.exe` 和 `-VerifyShellStartup`。探针绑定本次安装启动的已核验进程，通过 UIA3 读取主窗体身份、标题前缀与可见性，并把结论记录在 `checks.nativeWindow`。[FlaUI 工程](../scripts/windows/FlaUiInstalledWindowProbe/FlaUiInstalledWindowProbe.csproj) · [安装冒烟入口](../scripts/verify-winui-installer.ps1)

```powershell
dotnet publish scripts/windows/FlaUiInstalledWindowProbe/FlaUiInstalledWindowProbe.csproj -c Release --no-self-contained -p:RestoreLockedMode=true -o work/flaui-probe
```

接入专用 VM 时，为其单独审批隔离启动方式。交互动作按业务场景逐项验证，使用预先生成的合成夹具和临时数据目录。需验证不同 SID 时，在两个经批准的本地测试身份下运行 `WorkerSupervisorRuntime` 的 `cross-host` 和 `cross-client`，留存拒绝的结构化结果。缺少互动会话或第二身份时记为 `NotTested`，实际阻塞写明原因。没有授权时不得创建测试账号或开启真实 WhatsApp、AI 和生产服务。

## 构件、签名与人工发布

1. 确认候选提交、版本和更新日志。检查同一源码的 Linux、数据库迁移、安全及 Windows 检查。PR 工作流如果检出合并提交，使用其清单内的真实源码提交追溯测试。正式候选构建应在准备打标签的提交上人工运行。
2. 从对应 Actions 运行下载 `zhike-<版本>-win-x64-<SHA>` 构件，保留安装包、`release-output-manifest.json`、`bundle-manifest.json`、`installer-smoke-result.json`、随包 sidecar 验证结果和同一源码的 CycloneDX SBOM。确认发布清单 `sourceCommit`、`releaseGate`、字节数、SHA-256、签名状态和已安装页面 `ready` 与该次候选一致。
3. Windows 下用 `Get-FileHash -Algorithm SHA256` 和 `Get-AuthenticodeSignature` 独立校验安装包。有授权的代码签名证书时，在受管 Windows 构建环境设置 `ZHike_SIGN_CERTIFICATE`、`ZHike_REQUIRE_SIGNING=true`，由秘密存储提供需用的 `ZHike_SIGN_PASSWORD`，必要时设置 `ZHike_SIGNTOOL` 与 `ZHike_TIMESTAMP_URL`。签名后重新计算清单和执行安装验收。证书不可用时在清单和发布页面都标记 `unsigned`，不得绕开 Windows 安全提示。
4. 经人工确认后，由拥有发布权限的人员创建标记对应源码的 GitHub Release 草稿，上传已核对的包、清单与 SBOM，标明签名状态、安装要求、验证范围和回滚说明。候选选择预发行。正式发布需再次人工确认。现有 rc.3 发布工作流仅处理曾审阅的固定历史候选。[GitHub Releases](https://github.com/vincent12233/zhike-4.2-ws-workbench/releases)

## 升级、卸载与失败回滚

1. 在升级前保留上一版已核验的安装包及清单。在「数据中心」导出完整备份，校验可恢复后把备份保存到程序目录外。SQLite 迁移执行器会为已有数据库执行迁移前备份。保留旧版本兼容的备份，独立于新版本运行后生成的备份。[备份与恢复步骤](local-desktop-deployment.md#备份与恢复)
2. 在隔离 VM 用上一候选创建合成客户、跟进、群组和本机业务记录。从该候选升级到新候选，核对 schema 版本和迁移前备份，再对比记录数、关键字段、重启恢复及应用程序入口。卸载后检查 `%LOCALAPPDATA%\Zhike6` 业务数据保留，重装后验证可读。CI 构件自测中的同包覆盖和合成文件保留只是其中两项结果。
3. 在 VM 注入安装或数据库迁移失败，记录失败阶段。停止本次启动的应用及其本机服务，先保全现有数据库和诊断，再用上一个通过校验的安装包恢复程序。数据格式发生变化时，按上一版支持的方式恢复升级前兼容备份。验证旧版可正常启动、记录一致、重启后状态仍正确。不要让旧应用试写已升级的业务库。

安装器覆盖程序载荷，用户工作区在独立路径。中途失败时需执行上述恢复步骤。跨候选数据升级、失败恢复演练和终端真实用户数据保留应以独立验收结果为准。

## Actions 权限与 Forbidden 排查

- Windows PR 构建使用 `contents:read` 和 `persist-credentials:false`。同一运行的 `upload-artifact` 使用 Actions 运行时凭据。构建不写 Git 引用、草稿或 Release。跨运行下载使用有 `Actions:read` 的同仓库凭据，实际触发人工 workflow 或发布需不同的已授权权限。
- `github.com` 上的 Git 读访问与 GitHub API 和构件存储访问分别检查。云执行环境访问 `api.github.com` 的代理 CONNECT 曾返回 403，Git 引用仍可读取。若故障发生在构件下载重定向，记录具体受阻的目标域和 HTTP 状态。若故障发生在 Actions API，核实请求的仓库、运行 ID、凭据的仓库绑定和 `Actions:read`。避免用可读 Git 引用推断 API 权限。
- 需要交付安装包时显式选择 `required`。已确认 Actions 配额受限时，可经授权从预定私有分支启动 `private_draft`，复用相同验收，校验检出 SHA、目标分支、草稿状态和全部附件的校验值。仓库授权人从对应 Actions 运行或私有草稿下载构件。 [S4 交付范围与历史证据](development/v3-s4-ci-delivery.md)
