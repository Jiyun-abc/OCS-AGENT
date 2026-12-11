# OCS AGENT

OCS AGENT 是基于 [OCS Desktop 3.11.1](https://github.com/ocsjs/ocs-desktop/tree/a112afc7a0a0f8a9a5040e38366e1b548f5392e9) 的社区分支，增加了超星练习的 Agent 答题。连接由使用者自己的账号或 API Key 完成。本仓库与发布包不包含任何作者的账号、API Key、Cookie 或超星登录态。请在课程允许使用 AI 的练习中使用。

本项目为社区维护的非官方分支，与 OpenAI、DeepSeek、腾讯、TRAE、超星无隶属关系。

> OCS AGENT 是项目名称；安装包、可执行文件和应用数据目录仍沿用 `OCS Desktop Community`，以兼容已有用户数据。

[OCS AGENT 更新日志](CHANGELOG.community.md) · [OCS Desktop 原版更新日志](CHANGELOG.md)

## 最近更新

- 2026-12-11：新增 DeepSeek API；WorkBuddy CLI 一键安装与国内站授权；修复多空填空、DPI 缩放和 CLI 检测。详见 [更新日志](CHANGELOG.community.md)。

## 功能

- Agent 答题：Codex、WorkBuddy、TRAE、OpenAI API、DeepSeek API
- 题型：单选、多选、判断、填空、主观、连线、阅读理解、听力
- 流程：识别、作答、复核、逐题审核、回填、自动/人工提交、下一任务点导航
- 专用浏览器与超星登录态隔离；听力题本机转写
- 用量统计与脱敏诊断导出

## 功能演示

<p align="center">
  <img src="docs/demo/agent-answering-demo.gif" width="820" alt="OCS AGENT Agent 答题流程演示">
</p>

演示为实际界面录屏：从首页欢迎弹窗打开「Agent 答题教程」，依次浏览 5 个步骤。完整操作见 [Agent 答题文档](docs/answering-v2.1.md)。

| 1. 打开 Agent 答题面板 | 2. 在专用浏览器打开练习 |
| --- | --- |
| <a href="docs/demo/agent-guide-open-agent.png"><img src="docs/demo/agent-guide-open-agent.png" width="420" alt="打开 Agent 答题面板"></a> | <a href="docs/demo/agent-guide-open-exercise.png"><img src="docs/demo/agent-guide-open-exercise.png" width="420" alt="在专用浏览器打开练习"></a> |
| **3. 连接答题智能体** | **4. 识别题目并开始答题** |
| <a href="docs/demo/agent-guide-connect-agent.png"><img src="docs/demo/agent-guide-connect-agent.png" width="420" alt="连接答题智能体"></a> | <a href="docs/demo/agent-guide-start-answering.png"><img src="docs/demo/agent-guide-start-answering.png" width="420" alt="识别题目并开始答题"></a> |
| **5. 核对答案并提交** | **完成** |
| <a href="docs/demo/agent-guide-review-and-submit.png"><img src="docs/demo/agent-guide-review-and-submit.png" width="420" alt="核对答案并提交"></a> | 看到「等待手动提交」后，在专用浏览器核对、补答并提交，再回到 OCS 查询提交回执。 |

> 截图为软件内教程示意，实际界面以当前版本为准。

## 安装 Windows 版

1. 在 GitHub Releases 下载文件名以 `-win-x64.exe` 结尾的安装包，双击安装。Windows 10/11 x64 可使用此版本。首次打开 OCS AGENT 时请保持联网，软件会自动下载并校验所需的 Chrome for Testing。
2. 安装包自带 Electron、ScriptCat 扩展、听力转写用的 Python 及 `small.en` 模型。安装程序会检查原生运行库，必要时从 Microsoft 获取 Visual C++ 运行库，Windows 可能要求确认安装。用户无需另装 Node.js、pnpm、Python 或 uv。
3. 在专用浏览器登录自己的超星账号。如果需要 Agent 答题，按下文连接自己的智能体。OpenAI 和 DeepSeek 使用各自的 API Key，Codex、WorkBuddy 和 TRAE 使用各服务商的官方 CLI 登录。

`-win-x64.zip` 是便携版，解压整个目录后打开程序。若电脑缺少 Visual C++ x64 运行库，请使用 exe 安装版。

### 未签名版本与 SmartScreen

当前安装包没有代码签名，Windows 可能提示「未知发布者」或「Windows 已保护你的电脑」。这是未签名软件的预期提示，不代表检测到病毒；只从官方 Release 页面下载即可。

- **Windows 已保护你的电脑**：点 **更多信息** → **仍要运行**。
- **无法验证发布者**：点 **运行**，随后在 UAC 窗口点 **是**。
- **窗口里没有「仍要运行」**：通常是 Windows 11 的智能应用控制或组织策略拦截，按指南临时关闭后重试。

浏览器提示「此文件不常下载」时选择 **保留**；便携版需先「属性 → 解除锁定」再解压。完整说明见 [未签名版本安装指南](docs/unsigned-install.md)。

## 连接智能体

在浏览器分身中打开 **Agent 答题 → 答题智能体和复核设置**，选择智能体，并点击 **一键连接**。

| 智能体       | 首次准备                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WorkBuddy    | Windows x64 上，选择 WorkBuddy 时若已装桌面客户端但缺少 CLI，OCS AGENT 会询问是否一键安装。也可单独安装 [WorkBuddy Code CLI](https://www.codebuddy.cn/docs/cli/installation)（`codebuddy` 命令）。首次连接时，OCS AGENT 会打开腾讯国内站授权页，授权完成后自动验证连接。国际站和企业域名用户可在 Windows 上选择 **使用终端登录**，也可以复制终端登录命令。 |
| TRAE         | 需要 [TRAE 中国版企业旗舰版账号](https://docs.trae.cn/cli_about-trae-code-cli-2)，并单独安装 [TRAE CLI 2.0](https://docs.trae.cn/cli_get-started-with-trae-cli-2)。                                                                                                                                                                                        |
| Codex        | 安装 [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) 或使用支持 App Server 的本机 Codex。按登录窗口提示用 ChatGPT 账号授权。                                                                                                                                                                                                                         |
| OpenAI API   | 创建 [OpenAI API Key](https://platform.openai.com/api-keys)，在设置中输入。API 使用按 API 项目计费。                                                                                                                                                                                                                                                       |
| DeepSeek API | 创建 [DeepSeek API Key](https://platform.deepseek.com/api_keys)，在设置中输入。API 按账户计费。含题图的练习使用 `deepseek-flash`，`deepseek-v4-pro` 支持文字输入。                                                                                                                                                                                         |

在 Windows 上，Codex 和 TRAE 的 **一键连接** 会在需要登录时打开 PowerShell。也可以复制终端登录命令手动执行。一键连接会发一道内置测试题，并在答案通过校验后保存当前智能体和模型。测试可能消耗账号用量。正式答题需单独同意发送题面数据。OpenAI 和 DeepSeek 的 API Key 分别使用系统凭证存储支持的加密机制保护。WorkBuddy 和 TRAE 使用同一登录账号下独立于日常工作环境的 CLI 配置目录。

OCS AGENT 使用独立的应用数据目录 `OCS Desktop Community`（沿用旧名称以兼容已有数据）和本地回环端口 `15329`。发布包通过本仓库的 Releases 页面分发；默认不启用自动更新，请按需下载新版。完整操作和构建说明见 [Agent 答题](docs/answering-v2.1.md)。项目保留上游与第三方许可，见 [LICENSE](LICENSE) 及 [第三方声明](packages/app/LICENSES)。

## 隐私与数据

- 源码与发布包不包含作者的账号、API Key、Cookie、超星登录态或本机路径。
- 所有使用者均使用自己的超星账号和 Agent 账号。OpenAI 和 DeepSeek 的 API Key 仅加密保存在使用者本机。
- 超星登录态保存在本机的专用浏览器 profile。Windows 下为 `%APPDATA%\OCS Desktop Community\answering\profiles`；macOS/Linux 为 Electron 对应的 userData 目录。
- Codex、WorkBuddy、TRAE 使用使用者本机的官方 CLI 登录目录，不在本项目仓库或发布包内。
- 清理本机数据：退出软件后删除应用数据目录即可。Windows 下如想保留内置浏览器，可只保留 `%APPDATA%\OCS Desktop Community\bin\chrome`。
- 如与他人共用同一个 Windows 账户，还应退出 Codex 登录，并清除 `~/.ocs-workbuddy-code`、`~/.ocs-trae-code`，避免下一位使用者沿用原账号。

完整说明见 [隐私政策](docs/privacy.md)。

## 下载与代码签名

最新安装包见 [GitHub Releases](https://github.com/Jiyun-abc/OCS-AGENT/releases)。

### 代码签名状态

[SignPath Foundation](https://signpath.org/) 的免费代码签名申请未通过，原因是项目目前的公开知名度和外部背书不足。当前 Windows 安装包**未签名**，Windows SmartScreen 可能提示。

后续 Release 会附带 `SHA256SUMS.txt` 和 GitHub Actions build provenance attestation。当前版本可计算 SHA256，并与 Release 页面的 `SHA256SUMS.txt` 对照：

```powershell
Get-FileHash .\ocs-desktop-community-<version>-win-x64.exe -Algorithm SHA256
```

带 attestation 的版本可以用 GitHub CLI 验证：

```powershell
gh attestation verify .\ocs-desktop-community-<version>-win-x64.exe --repo Jiyun-abc/OCS-AGENT
```

完整签名策略见 [Code Signing Policy](docs/code-signing-policy.md)。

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

Windows x64 发布构建在 Windows 上执行。构建机需要 Node.js 22 或以上、pnpm 10.21.0、uv 和 Windows 自带的 `curl.exe`。构建钩子会校验并准备内置扩展、嵌入式 Python 和听力模型，在打包前试加载模型。

```bash
pnpm install --frozen-lockfile
pnpm build
```

发布文件位于 `releases/`。可上传 exe 和 zip，构建调试文件与拆包目录保留在本地。

版本功能见 [发布说明](RELEASE_NOTES.md)。详细操作见 [Agent 答题文档](docs/answering-v2.1.md)，维护记录见 [HANDOVER.md](HANDOVER.md)。
