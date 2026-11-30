# 专用 WS 群组发现性能与识别边界

## 可复现基线

在初始化过的 Linux 云工作区运行。可把末尾的 `320` 改为每账号 25 至 900 个合成群组。

```bash
source scripts/cloud/env.sh
node scripts/development/run-group-discovery-baseline.cjs 320
```

脚本从 WinUI 源码提取生产采集脚本，用两个独立的 Chromium 上下文并发运行。两个合成账号各有 320 条虚拟列表记录，使用相同群组标识和不同标题，以检验账号隔离。页面中没有打开的群聊。本机临时 Sidecar 运行真实迁移，采集授权、扫描编号、分块提交和回执均走实际 HTTP 路径。测试替身只负责把浏览器收到的采集包转交 Sidecar。回执核对成功后再确认浏览器扫描。

首扫从调用开始计时，分别记录首次响应和 SQLite 提交回执。增量阶段先确认每账号当前视口内 12 条既有记录，再改名其中一条、增加一条，验证两条变化及回执后 700 毫秒内无重复包。SQLite 写入耗时为本机提交请求的往返时间，包含验证和事务。资源使用包括 Chromium CDP 进程 CPU 与 Linux `/proc` 采样。Chromium RSS 为进程相加，共享页面可能重复计算。磁盘数值是 Sidecar 进程写入计数及 WAL 文件大小的变化。帧间隔与合成按钮回调后连续两帧的耗时用来观察浏览器响应。

这组双账号样本来自 Linux x64、4 个可用逻辑 CPU、Node.js 24.22.3、Chromium 156.0.8078.79、Playwright 1.62.1。每列是一组运行条件下的实测观察，尚未设发布性能门槛。耗时区间为两个账号的观测范围。

| 观察项 | 原实现 `e23ea8c` | 自适应引擎 `835ba0d` |
| --- | ---: | ---: |
| 首次响应 | 270–275 ms | 266–269 ms |
| 首次持久回执 | 1,634–1,706 ms | 1,664–1,723 ms |
| 单包首次 SQLite 提交往返 | 24.98–61.38 ms | 13.62–53.79 ms |
| 已有视口增量回执 | 379–383 ms | 466–469 ms |
| 有变化时每账号发送目录记录 | 13 | 2 |
| 单包增量 SQLite 提交往返 | 3.31–7.18 ms | 3.52–5.35 ms |
| 首扫合成点击后到达第二帧 | 25.9–27.1 ms | 18.0–19.5 ms |
| 首扫帧间隔 p95 | 16.8 ms | 16.8 ms |
| 首扫 Chromium CPU 时间与 RSS 采样峰值 | 1.38 s / 720,776 KiB | 1.34 s / 725,004 KiB |
| 增量 Chromium CPU 时间与 RSS 采样峰值 | 0.08 s / 721,940 KiB | 0.11 s / 725,968 KiB |
| 首扫 Sidecar CPU 时间与 RSS 采样峰值 | 0.14 s / 78,956 KiB | 0.10 s / 70,160 KiB |
| 首扫 Sidecar 存储写入计数 | 782,336 B | 1,499,136 B |
| 首扫后与增量后目录行数 | 640 → 642 | 640 → 642 |
| 回执后 700 ms 内的重复包 | 0 | 0 |

新观察器把本样本的增量发送量减少约 85%，应用 450 毫秒防抖后，变更回执晚约 0.1 秒。架构 28 的首扫额外持久化识别来源和同步状态，当前样本的 Sidecar 存储写入计数更高。两个账号均能在各自目录读回新增和改名记录，未写入 CRM 客户档案。原始数据还记录了逐阶段 WAL、进程观测和源码摘要。自适应样本在整合提交 `835ba0d` 的干净工作树上实测，采集器和 Sidecar 入口以 SHA-256 标记。[合成测量原始数据](evidence/group-discovery-baseline-linux.json)

此测量覆盖 Chromium 和本机 Sidecar。Windows 的 WinUI／WebView2 收起、内存、真实 WhatsApp 网络、登录耗时和长期资源变化仍待验收。[Windows 资源采样入口](../../scripts/stage52/resource-continuous.test.ps1)

## 官方接口与本地视觉识别

| 能力 | S5 当前适用性 |
| --- | --- |
| WhatsApp Groups API | 当前官方要求 Official Business Account。WhatsApp Business App 号码和 Multi-solution Conversations 号码不适用。该接口列出指定 Cloud API 业务号码的受管理群组，每群最多 8 人。其 `GROUP_ID` 应保留提供方命名空间，官方响应没有说明如何转换为 Web 会话的 `@g.us`。本机账号现有群组继续通过获准的可见界面核验。 [Groups API](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups) · [Get active groups](https://developers.facebook.com/documentation/business-messaging/whatsapp/groups/reference#get-active-groups) |
| `Windows.Media.Ocr` | Microsoft 只支持具有 MSIX 包身份的桌面应用。当前 Inno 安装的项目设置 `WindowsPackageType=None`，因此这条原生 OCR 路径标为 Unsupported。 [Microsoft 文档](https://learn.microsoft.com/en-us/uwp/api/windows.media.ocr?view=winrt-26100) · [项目配置](../../desktop/src/Zhike.Desktop/Zhike.Desktop.csproj) |
| Windows App SDK `TextRecognizer` | 需要设备 NPU 和可用的系统识别模型，准备模型的 API 可以触发安装。当前样本和通用 S5 安装包没有可核实的支持能力。 [Microsoft 文档](https://learn.microsoft.com/en-us/windows/ai/apis/text-recognition) |
| PaddleOCR、OpenCV、ONNX Runtime | PaddleOCR 可以使用明确指定的本地模型路径。OpenCV 可以裁剪和增强图像，其 Tesseract 包装器仍需要外部引擎。ONNX Runtime 在 .NET Windows 支持本地 CPU 推理，仍需要已核验的检测、识别模型及预处理流程。本次 Linux 工作区未安装这三项，没有测量或启用这些提供方。 [PaddleOCR](https://www.paddleocr.ai/main/en/version3.x/pipeline_usage/OCR.html) · [OpenCV OCR](https://docs.opencv.org/4.x/d7/ddc/classcv_1_1text_1_1OCRTesseract.html) · [ONNX Runtime C#](https://onnxruntime.ai/docs/get-started/with-csharp.html) |

### 离线 OCR 可行性试验

用 Pillow 生成四张 360×112 像素的简易英文筛选条。背景色 `#f0f4f1`，胶囊色 `#d9fdd3`，边界 `(13,14,346,98)`、圆角半径 37。以 DejaVu Sans 42 px 在 `(40,30)` 绘制文字，颜色 `#142b23`。通过系统已有的 Tesseract 5.5.0 执行 `tesseract strip.png stdout -l eng --psm 7`。图像只在进程临时目录，测试结束删除。该 Linux 安装仅提供 `eng`、`osd`，未实测中文识别。

| 图像的已知上下文 | 绘制文字 | OCR 输出 | 单次耗时 | 分类 |
| --- | --- | --- | ---: | --- |
| 有独立官方群组控件证据 | `Groups 14` | `Groups 14` | 179.60 ms | 群组筛选候选 |
| 自定义列表，同一张像素图 | `Groups 14` | `Groups 14` | 246.61 ms | 未核实 |
| 拼写相似的干扰 | `Group5 14` | `Group5 14` | 85.18 ms | 未核实 |
| 未读筛选 | `Unread 14` | `Unread 14` | 81.32 ms | 未核实 |

仅在独立结构证据指向当前官方群组控件、且 OCR 完整匹配 `Groups(?: [0-9]{1,5})?` 时产生候选。徽标数字没有被当作群组总数。所有样本的群组身份均为空。实际适配器仍需用独立机器证据核验 JID。视觉结果没有触发点击、写库或监测权限。S5 当前未启用视觉识别提供方。试验不采集真实图像或启动外部服务。
