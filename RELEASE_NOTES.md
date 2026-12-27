# OCS AGENT v3.11.1-community.9

**从 community.8 或更早的正式版升级，请先手动下载本版。** 安装后，今后可直接在「帮助 → 检查更新」查看并安装 OCS-AGENT 新版本。

## 新增与调整

- **手动检查。** 显示当前版本、最新正式版、更新说明和下载大小。可随时取消下载，也可打开发行页查看详情。
- **启动检查。** 在「设置 → 通用设置 → 基本设置」开启「自动检查更新」。默认关闭，重启后保留选择。开启后每次启动检查一次，下载和安装分别需要确认。
- **帮助菜单。** 「查看通知」「软件官网」「原项目更新日志」已归入可折叠的「原项目通知」，继续提供 OCS Desktop 原项目的信息。「Agent 答题更新日志」仍在第一层。点击左上角图标可打开 OCS-AGENT 仓库。

## 问题修复

- 修复社区版缺少原项目更新配置时跳过检查的问题。软件更新只查询本仓库的正式发行版，不会用同版或旧版覆盖当前程序。
- 网络连接失败、GitHub 限流、仓库信息异常和缺少匹配的更新包时分别提示原因。下载后和安装前均检查文件大小与 SHA-256，校验失败时停止安装。
- 启动时发现新版本，优先显示更新提示，避免与原项目公告同时弹出。

## 兼容性与升级

适用于 Windows 10/11 x64。请先保存工作、结束运行中的任务并退出旧版。数据目录仍为 `OCS Desktop Community`，无需手动迁移。首次启动需联网下载 Chrome for Testing。

| 使用方式 | 本次从旧正式版升级 | 以后在应用内更新 |
| --- | --- | --- |
| 安装版 | 运行下方 EXE 安装包 | 下载校验后选择「退出并安装」 |
| 便携版 | 将 ZIP 完整解压到新目录，打开 `OCS Desktop Community.exe` | 选择「解压并重启」，程序会在同级新目录启动并保留旧版 |

便携版应用内更新需要 Windows 自带的 `tar.exe`、上级目录写入权限及足够空间。旧的自定义更新源和允许降级设置不再生效。其他平台及开发环境可在提示中打开发行页。

## 下载与安装

**[未签名版本安装指南](https://github.com/Jiyun-abc/OCS-AGENT/blob/v3.11.1-community.9/docs/unsigned-install.md)**

Windows 安装包未签名。请从本发行页下载，核对文件名和 SHA-256，遵守设备的安全策略。

| 文件 | 用途 |
| --- | --- |
| `ocs-desktop-community-3.11.1-community.9-win-x64.exe` | Windows x64 安装包 |
| `ocs-desktop-community-3.11.1-community.9-win-x64.zip` | Windows x64 便携版 |
| `OCS-AGENT-3.11.1-community.9-source.zip` | 本标签完整项目源码，含测试、锁文件、文档和构建脚本 |
| `SHA256SUMS.txt` | 以上三个文件的 SHA-256 校验值 |

[完整更新日志](https://github.com/Jiyun-abc/OCS-AGENT/blob/v3.11.1-community.9/CHANGELOG.community.md) · [操作指南](https://github.com/Jiyun-abc/OCS-AGENT/blob/v3.11.1-community.9/docs/answering-v2.1.md) · [与上一版比较](https://github.com/Jiyun-abc/OCS-AGENT/compare/v3.11.1-community.8...v3.11.1-community.9)
