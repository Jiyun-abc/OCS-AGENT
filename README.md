# OCS AGENT

OCS AGENT 是面向超星章节练习的桌面助手，基于 [OCS Desktop 3.11.1](https://github.com/ocsjs/ocs-desktop/tree/a112afc7a0a0f8a9a5040e38366e1b548f5392e9)。在专用浏览器中打开课程，连接自己的智能体，即可识别题目、复核并回填答案。阅读题可在同章内跨页查找原文，英语听力在本机转写。默认由你核对后提交，也可开启自动提交，逐份核对测验回执并继续翻页。

[下载 Windows x64 版](https://github.com/Jiyun-abc/OCS-AGENT/releases/latest) · [安装与升级](#安装-windows-版) · [操作指南](docs/answering-v2.1.md)

请仅在课程允许使用 AI 的练习中使用。

本项目为社区维护的非官方分支，与 OpenAI、DeepSeek、腾讯、TRAE、超星无隶属关系。

> OCS AGENT 是项目名称；安装包、可执行文件和应用数据目录仍沿用 `OCS Desktop Community`，以兼容已有用户数据。

[OCS AGENT 更新日志](CHANGELOG.community.md) · [OCS Desktop 原版更新日志](CHANGELOG.md)

## [v3.11.1-community.9](https://github.com/Jiyun-abc/OCS-AGENT/releases/tag/v3.11.1-community.9) · 2026-12-27

- 打开 **帮助 → 检查更新**，从本仓库获取最新正式版。新版支持查看发行说明、取消下载和校验更新包。
- 打开 **设置 → 通用设置 → 自动检查更新** 可启用启动检查。开关默认关闭，下载和安装前都会征求确认。
- **帮助 → 原项目通知** 可展开查看原项目的通知、官网和更新日志。社区版的 **Agent 答题更新日志** 仍在帮助菜单第一层。

[本版发行说明](RELEASE_NOTES.md) · [未签名版本安装指南](docs/unsigned-install.md)

## 功能

- 可连接 Codex、WorkBuddy、TRAE、OpenAI API 和 DeepSeek API，支持独立复核、逐题审核和保留已有答案。
- 支持单选、多选、判断、填空、主观、连线、排序、简答、翻译、阅读理解和听力。排序题可在审核时逐位调整。
- 支持按题型设置审核方式，单独指定含听力测验的提交方式。多份测验无法区分表单时需逐份手动提交。
- 专用浏览器隔离超星登录态。面板提供用量统计、自动答题摘要和脱敏诊断导出。

## 功能演示

以下为软件内「Agent 答题教程」的 5 个步骤，完整操作见 [Agent 答题文档](docs/answering-v2.1.md)。

| 1. 打开 Agent 答题面板 | 2. 在专用浏览器打开练习 |
| --- | --- |
| <a href="docs/demo/agent-guide-open-agent.png"><img src="docs/demo/agent-guide-open-agent.png" width="420" alt="打开 Agent 答题面板"></a> | <a href="docs/demo/agent-guide-open-exercise.png"><img src="docs/demo/agent-guide-open-exercise.png" width="420" alt="在专用浏览器打开练习"></a> |
| **3. 连接答题智能体** | **4. 识别题目并开始答题** |
| <a href="docs/demo/agent-guide-connect-agent.png"><img src="docs/demo/agent-guide-connect-agent.png" width="420" alt="连接答题智能体"></a> | <a href="docs/demo/agent-guide-start-answering.png"><img src="docs/demo/agent-guide-start-answering.png" width="420" alt="识别题目并开始答题"></a> |
| **5. 核对答案并提交** | **完成** |
| <a href="docs/demo/agent-guide-review-and-submit.png"><img src="docs/demo/agent-guide-review-and-submit.png" width="420" alt="核对答案并提交"></a> | 人工提交时，在专用浏览器核对、补答并提交，再回到面板查询提交回执。自动提交时，确认成功后会继续下一任务点。 |

> 截图为软件内教程示意，实际界面以当前版本为准。

## 安装 Windows 版

**从 community.8 或更早的正式版升级，请先手动下载本版。** 保存工作并退出旧版后，安装版可直接运行新版安装包，便携版请完整解压到新目录。沿用原数据目录，无需手动迁移。

1. 在 [GitHub Releases](https://github.com/Jiyun-abc/OCS-AGENT/releases/latest) 下载文件名以 `-win-x64.exe` 结尾的安装包，双击安装。Windows 10/11 x64 可使用此版本。首次打开 OCS AGENT 时请保持联网，软件会自动下载并校验所需的 Chrome for Testing。
2. 安装包自带 Electron、ScriptCat 扩展、听力转写用的 Python 及 `small.en` 模型。安装程序会检查原生运行库，必要时从 Microsoft 获取 Visual C++ 运行库，Windows 可能要求确认安装。用户无需另装 Node.js、pnpm、Python 或 uv。
3. 在专用浏览器登录自己的超星账号。如果需要 Agent 答题，按下文连接自己的智能体。OpenAI 和 DeepSeek 使用各自的 API Key，Codex、WorkBuddy 和 TRAE 使用各服务商的官方 CLI 登录。

`-win-x64.zip` 是便携版，解压整个目录后打开程序。若电脑缺少 Visual C++ x64 运行库，请使用 exe 安装版。

当前 Windows 版未签名，详见[未签名版本安装指南](docs/unsigned-install.md)。下载后请先[核对 SHA-256](#下载与代码签名)。如遇 Windows SmartScreen 提示，请核对文件来源和系统提示，遵守设备的安全策略。

## 检查和安装更新

从 community.9 开始，**帮助 → 检查更新** 只读取 OCS-AGENT 的 GitHub 正式发行版。开启 **设置 → 通用设置 → 基本设置 → 自动检查更新** 后，每次启动检查一次。旧的自定义更新源和降级选项不再生效。

1. 在更新窗口查看变更和文件大小，选择 **下载更新**。若连接失败，请检查网络或代理后重试。
2. 下载后和安装前，程序都会检查文件大小及 SHA-256。校验通过后，保存工作并结束正在运行的任务。
3. 安装版选择 **退出并安装**。便携版选择 **解压并重启**，新版会在同级新目录启动，旧目录保留。此操作需要 Windows 自带的 `tar.exe`、上级目录写入权限和足够空间。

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

OCS AGENT 使用独立的应用数据目录 `OCS Desktop Community`（沿用旧名称以兼容已有数据）和本地回环端口 `15329`。完整操作和构建说明见 [Agent 答题](docs/answering-v2.1.md)。项目保留上游与第三方许可，见 [LICENSE](LICENSE) 及 [第三方声明](packages/app/LICENSES)。

## 审核与提交

打开 **Agent 答题 → 答题智能体和复核设置 → 全局审核与提交**，设置回填前是否人工确认、是否保留已有答案，以及提交方式。展开 **高级设置**，可单独调整听力题回填和含听力测验的提交方式。点击 **保存设置** 一并保存。

- 首次配置时，听力的两项设置均跟随全局。从 community.6 正式版升级时保留听力逐题确认和人工提交的行为。如需联动，选择 **跟随全局**。
- 混合测验按题型分别确认，整份按听力设置提交。复核有分歧时需人工定稿。音频读取或转写失败、有题目未完成时需人工处理。
- 若显示 **等待核实提交结果**，请先在浏览器检查成绩或完成状态，再点 **查询提交回执**，避免重复提交。连续翻页已通过离线页面测试，真实课程页面仍待验证。

## 隐私与数据

- 同章文稿索引仅用于当前浏览器标签。授权答题后，匹配的原文和听力转写文本会随相应题面发送给所选答题和复核服务。
- 系统安全存储可用时，每个分身在本机加密保留最近一次自动答题摘要。恢复摘要不会恢复提交权限。
- 源码与发布包不包含作者的账号、API Key、Cookie、超星登录态或本机路径。
- 所有使用者均使用自己的超星账号和 Agent 账号。OpenAI 和 DeepSeek 的 API Key 仅加密保存在使用者本机。
- 超星登录态保存在本机的专用浏览器 profile。Windows 下为 `%APPDATA%\OCS Desktop Community\answering\profiles`；macOS/Linux 为 Electron 对应的 userData 目录。
- Codex、WorkBuddy、TRAE 使用使用者本机的官方 CLI 登录目录，不在本项目仓库或发布包内。
- 清理本机数据：退出软件后删除应用数据目录即可。Windows 下如想保留内置浏览器，可只保留 `%APPDATA%\OCS Desktop Community\bin\chrome`。
- 如与他人共用同一个 Windows 账户，还应退出 Codex 登录，并清除 `~/.ocs-workbuddy-code`、`~/.ocs-trae-code`，避免下一位使用者沿用原账号。

完整说明见 [隐私政策](docs/privacy.md)。

## 下载与代码签名

[最新发行版](https://github.com/Jiyun-abc/OCS-AGENT/releases/latest) 提供 Windows x64 安装包、便携包、完整源码包和 `SHA256SUMS.txt`。当前 Windows 安装包**未签名**。在下载目录运行以下命令，将输出与校验文件中同名文件的 SHA-256 对照。

```powershell
Get-FileHash .\ocs-desktop-community-3.11.1-community.9-win-x64.exe -Algorithm SHA256
```

还可使用 GitHub CLI 验证 GitHub Actions 构建来源。

```powershell
gh attestation verify .\ocs-desktop-community-3.11.1-community.9-win-x64.exe --repo Jiyun-abc/OCS-AGENT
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

发布文件位于 `releases/`。发布工作流从同一标签生成完整源码 ZIP，并为安装包、便携包和源码包生成 SHA-256 校验值及构建来源证明。

版本功能见 [发布说明](RELEASE_NOTES.md)。详细操作见 [Agent 答题文档](docs/answering-v2.1.md)，维护记录见 [HANDOVER.md](HANDOVER.md)。
