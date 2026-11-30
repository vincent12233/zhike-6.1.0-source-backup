# 性能基线

用 Node.js 24 在本机运行下列命令。参数 120 为持续读取的秒数。脚本创建临时 SQLite 库和回环服务，校验账号作用域，再停止所创建的进程并清理数据。

```bash
node scripts/development/run-performance-baseline.cjs 120
```

当前 Linux x64 样本来自 Node.js 24.22.3、4 个可用逻辑 CPU、SQLite 架构 26。每项 API 读取采样 1,164 次。SQLite 查询在真实索引与合成数据上各采样 100 次。原始结果包含测量时间、环境和查询计划。[Linux 原始数据](evidence/performance-linux.json)

| 测量 | 结果 | 状态 |
|---|---:|---|
| 空数据 Sidecar 冷启动到健康检查通过 | 154.16 ms | Passed |
| 强制终止 Sidecar 到恢复健康 | 239.32 ms，10,000 位合成客户成功回读 | Passed |
| API 一次写入 10,000 位合成客户 | 102.44 ms | Passed |
| 4 个合成账号、10,000 客户下连续回环观察 | 120.06 秒，Sidecar CPU 时间 1.74 秒，峰值 RSS 91,896 KiB | Passed |
| 健康、状态版本、空 AI 队列接口 | p95 分别为 1.99、1.00、1.27 ms | Passed |
| 20,000 成员、50,000 消息、10,000 积压任务的合成 SQLite | 群成员、消息、积压队列、CRM 审核查询 p95 分别为 0.054、0.117、0.410、0.907 ms | Passed |
| 50,000 行客户数据 | 构建搜索索引 656.7 ms，查询 43.2 ms，客户排序缓存构建 37.4 ms，三个维度统计 11.5 ms | Passed |
| Windows 冷启动、实际交互响应、Worker CPU/RSS、WebView2 进程树 RSS、多账号真实资源 | 需运行 Windows 方案 | NotTested |
| 小时级多账号持续运行和原生恢复 | 需运行 Windows 方案 | NotTested |

此样本足以对比相同 Linux 环境的后续变动。保留已有合成回归预算。新增 CI 阈值前，用固定运行器重复至少三次并保存原始结果，使用中位数和波动范围确定预算。首次测量覆盖的 120 秒只用于发现明显资源趋势。

15 分钟本机合成观察已通过。4 个合成账号和 10,000 条 CRM 记录下连续运行 900.07 秒，每个读取接口有 8,723 次采样。健康、状态版本和空 AI 队列读取 p95 分别为 3.49、1.03、1.41 ms。Sidecar 最高 RSS 为 94,500 KiB，观察期 CPU 时间为 12.64 秒。强制终止后 315.16 ms 恢复并读回全部客户。该轮云机同时运行回归，不用它设定新的性能预算。 [15 分钟原始数据](evidence/performance-linux-soak.json)

## S5 Schema 030 短时回归

2026-11-25 在整合提交 `8c035dd` 的 Linux x64 开发环境执行 45 秒基线，4 个合成账号、10,000 客户。Sidecar 冷启动 276.41 ms，批量写入 146.33 ms，被终止后 216.28 ms 恢复并读回客户。45.05 秒中实际使用 CPU 800 ms，峰值 RSS 95,748 KiB。健康、数据版本和账号队列三个接口各读 434 次，p95 分别为 3.63、1.68 和 1.86 ms。Windows 图形进程和长时间多账户耗用另行验收。用同一脚本和参数可重复生成样本。 [原始结果](evidence/s5-schema030-linux.json)

## S5 快照列表

在同一台共享 Linux 云机上，用真实 Sidecar 的 `GET /api/snapshots` 比较五次连续读取。临时 SQLite 含 20 份快照，每份 12,000 条合成客户记录，快照 JSON 合计 12,499,450 字节。原实现耗时 494、489、861、550、434 ms，中位数 494 ms。逐条读取并只解析一次后耗时 136、93、128、206、152 ms，中位数 136 ms。两次使用相同数据和访问方式。该测量反映回环 API 耗时，Windows 页面呈现和冷盘启动仍需分别计时。

## Windows 验证

1. 在独立 Windows runner 或目标设备使用合成 CRM 和隔离 WebView2。准备新数据根与已有合成数据根，分别记录进程启动到 UI 可操作的时间。多账号按 1、2、3 的固定顺序测量，保留当前账号切换和群监测事件采集的完成时间。
2. 使用现有 Windows 脚本采集任务、Worker、Sidecar、WebView2 的进程生命周期和资源。记录应用完全退出前后的 PID、CPU、RSS、句柄数、队列深度和最老任务等待时间。使用同一回归工作负载比较，保证退出后的进程数回到测量前。
3. 至少做一次 60 分钟隔离运行。在会话切换、泵暂停和恢复、Sidecar 进程终止后，核对已提交合成记录、队列重放和 UI 恢复。真实账号验收在获得授权后单独记录。
4. 运行中先用操作系统进程计数器做低成本抽样。遇到具体 CPU 或内存异常，再按需使用 `dotnet-counters`、`dotnet-trace` 或 Sysinternals Process Explorer。仅在隔离合成进程上按失效类型使用 `dotnet-dump`，避免客户聊天或凭据进入转储。BenchmarkDotNet 留给已识别的 C# 热点微基准。OpenTelemetry 保持不启用，待有本地采集需求再设计。

Linux 已复用 Node.js、SQLite 和 `/proc`。此轮没有安装 Windows 专用诊断工具，也没有启用持续采样或外部指标上报。[Windows 资源现有入口](../../scripts/stage52/resource-continuous.test.ps1) · [SQLite 规模现有入口](../../scripts/stage5/performance.test.cjs)
