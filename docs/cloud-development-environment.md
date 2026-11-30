# 云开发环境

项目使用 Git、Node.js 24 和 .NET SDK 10.0.100。Windows 打包使用原生工作流的 Windows x64 Node 24.22.1 和 Inno Setup 7.1.1，Linux 的兼容测试入口不用于制作安装包。 [Windows 工作流](../.github/workflows/windows-validation.yml)

## 初始化和诊断

```bash
bash scripts/cloud/setup.sh
source scripts/cloud/env.sh
bash scripts/cloud/doctor.sh
bash scripts/cloud/doctor.sh --github
```

提交前用 `bash scripts/cloud/check-quick.sh` 检查已暂存代码的语法、差异和泄露特征。完整回归由 `bash scripts/cloud/check-ci.sh origin/main` 运行。

Linux x86_64 引导脚本复用环境里的 Node、npm、Chromium 和符合版本的 .NET SDK。现有固定 SDK 可用 `ZHIKE_TOOLCHAIN_DOTNET=/absolute/path/to/dotnet` 指定。缺失的 SQLite CLI、ShellCheck、actionlint 和 Gitleaks 下载到仓库下忽略追踪的 `.tools/`。归档内容按脚本内固定摘要校验。SQLite 下载来自 Debian 已签名索引，Playwright 固定 1.62.1，依赖仅安装到开发目录。脚本不需要管理员权限。 [初始化脚本](../scripts/cloud/setup.sh)

浏览器测试复用机器的 Chromium 或 Chrome。定制可执行文件路径通过 `ZHIKE_TEST_CHROMIUM` 提供。Linux 专用 `resources/app/node.exe` 是本地 Node 链接。Windows 打包工作流使用官方 Windows 可执行文件覆盖对应运行时路径。

仓库脚本可重复执行，工具目录仍属于当前云实例。让新云实例从该开发分支自动安装需要先获得上传该分支和更新环境配置的授权。现有云配置及默认分支保持原状。

## GitHub 和 MCP

| 能力 | 实际状态 | 依据 |
| --- | --- | --- |
| GitHub Git 读访问 | Connected | `git ls-remote` 成功读取项目私有分支 |
| GitHub Actions API | Blocked | `gh api` 返回 `Forbidden`，云网络出站清单缺少 `api.github.com` |
| GitHub MCP | NotSupported | 当前工具目录中没有连接，复用 Git 和 GitHub CLI |
| Microsoft Learn、Context7、OpenAI Docs MCP | NotSupported | 当前没有对应端点，查阅已许可的官方文档 |
| Playwright MCP | NotSupported | 当前没有对应端点，复用 Playwright 本机运行库和 Chromium |
| Serena、Figma、Sentry、Linear MCP | NotSupported | 当前没有对应端点，未申请账户连接 |

GitHub 的 API 出站授权应限定为查询所需域名和仓库最低读权限。现有回执只证明先前 Windows 构建曾运行。未在此分支调度新任务，也没有变更令牌范围。禁止将真实账号数据、聊天或凭据传输到未批准的服务。
