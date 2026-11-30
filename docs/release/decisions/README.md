# 产品与技术决定索引

| 状态 | 适用范围 | 决定及来源 |
| --- | --- | --- |
| 用户已确认 | 双 WS、客户建档、群成员及数据权限 | 以[业务契约](../business-contract-baseline.md)中的用户确认记录为准。[功能矩阵](../acceptance-matrix.md)跟踪各项接线、自动验证和实机结果。 |
| 用户已确认，S5 实施 | 登录复用 | 两个工作台各自授权。复制认证资料的历史方案已废弃；当前同账号单次扫码复用为 Unsupported。[RD02 历史决定](RD02-authenticated-profile-boundary.md) · [S4 实施边界](../../development/v3-s4-shared-auth-profile.md) |
| 已实施 | 迁机和回退 | 设备包使用现有业务白名单，完整库升级另走 SQLite 校验和与升级前备份。已验证在备份副本上回到旧版。[RD09 决定](RD09-device-package-v2.md) · [S5 回退验证](../../development/v3-s5-migration-lineages.md) |
| 已实施，实机待验 | 专用 WS 群身份 | 从授权群组列表和可归属的稳定群标识取得身份。群名称、头像、未读数或 OCR 仅辅助分类。启用监测另行选择目标。[实机验收](../../development/v3-s5-windows-acceptance.md) |
| 待业务决定 | 普通 WS 仅有当前可见私聊片段 | 当前保留已授权的可见原文和采集进度。自动画像要求历史完整、身份唯一和内容指纹有效。若需增加“仅按选中片段人工审核”的操作，应单独确定显示范围、证据和用途。此提案未启用。 |
| 待正式授权 | 生产部署 | main、P29、生产 AI、自动建档与回写、正式发布均冻结。隔离安装包沿私有 S5 更新通道交付。[发布流程](../../release-process.md) |
