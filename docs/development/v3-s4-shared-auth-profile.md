# S4 账号配对与官方 Profile

普通账号和专用账号仍各有独立的业务 ID、用途、控制器和采集状态。共享登录要求可信原生来源确认这两个业务 ID 与选中 Profile 对应同一个 WhatsApp 账号。现有版本没有能可靠提供本机登录身份的来源，生产端拒绝建立新配对。界面中的账号名、登录状态、二维码、页面会话 ID 和目录名称都不能完成这项核验。

## 本机记录

`%LOCALAPPDATA%\Zhike6\ws-accounts\shared-auth-profiles.json` 保存一对业务 ID、受限定位值、不可用于登录的稳定身份摘要和撤销时间。该文件与 `accounts.json` 各自原子替换，无需更改 SQLite 或增加凭据来源。新代码校验两个账号的用途、实际 Profile 路径所用的 ID 及冲突。接入可信身份来源时仍须校验 Sidecar 的完整启用账号列表，合并后的本地列表可能已经折叠大小写冲突。

| 定位类型 | 已有目录（根为 `%LOCALAPPDATA%\Zhike6\ws-profiles`） |
| --- | --- |
| 前台 | `<SafeId(accountId)>` |
| 独立采集 V2 | `.independent-collectors-v2\<SafeId(accountId)>-collector-v2` |

共享入口仅支持现有默认 WebView2 Profile。缺失目录、重解析点、网络路径、Windows 保留目录名、工作台保留 ID 和退役的 `<SafeId>-collector` 复制链均不能触发共享打开。拒绝时保留原文件。一个受信定位值解析为原环境缓存键，不产生第三种登录模式。只允许 Native 读取具体目录的文件系统属性，无需枚举内部数据、读取 Cookie 或搬迁任何目录。

## 撤销、回滚和实机验证

关闭一个模块释放它自己的控件。显式撤销影响整对绑定，保存撤销记录后两个 ID 都需要重新核验。撤销前取得的证据无法恢复它，且重新启用只能验证原配对、原定位值和同一身份。撤销不会执行官方注销或删除目录。官方注销或设备会话失效时，应在各控件观测并展示真实状态，停止使用对应旧身份的数据操作。

旧版本重写账号列表不会擦除独立配对文件。旧版本无法执行新版本的配对与撤销规则。正式启用真实共享前，需要为带配对的安装验证回滚流程，关闭相关控件后再回滚并复查账号身份。

Windows 实机须通过官方界面人工扫码确认同账号一次登录、两个控件同时工作、关闭一侧时另一侧继续运行、重启恢复及不同账号隔离。官方页面互相抢占、注销或掉线时需记录实际结果。Linux 验证通过合成 WebView2 适配器和临时目录运行，不访问真实 WhatsApp 或 Profile。

配对存储与解析回归使用 .NET SDK 10.0.100，可运行 `dotnet run --project desktop/tests/Rd02CollectionBoundaryRuntime/Rd02CollectionBoundaryRuntime.csproj -c Release`。新增 5 项人工构造用例覆盖持久化及旧索引重写、精确路径、身份冲突、排他写入和撤销。保留 S3 的账号选择、关闭和导航回归。
