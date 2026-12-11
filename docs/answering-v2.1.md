# 桌面端 Agent 答题社区版

社区版基于官方 OCS Desktop 3.11.1 的 `a112afc7a0a0f8a9a5040e38366e1b548f5392e9` 开始。超星识别和回执信号参考了 OCS 脚本版 5.6.8 的 `e6ca2c60a866a62f43dbd7dc2b4ffeeef46d410e` 中的 `commonWork`、`getQuestionType`、`chapterTest` 和 `searchJob`。相应 MIT 许可随适配器存档。

## 操作

1. 在桌面端选中一个浏览器分身，打开 **Agent 答题**，再打开专用浏览器。在专用浏览器中登录超星并打开练习页。
2. 回到面板刷新标签页，核对页面标题和地址。**仅识别**可以在配置 Provider 前检查该页能否提取。
3. 在 **答题智能体和复核设置** 选择 WorkBuddy、TRAE、Codex、OpenAI API 或 DeepSeek API。按 [连接智能体](../README.md#连接智能体) 准备 CLI 登录或 API Key，点击 **一键连接**。主答模型留空时，应用选择连接发现的默认或首个候选。TRAE 模型留空时由 CLI 选择。测试会发送内置题目。开启复核后，需要允许同一供应商复核。复核模型留空时使用主答模型。DeepSeek 处理含题图的练习时，主答和复核均请选择 `deepseek-flash`。
4. 阅读题面数据说明并勾选同意，点击 **识别并答题**。开启逐题人工审核时，可确认、编辑或跳过当前候选。复核分歧需要先定稿。
5. **提交方式**默认为**人工提交**，回填后可在专用浏览器核对并提交，再用面板查询同一章节测验的回执。选择**自动提交**后，Agent 会在最终确认前再次检查题面、答案和提交表单，收到成功回执后继续下一任务点。人工提交模式遇到没有待答题的任务点时停留在当前页。自动提交模式核对章节卡片的附件清单后，才会跳过已确认没有待答题的任务点。清单缺失、尚在加载或类型不明确时会停留，等页面就绪后可重新探测。开启**保留已有答案**时，只填了一部分的题需要在浏览器手动补齐，面板会提示原因。
6. **当页用量**显示当前任务点的调用次数、Token 和供应商返回的积分。**当次任务总用量**从点击**识别并答题**起累计，换页时保留。自动提交收到一份测验的回执后，会继续检查同一卡片的剩余测验。若剩余内容尚未就绪，可等页面加载完成后点击**重新探测并继续**。

同一专用浏览器分身会在本地保留已尝试提交的测验状态，重新识别、重新开始或重启后仍可查询。回执未知时仍会继续识别和作答，但不会自动提交；可以在面板查询原测验，确认后再继续。每次开始新任务都需要重新勾选题面数据授权。

同一卡片同时打开多份待交测验时，面板会在调用模型前提示切换到**人工提交**。回填后请在浏览器中逐份提交并核对结果。只有一份测验且已识别到回执时，人工补齐跳过的题目并提交后，可以回到原任务点击**查询提交回执**。

确认弹窗和答题表单位于不同来源时，请在专用浏览器核对答案并手动确认，再回到原任务查询回执。

单选、多选、判断、普通文本填空，以及使用文本框、可编辑区域或 UEditor 的超星主观题，已通过离线 Chromium 样本测试。主观题答案支持多段纯文本，可在人工审核时编辑。支持嵌套 iframe、题图、回填前重新验证题面、回读控件、保留已有答案和脱敏诊断导出。模型用量由供应商报告累计。专用分身使用独立 Chromium profile 和独立 worker，API Key 由系统凭证加密能力保护。Codex 子进程沿用桌面端解析到的 HTTP 代理。

超星使用自定义字形的题干和选项可通过局部截图识别，已用本地缓存的课测样本验证提取。图像随对应题目发送给支持图像输入的模型。章节测验里带编号的 UEditor 富文本填空会按空位顺序回填，并核验实际表单值。当前答题适配覆盖超星，运行状态不会跨应用重启恢复。

## 听力章节测验

在 Agent 答题专用浏览器打开章节测验后，点击 **仅识别** 检查题组是否能读取。点击 **识别并答题** 时，Agent 从题组关联的普通音频元素或超星音频播放器读取完整资源，同组音频只转写一次。适配按页面识别结果判定，遇到多段音频无法确定归属、资源不完整或音频无法转写时，面板提示人工处理。

转写在本机运行，发送给现有答题供应商的是转写文本和题面。审核面板展示听力转写和候选答案。听力题需要确认后才回填，包含听力题的章节测验由用户提交。

Windows x64 发布包自带 Python、faster-whisper、PyAV 和 `small.en` 模型，模型直接从应用安装目录读取，转写无需再次下载。exe 安装程序会检查所需的 Visual C++ 运行库，必要时联网安装 Microsoft 官方版本。

以下命令供 Windows 源码开发环境使用，需要 uv。其他平台可在对应的 userData 目录配置 `answering/listening/.venv` 和 `answering/listening/model`。

```powershell
$listen = Join-Path $env:APPDATA 'OCS Desktop Community/answering/listening'
uv venv --python 3.12 (Join-Path $listen '.venv')
$python = Join-Path $listen '.venv/Scripts/python.exe'
uv pip install --python $python faster-whisper==1.2.1 av==16.1.0
& $python -c "from faster_whisper.utils import download_model; import sys; download_model('small.en', output_dir=sys.argv[1])" (Join-Path $listen 'model')
```

## 构建与测试

需要 Node.js 22 或以上、pnpm 10.21.0。按原仓库流程安装依赖。桌面应用启动后使用现有的内置 Chrome 安装流程。

```powershell
pnpm install --frozen-lockfile
pnpm --filter @ocs-desktop/app gen:contract:check
pnpm typecheck
pnpm --filter @ocs-desktop/app build
pnpm test
pnpm dev
```

将环境变量 `OCS_TEST_CHROMIUM` 指向本机 Chromium 可执行文件后运行 `pnpm test`，可执行嵌套 iframe、回填、回执和页面中断的离线浏览器样本。Provider 契约和控制器测试使用模拟响应。
