# 从源码包接续知客

本次整理以 `3f13d3bf2424b38b73b151ff50a44f45299c1525` 为业务基线。ZIP 保留 WinUI、Sidecar、采集器、前端、数据库迁移、锁文件、测试、构建脚本和 GitHub 工作流。历史验收原件保存在旧仓库。README 与发布记录中的既有 GitHub 链接指向其对应历史版本。

## 新仓库初始化

解压后进入包含 `AGENTS.md`、`global.json` 和 `.github` 的目录，先执行以下命令。新仓库自行选择远程地址与权限。

```powershell
git init -b main
git add -A
git update-index --chmod=+x -- scripts/cloud/check-ci.sh scripts/cloud/check-quick.sh scripts/cloud/doctor.sh scripts/cloud/setup.sh
git diff --cached --stat
git commit -m "Import Zhike desktop source"
```

## Windows x64 验证与打包

使用 PowerShell 7、Git、.NET SDK 10.0.100、Node.js 24 Windows x64 和 pnpm。确保项目根目录中运行 `dotnet --version` 显示 10.0.100。安装依赖首次可能需要联网。浏览器用例使用项目测试环境中的 Playwright 和 Edge；安装器编译使用 Inno Setup。工具版本见 `global.json`、`.github/workflows/`、`scripts/cloud/`。SQLite 由随包 Node 提供。

把官方 Node 24 x64 运行时放入 `resources/app/node.exe`。若系统 Node 已是所需的官方 x64 版本（本批打包运行时 24.22.1），可在 PowerShell 执行 `Copy-Item (Get-Command node.exe).Source resources/app/node.exe`。二进制和依赖缓存由 Git 忽略。

```powershell
node scripts/run-tests.cjs ws
node scripts/stage1/migration-runner-fresh-atomic.test.cjs
node --test tests/vip-collected-label.test.cjs tests/delivery-s3-core-pages.test.cjs
./scripts/build-winui-bundle.ps1 -ReleaseGate
./scripts/build-winui-installer.ps1 -ReleaseGate
```

打包门禁要求当前源码已提交且工作树干净。安装器在 `releases/` 生成。使用工作流前请核对其触发分支、仓库引用、权限和签名配置。部署与真实客户资料操作按 `AGENTS.md` 执行。

## 重新导出

```powershell
git -c core.autocrlf=false -c core.eol=lf archive --format=zip --output=../zhike-source.zip HEAD
Get-FileHash ../zhike-source.zip -Algorithm SHA256
```

该命令按提交及 `.gitattributes` 导出，保留点文件。运行数据、会话、工具缓存及安装器应放在 Git 之外。普通 WS 通讯录在目录同步时匹配已确认的私聊号码。已有目录在启动时补查，客户号码变动会触发重试。未读或读状态不明的可靠目录行只做身份关联。群组、仅显示名称或号码标题、排除项、重复号码与身份冲突保持未关联。

客户中心的“已退群”视图按客户当前群状态筛选。工作台打开期间按专用 WS 已确认的退群、移除事件弹出提示，首次打开从当前事件位置开始，不回放旧事件。加入群、身份待核验、排除项及回收站客户均不产生退群提示。

专用 WS → 阅读统计：选择已核实并开启监测的非 VIP 群，指定当前专用连接已观察到的本人群消息。可按本机日期查询每条消息的已读客户、号码和阅读时间。客户档案显示当天已确认读过的指定消息数及最近十条。日期变化只改变查询范围。仅使用 WhatsApp 的成员 read 回执，送达、未关联或身份冲突均不算确认阅读。白名单在写入和查询时分别核对，已有记录也随当前白名单和 VIP 群设置排除。尚未接入前的回执不补造，无法据此判断未读人数或重复阅读次数。隔离验证命令为 `node tests/linked-directory-packaged.mjs <已构建的桌面目录>`。

本批核查项包括通讯录自动关联、采集面板重挂载、原有资料填充规则、迁移、工作树洁净状态以及从解压副本构建的结果。
