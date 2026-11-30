# 本机日志与诊断规范

诊断默认在本机生成。日志说明故障发生的模块、阶段、已观测状态和可复核的计数。业务记录、任务内容和登录资料由其业务模块管理。

## 字段与保留

| 用途 | 允许字段 |
|---|---|
| 定位过程 | 模块、受控阶段名、版本、错误代码、耗时毫秒、尝试次数、成功或失败状态。错误代码来自生产者的固定集合，未知值归并为 `unknown`。 |
| 关联单次运行 | 诊断运行内生成的临时关联标识。确需区分账号或会话时使用该次报告的本地别名，如 `account-1`。在报告结束后丢弃映射。 |
| 当前状态 | Worker 状态由拥有进程和心跳的 Supervisor 报告。侧车健康接口仅能证明 SQLite schema 查询与当前 HTTP 服务可用。上次成功或停机前的状态须标明时间或历史属性。 |
| 现有来源 | 工作台启动诊断、采集生命周期汇总、本机 SQLite 诊断、测试阶段输出。使用各自独立的结构化字段集合和大小上限。 |

禁止记录或导出完整聊天正文、HTML、手机号、原始账号或会话 ID、访问或关闭令牌、Cookie、登录凭据、API Key、密码、验证码、环境变量值和机器路径。异常只取可信代码或类别。文件系统、SQL 和网络异常文本可能带入路径或客户值，默认保留在已隔离的调试环境。禁止从真实账号取样或附加真实数据库。

## 当前来源

- 生产采集统计写入本机受限的 `ws-collector.jsonl`，最大 256 KiB。事件名、覆盖状态和原因来自固定集合。原生日志写入失败不会中断采集。该日志没有跨机器传输逻辑。 [采集日志写入器](../desktop/src/Zhike.Desktop/Services/WsCollectorDiagnosticLog.cs)
- Sidecar 的测试启动诊断和隔离迁移阶段输出由显式测试开关启用，默认静默。记录经过字段白名单。测试标记用于诊断合成 fixture，交付前仍需核对摘要或只保留通过状态。 [阶段诊断实现](../resources/app/test-diagnostics.cjs) · [契约测试](../tests/test-only-phase-diagnostics-contract.test.cjs)
- `/api/health` 的 `databaseStatus: queryable` 和 `databaseCheck: schema-read` 只证明查询通过。`/api/diagnostics` 的完整性检查与 Worker 诊断使用不同来源。健康原始 JSON 含本机目录，禁止直接作为可分享附件。 [健康及诊断接口](../resources/app/server.mjs)

## 生成可审阅的本地摘要

使用已经启动的隔离 Sidecar，设置 `ZHIKE_TEST_PORT` 为该测试进程的回环端口，然后运行以下命令。

```bash
set -o pipefail
curl --noproxy 127.0.0.1 --fail --silent --show-error \
  "http://127.0.0.1:${ZHIKE_TEST_PORT:?设置隔离 Sidecar 端口}/api/health" \
  | node scripts/diagnostics/sidecar-summary.cjs
```

摘要工具只从标准输入读取一份有限大小的 JSON，提取版本和固定状态字段。未知字段、连接细节与原始错误不进入输出。无法证明 Worker 活跃时输出 `unknown`。工具不主动建立连接或上传数据。需要保存时，将输出写入临时诊断目录。查看摘要后再决定是否分享。 [本地摘要工具](../scripts/diagnostics/sidecar-summary.cjs)

向外部监控或工单附加资料前，先确认授权、必要字段和保留期。当前流程不向 Sentry 或其他外部服务发送数据。真实账号、聊天、凭据和数据库不用于监控接入或测试证据。
