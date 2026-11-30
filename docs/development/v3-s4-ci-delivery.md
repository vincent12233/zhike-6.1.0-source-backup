# S4 Windows 交付与 Actions 构件

2026-11-24 UTC 通过 GitHub Actions API 分四页核对本仓库的 352 个有效构件，合计 `11360191534` 字节。额度按 GitHub 账号计量。本表反映当前仓库 API 能看到的实际构件，不代表账号剩余额度。 [构件存储计量](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

| 类别 | 数量 | 字节 | 旧保留期 | 首次到期 UTC |
| --- | ---: | ---: | ---: | --- |
| Windows 安装包 | 99 | 11284018772 | 14 天 | 2026-12-03 11:04:46 |
| WebView2 诊断 | 120 | 65607279 | 7 天 | 2026-11-27 11:32:25 |
| 安装诊断 | 133 | 10565483 | 7 天 | 2026-11-26 11:04:51 |

已有安装包占当前字节约 99.3%。下列较大的开发构件可先由维护者核实其验收、归档和回滚依赖，待单独授权后处理。该批按提交复核未发现相同源码 SHA 的旧 `-ci-` 安装包可直接判作重复。发布候选、当前交付及仍关联有效验收证据的包应保留。 [构件清理文档](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/remove-workflow-artifacts)

| Actions 构件 ID | 运行 ID | 字节 |
| ---: | ---: | ---: |
| 14743748072 | 44995314248 | 114077933 |
| 14744917675 | 44998060340 | 114077920 |
| 14742373340 | 44992422288 | 114077504 |
| 14741707149 | 44990863993 | 114076935 |
| 14741052477 | 44988916016 | 114076543 |

## 真实运行与已核验备份

| 运行 | 源码 | 安装与回归 | 构件 |
| --- | --- | --- | --- |
| [45338822461](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45338822461) | `6304295b08e60f64109bba5044d0e11317917bb5` | 构建、原生检查、安装启动和卸载通过 | 安装包及诊断上传均显示存储配额错误，0 个构件 |
| [45343862014](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45343862014) | `ae47c5780a8ab3fb5aeb1c7dcae4a015f23310cd` | 构建和安装验收通过 | 两次上传均显示存储配额错误，0 个构件 |
| [45345820192](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45345820192) | `311a4c03d79fe1f0b291bb9ec6794e2c53003fa6` | 构建和安装验收通过 | 两次上传均显示存储配额错误，0 个构件 |
| [45346266421](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45346266421) | `aaffedfe205b1f8a504e282f67d87ccde2d0d82f` | 构建和安装验收通过 | 两次上传均显示存储配额错误，0 个构件 |

最后一条即 S3。构建日志记录未签名安装包 `114333761` 字节，SHA-256 为 `def3d07f0851a5cb37c9b33b35ec3b16f70fbb47b213ed7ab3a671c673c4c74b`。这是运行器证据，实际文件未交付。旧 `6304295` 草稿安装包本地备份已复算为 `114327150` 字节，SHA-256 `73d41846b0d6d02badc367f8a50d8d5d45cc65a499c773df1b5348e374d7aa7a`。 [旧候选恢复运行](https://github.com/vincent12233/zhike-4.2-ws-workbench/actions/runs/45343119258)

GitHub 错误日志指示额度每 6–12 小时重算。报告与安装包的上传状态独立记录。保留期变更适用于新构件。

## 当前交付流程

| 运行方式 | 交付要求 |
| --- | --- |
| PR 或人工选择 `none` | 执行原有 WinUI、原生、打包和已安装工作台验收，上传两天的精简报告。失败诊断保留三天。安装包上传不自动执行。 |
| 人工选择 `development` | 在相同验收通过后尝试上传三天的开发安装包。上传失败独立显示在 Step Summary。 |
| 人工选择 `required` | 同时填写 `expected_source_sha`。完整源码不匹配、验收失败或安装包上传失败都会使交付任务失败。 |
| 人工选择 `private_draft` | 在本仓库私有验证分支运行恢复作业。填写完整预期源码，完成相同验收，核对私有草稿的全部附件大小和 SHA-256。Step Summary 记录已核验项目和草稿入口。 |

私有草稿只允许由 `codex/zhike61-v3-validation` 人工启动，独立作业使用现有 `GITHUB_TOKEN` 的仓库内 `contents:write`。恢复验证分支当前候选时，`expected_source_sha` 必须是该次事件对应的提交。恢复 S3 时，选择 `verified_s3_snapshot=true`，填写 `aaffedfe205b1f8a504e282f67d87ccde2d0d82f`，并确认已获授权的源分支 `codex/zhike61-verified-aaffedf` 指向该提交。工作流在上传前后核对草稿所指分支的 SHA。 [Windows 工作流](../../.github/workflows/windows-validation.yml)

下载后核对该次 manifest、安装包 SHA-256 和字节数。重建候选的 SHA-256 以本次实际产物为准。正式发布仍由维护者人工确认。 [发布流程](../release-process.md)
