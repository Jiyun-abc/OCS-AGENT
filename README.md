# OCS Desktop Community

基于 [OCS Desktop 3.11.1](https://github.com/ocsjs/ocs-desktop/tree/a112afc7a0a0f8a9a5040e38366e1b548f5392e9) 的社区分支，增加了超星练习的 Agent 答题。四种连接均由使用者自己的账号或 API Key 完成；本仓库与发布包不包含任何作者的账号、API Key、Cookie 或超星登录态。请在课程允许使用 AI 的练习中使用。

本项目为社区维护的非官方分支，与 OpenAI、腾讯、TRAE、超星无隶属关系。

## 连接智能体

在浏览器分身中打开 **Agent 答题 → 答题智能体和复核设置**，选择智能体，并点击 **一键连接**。

| 智能体 | 首次准备 |
| --- | --- |
| WorkBuddy | 安装 [WorkBuddy Code CLI](https://www.codebuddy.cn/docs/cli/installation)。在 PowerShell 中选择登录方式并完成授权，再按 `Ctrl+D` 退出 WorkBuddy CLI，OCS 会自动测试连接。 |
| TRAE | 需要 [TRAE 中国版企业旗舰版账号](https://docs.trae.cn/cli_about-trae-code-cli-2)，并单独安装 [TRAE CLI 2.0](https://docs.trae.cn/cli_get-started-with-trae-cli-2)。 |
| Codex | 安装 [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) 或使用支持 App Server 的本机 Codex。按登录窗口提示用 ChatGPT 账号授权。 |
| OpenAI API | 创建 [OpenAI API Key](https://platform.openai.com/api-keys)，在设置中输入。API 使用按 API 项目计费。 |

在 Windows 上，选中 Codex、WorkBuddy 或 TRAE 后点击 **一键连接**，OCS 会在需要登录时打开 PowerShell 并启动对应的登录流程。也可以复制终端登录命令手动执行。一键连接会发一道内置测试题，并在答案通过校验后保存当前智能体和模型。测试可能消耗账号用量。正式答题需单独同意发送题面数据。OpenAI API Key 由系统凭证存储支持的加密机制保护。WorkBuddy 和 TRAE 使用同一登录账号下独立于日常工作环境的 CLI 配置目录。

社区版使用独立的应用数据目录 `OCS Desktop Community` 和本地回环端口 `15329`。发布包通过本仓库的 Releases 页面分发；社区版默认不启用自动更新，请按需下载新版。完整操作和构建说明见 [Agent 答题](docs/answering-v2.1.md)。项目保留上游与第三方许可，见 [LICENSE](LICENSE) 及 [第三方声明](packages/app/LICENSES)。

## 隐私与数据

- 源码与发布包不包含作者的账号、API Key、Cookie、超星登录态或本机路径。
- 所有使用者均使用自己的超星账号和 Agent 账号；OpenAI API Key 仅保存在使用者本机，并由系统凭证加密机制保护。
- 超星登录态保存在本机的专用浏览器 profile。Windows 下为 `%APPDATA%\OCS Desktop Community\answering\profiles`；macOS/Linux 为 Electron 对应的 userData 目录。
- Codex、WorkBuddy、TRAE 使用使用者本机的官方 CLI 登录目录，不在本项目仓库或发布包内。
- 清理本机数据：退出软件后删除应用数据目录即可。Windows 下如想保留内置浏览器，可只保留 `%APPDATA%\OCS Desktop Community\bin\chrome`。
- 如与他人共用同一个 Windows 账户，还应退出 Codex 登录，并清除 `~/.ocs-workbuddy-code`、`~/.ocs-trae-code`，避免下一位使用者沿用原账号。

## 初始化项目依赖

### 方式一：一键环境初始化（推荐）

使用环境构建脚本，自动完成 Node.js（>= 22）、pnpm（>= 10）的检测与安装，并配置 Electron 国内镜像源后安装依赖：

```bash
# macOS / Linux / Windows Git Bash
pnpm setup            # 或 bash ./scripts/setup.sh

# Windows PowerShell
powershell -ExecutionPolicy Bypass -File ./scripts/setup.ps1
```

可选环境变量：

```bash
# Node.js 下载镜像（国内加速）
export NODEJS_MIRROR=https://npmmirror.com/mirrors/node

# 禁用 Electron 国内镜像（默认使用 npmmirror）
export ELECTRON_MIRROR=off
```

### 方式二：手动安装

```bash
# 启用 Corepack（Node.js 自带的包管理器管理工具，会自动识别 packageManager 字段安装对应版本的 pnpm）
corepack enable

# 安装依赖
pnpm install --frozen-lockfile
```

## 运行

一键启动开发环境（同时运行 common 编译、Web 开发服务器、Electron 主进程）：

```bash
pnpm dev
```

首次运行前请执行 `pnpm --filter @ocs-desktop/common build`。设置和连接功能在 Electron 桌面窗口内使用。

## 打包

```bash
pnpm build
```

## 注意

内置浏览器（Chrome for Testing 137）不随安装包分发，首次启动会从公开下载源获取并校验 SHA256。开发与打包前无需手动放置 Chromium。

维护、变更清单与交接说明见 [HANDOVER.md](HANDOVER.md)。版本功能与使用方法见 [RELEASE_NOTES.md](RELEASE_NOTES.md)。
