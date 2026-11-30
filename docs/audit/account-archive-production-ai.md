# 账号级私聊模型分析与证据补档

基线 `06f1237c7c8ea919ec682daa96badd20c5d493e5`。生产桌面的普通账号采集器使用独立的模型授权。用户可在同一工作台的 AI 助手开启或关闭。只有启用采集、当前配对通过核验、已有唯一专用群成员客户的私聊能领取分析任务。各账号共用一个模型调用槽。服务商通过桌面原生桥接读取当前用户已配置的凭据。

归档只为可用文字建立行引用。每批最多 20 条、8000 字，单条超过 2000 字、转发、引用及无法归属的文本不进入模型。检查点按归档、会话和已匹配客户隔离；三次未完成的尝试停止自动重试。提交时重新核对配对世代、客户匹配及输入消息。模型输出需通过字段结构和原文校验。客户原话和可核对的相邻问答均可构成证据。人工锁定或已有值保留。没有可靠信息时，各项资料保持空白。

旧版本可在没有资料时写入股民 false。界面和导出只把有来源或有明确确认标识的否定显示为“否”。旧数据保留。归档授权、模型授权可分别关闭，隔离审核中心和生产 Worker 维持原有门禁。

## 验证

- `resources/app/node.exe --test tests/profile-unknown.test.cjs tests/customer-governance-core.test.cjs tests/hot-chat-profile-core.test.cjs tests/ordinary-dialog-filing.test.cjs tests/smart-import-classification.test.cjs`
- `resources/app/node.exe tests/inline-archive-packaged.mjs <完整桌面构建目录>`
- 包内双账号合成验收涵盖并发采集、首页连接状态、缺失授权、字段证据、人工值保护、收回授权后的迟到回包、独立停止、重启及幂等。
- 单次真实模型连通检查仅使用合成兴趣自述，服务商返回通过结构校验的兴趣字段。真实客户覆盖与新增量需按实际归档回执计数。