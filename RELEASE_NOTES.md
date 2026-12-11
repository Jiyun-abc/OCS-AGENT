# OCS AGENT 3.11.1-community.6

DeepSeek API 接入与 WorkBuddy 连接体验更新。完整功能见 [README](README.md)，历史变更见 [更新日志](CHANGELOG.community.md)。

> 项目名称已更新为 OCS AGENT；安装包、可执行文件和应用数据目录保留 `OCS Desktop Community` 名称以兼容旧版本。

## 本次更新

### 新增

- **DeepSeek API**：在 Agent 答题设置中选择 DeepSeek API，输入自己的 API Key；支持 `deepseek-flash` 和 `deepseek-v4-pro`，可分别设置主答/复核模型与推理强度。含题图的练习请使用 `deepseek-flash`。
- **WorkBuddy 一键安装**：已装 WorkBuddy 桌面客户端但缺少 CLI 时，可按提示从腾讯官方源下载、校验并安装。
- **WorkBuddy 浏览器授权**：首次连接自动打开腾讯国内站授权页；国际站或企业账号可使用终端登录。

### 修复

- 超星作业/测验的多空富文本填空回填，支持同源 iframe，并按空位顺序核验。
- 专用浏览器视口随窗口尺寸和 Windows DPI 调整，修复缩放异常和页面留白。
- WorkBuddy CLI 检测兼容未刷新的 `PATH` 和 Windows 官方安装目录。

## 验证

- 230 项自动化测试通过，3 项跳过；类型检查和 Lint 通过。
- 已验证 2/3/5 空位回填、100%/125%/150% DPI 视口、便携包启动和 ZIP 完整性。
- 真实 DeepSeek API 账号调用、真实 WorkBuddy 首次安装/授权仍待实测。

## 下载

- 安装包：`ocs-desktop-community-3.11.1-community.6-win-x64.exe`
- 便携版：`ocs-desktop-community-3.11.1-community.6-win-x64.zip`
- 校验：`SHA256SUMS.txt`；本版本未签名，Windows SmartScreen 可能提示，处理步骤见 [未签名版本安装指南](docs/unsigned-install.md)

## 安装

Windows 10/11 x64。安装包已内置 Electron、ScriptCat、Python 3.12、faster-whisper、PyAV 和 `small.en` 模型；无需安装 Node.js、pnpm、Python 或 uv。首次启动需联网下载 Chrome for Testing。Agent 答题使用自己的超星账号和智能体账号/API Key。

本版本未签名，安装时可能遇到 SmartScreen 拦截或其他安装问题，请查看 [未签名版本安装指南](https://github.com/Jiyun-abc/OCS-AGENT/blob/main/docs/unsigned-install.md)。
