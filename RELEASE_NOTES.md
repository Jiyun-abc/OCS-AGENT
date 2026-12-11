# OCS Desktop Community 3.11.1-community.5

> 基于 OCS 助手（OCS Desktop）的社区分支，为超星章节练习增加 Agent 自动答题。

## 项目来源与声明

- 本软件修改自 **OCS 助手 / OCS Desktop**，原仓库：<https://github.com/ocsjs/ocs-desktop>
- 上游基线：**OCS Desktop 3.11.1**，提交 `a112afc7a0a0f8a9a5040e38366e1b548f5392e9`
- 超星识别与提交回执信号参考 **OCS 脚本版 5.6.8**：<https://github.com/ocsjs/ocsjs>
- 本项目为非官方社区分支，与 OCS、OpenAI、腾讯、TRAE、超星均无隶属关系。
- 本项目保留上游 MIT 许可与第三方声明，详见仓库根目录 `LICENSE` 与 `packages/app/LICENSES/`。

## Vibe Coding 声明

本版本的修改与新增功能使用 **vibe coding（AI 辅助的自然语言驱动开发）** 完成。代码经过 TypeScript 类型检查、ESLint/Prettier、自动化测试和人工审查，但 AI 生成代码仍可能存在未覆盖的边界情况。

请在课程允许使用 AI 的练习中使用，并自行核对答案、提交结果和账号用量。因使用本软件产生的课程成绩、账号状态或费用风险，由使用者自行承担。

## 安装包内容

Windows x64 发布包已内置运行所需组件，普通用户无需安装开发环境：

- Electron 运行时
- ScriptCat 扩展
- Python 3.12
- faster-whisper、PyAV 与 `small.en` 模型
- 应用本体与听力转写脚本

因此，用户不需要安装 Node.js、pnpm、Python 或 uv。

首次启动仍需联网，应用会自动下载并校验约 **163 MiB** 的 Chrome for Testing。使用 Agent 答题时，用户仍需要自己的服务账号或 API Key；Codex、WorkBuddy、TRAE 还需要各自官方的 CLI。

## 本次新增功能

### 1. Agent 答题面板

在浏览器分身的右侧面板新增 **Agent 答题** 入口，支持：

- 打开答题专用浏览器
- 刷新并选择已登录超星、已打开练习的标签页
- 选择答题智能体并一键连接
- 选择主答模型、思考强度、复核模型、复核轮次和并发数
- 逐题人工审核、复核分歧处理、冲突定稿
- 手动提交 / 自动提交
- 提交回执查询、下一任务点导航
- 当页用量与当次任务总用量统计
- 脱敏诊断导出

### 2. 四种智能体连接

所有连接均使用使用者自己的账号或 API Key，不包含作者账号、Key 或登录态。

| 智能体 | 计费/额度 | 首次准备 |
| --- | --- | --- |
| Codex | ChatGPT 登录额度 | 安装 Codex CLI 或支持 App Server 的本机 Codex，按提示登录 |
| WorkBuddy | 腾讯订阅积分 | 安装 WorkBuddy Code CLI，在 PowerShell 中完成授权 |
| TRAE | TRAE 企业旗舰版额度 | 安装 TRAE 中国版 CLI 2.0，使用有 CLI 权限的企业旗舰版账号 |
| OpenAI API | API 账户按量计费 | 在面板中输入自己的 OpenAI API Key |

Windows 上，CLI 类智能体未登录时，点击 **一键连接** 会自动打开 PowerShell 登录窗口，登录成功后自动重试连接。也可以复制终端登录命令手动执行。

### 3. 专用浏览器与独立登录态

- 答题使用独立的 Chromium profile，与普通浏览器分身隔离。
- 首次启动会从国内镜像、Google 官方、OCS CDN 三级源下载内置 Chrome for Testing 137，并做 SHA256 校验。
- 超星登录态只保存在本机专用 profile，不进入仓库或发布包。

### 4. 支持的题型

- 单选、多选、判断
- 普通文本填空
- UEditor / 文本框 / 可编辑区域主观题
- 连线题
- 阅读理解（共享材料按小题识别）
- 听力题（本机转写，音频不保存到磁盘）

### 5. 运行控制与可靠性

- 页面与任务点自动识别，支持嵌套 iframe 和学校套壳页面
- 并发作答（Codex / WorkBuddy 可配置并发数）
- 复核模式：看初答核验 / 独立作答后比较
- 保留已有答案，避免覆盖用户已填写内容
- 提交前重新检查题面、答案和提交表单
- 提交回执持久化，防止重复点击与重启后重复提交
- 暂停 / 恢复 / 停止
- 跨域确认弹窗、多份待交测验等场景转人工处理
- 账号登录、额度、限流错误会暂停运行，避免继续消耗

### 6. 内置教程

- 欢迎页、新手引导、帮助菜单均可打开 **Agent 答题教程**
- 教程包含 5 步界面指引：打开面板、打开练习、连接智能体、开始答题、核对与提交

## 使用方法

### 快速上手

1. 下载并安装 `ocs-desktop-community-3.11.1-community.5-win-x64.exe`，或解压免安装 zip。安装包已内置 Electron、ScriptCat、Python、faster-whisper 和 `small.en` 模型，无需安装 Node.js、pnpm、Python 或 uv。
2. 打开软件，新建或打开一个浏览器分身。
3. 在分身右侧面板点击 **Agent 答题**。
4. 点击 **打开专用浏览器**，在新窗口登录超星并打开章节练习。
5. 回到面板点击 **刷新标签页**，选择标题对应的练习页。
6. 展开 **答题智能体和复核设置**，选择智能体，点击 **一键连接**。
   - CLI 智能体：按提示安装并登录官方 CLI。
   - OpenAI API：填入自己的 API Key。
7. 选择主答模型和思考强度；需要复核时设置复核轮次、模式和复核模型。
8. 点击 **保存设置**。
9. 阅读并勾选题面数据授权，先点 **仅识别** 检查题目，再点 **识别并答题**。
10. 默认是 **人工提交**：回填后到专用浏览器核对、补答并提交，再回面板点击 **查询提交回执**。
11. 如需自动提交，将提交方式改为 **自动提交**。自动提交只在识别到回执、确认题面和答案未变化时执行；遇到跨域弹窗或多份测验会转人工。

### 听力题

Windows x64 发布包已内置 Python 3.12、faster-whisper、PyAV 和 `small.en` 模型，可在本机直接转写。用户无需安装 Python 或 uv，也无需单独下载模型。exe 安装程序会检测并按需获取 Microsoft Visual C++ 运行库。源码开发环境的配置见 [听力章节测验](docs/answering-v2.1.md#听力章节测验)。

## 其他改动

### 社区版身份隔离

- 应用名：`OCS Desktop Community`
- 独立应用数据目录：`%APPDATA%\OCS Desktop Community`
- 本地回环端口：`15329`（避开上游 15319）
- 安装包、桌面条目、Linux 可执行文件名统一为社区版

### 隐私与安全

- OpenAI API Key 使用 Electron safeStorage（Windows DPAPI 等）加密保存，界面只读取“是否已保存”。
- Codex 子进程只透传运行必需的环境变量白名单，避免把用户其他 API Key/账号变量带入子进程。
- 删除答题浏览器时清理专用 profile，失败时后台重试。
- 诊断导出和事件日志只包含状态、汇总、用量、错误码，不包含题干、答案或 Key。
- 源码、文档、教程截图、构建产物中不包含作者账号、Key、Cookie、登录态或本机路径。
- `.gitignore` 增加 `.env.*`、`*.pem`、`*.pfx`、`*.key` 等敏感文件规则。

### UI 与通用修复

- 新增欢迎页、新手引导、帮助菜单的 Agent 教程入口
- 专用浏览器导航页固定显示超星入口
- 修复浏览器面板截图推流误停、画质/帧率切换不生效
- 修复文件夹递归删除、删除期间移动、批量拖拽顺序、复制/剪切/粘贴异常
- 补充 Vue 模板事件/ref 类型，保证 `vue-tsc` 类型检查通过

### 构建与发布

- 社区版默认关闭自动更新（`publish: null`，无 `app-update.yml` 时跳过检查），新版通过本仓库 Releases 手动下载。
- Windows x64 安装包已内置 Electron、ScriptCat、Python 3.12、faster-whisper、PyAV 和 `small.en` 模型；用户无需安装 Node.js、pnpm、Python 或 uv。Tampermonkey 由用户选择后从扩展商店下载。
- 首次启动仍需联网，自动下载并校验约 163 MiB 的 Chrome for Testing。
- SignPath Foundation 免费代码签名申请未通过（原因是项目公开知名度/外部背书不足）。当前 Release 为未签名版本，Windows SmartScreen 可能提示。
- 后续 Release 会附带 `SHA256SUMS.txt` 和 GitHub Actions build provenance attestation；当前版本可用 SHA256 校验完整性。
- 签名策略见 [Code Signing Policy](docs/code-signing-policy.md)。
- 保留 CI、依赖安全审计和 OCR 模块构建工作流；移除上游 Release Please / COS 发布流程。

## 验证情况

- `pnpm typecheck`：通过
- `pnpm lint`：通过
- `pnpm test`（本机 Edge 和 ScriptCat 测试数据）：Common 15 项通过，App 202 项通过、3 项跳过
- `electron-vite build` 与 Windows `electron-builder` 打包：通过
- 安装包 `app.asar`、exe、zip 隐私扫描：未发现用户名、本机路径或 Key

此次完整测试中，3 项跳过用例属于解压或导出兼容性测试。已从 NSIS 安装包提取听力组件，并用合成英文音频验证本机转写。

## 已知限制

1. 当前答题适配仅覆盖超星及其套壳域名，其他平台会提示不支持。
2. Codex / WorkBuddy / TRAE 需要用户自行安装官方 CLI 并登录；TRAE 需要企业旗舰版账号。
3. Windows x64 发布包预置了听力环境。其他平台和源码开发环境按开发文档配置。
4. 多选题只要已有勾选，就保守视为可能未填完，开启“保留已有答案”时会要求人工补齐。
5. 自动提交依赖页面回执与确认弹窗；不满足条件时会转人工提交。
6. 平台样本测试需要本机 Chromium，CI 默认跳过。
7. 社区版不自动更新，避免被上游 OCS 包覆盖而丢失 Agent 答题功能。
8. SignPath Foundation 申请未通过；当前安装包未签名，Windows 可能提示 SmartScreen。请用 SHA256SUMS.txt 校验下载文件。

## 下载与安装

- 安装包：`ocs-desktop-community-3.11.1-community.5-win-x64.exe`
- 免安装包：`ocs-desktop-community-3.11.1-community.5-win-x64.zip`
- 系统：Windows 10/11 x64
- 安装包已内置 Electron、ScriptCat、Python 3.12、faster-whisper、PyAV 和 `small.en` 模型
- 用户无需安装 Node.js、pnpm、Python 或 uv
- 首次启动需要联网下载并校验 Chrome for Testing（约 163 MiB）
- 代码签名：SignPath Foundation 申请未通过；当前版本未签名
- 完整性校验：Release 附带 `SHA256SUMS.txt`；后续版本附带 build provenance attestation
- 使用 Agent 答题需要自己的服务账号或 API Key；Codex、WorkBuddy、TRAE 还需要各自官方 CLI
- 请勿把 `%APPDATA%\OCS Desktop Community` 或任何浏览器 profile 复制给他人

## 校验下载文件

当前版本未签名。下载后计算 SHA256，并与 Release 页面的 `SHA256SUMS.txt` 对照：

```powershell
Get-FileHash .\ocs-desktop-community-3.11.1-community.5-win-x64.exe -Algorithm SHA256
Get-FileHash .\ocs-desktop-community-3.11.1-community.5-win-x64.zip -Algorithm SHA256
```

带 build provenance attestation 的版本可以用 GitHub CLI 验证：

```powershell
gh attestation verify .\ocs-desktop-community-<version>-win-x64.exe --repo Jiyun-abc/ocs-desktop-community
```

## 致谢

感谢 OCS 团队与所有上游开源贡献者，以及 Electron、Vue、Playwright、faster-whisper 等开源项目。本社区分支仅在其基础上增加超星 Agent 答题能力，并保留原有许可与 attribution。
