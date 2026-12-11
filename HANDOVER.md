# OCS AGENT 修改清单与交接文档

> 本文档面向后续维护者，覆盖本社区版相对上游 OCS Desktop 3.11.1 的全部改动，以及本次审查、隐私加固和公开发布整理的内容。
>
> - 上游基线：`ocsjs/ocs-desktop` 3.11.1，提交 `a112afc7a0a0f8a9a5040e38366e1b548f5392e9`
> - 社区版版本：`3.11.1-community.6`
> - 原交接快照（`6747553`）相对上游：77 个文件（40 新增 / 31 修改 / 6 删除），+13,970 / -827 行。统计包含本交接文档，忽略行尾格式差异。
> - 社区版使用独立的 Git 历史。安装包、构建缓存和用户运行数据存放在 Git 跟踪范围之外。

---

## 1. 交付物与运行数据

| 项目             | 位置                                                                       |
| ---------------- | -------------------------------------------------------------------------- |
| 源码             | 当前仓库根目录                                                             |
| 主进程           | `packages/app`                                                             |
| 渲染层           | `packages/web`                                                             |
| 共享契约         | `packages/common`                                                          |
| 答题功能文档     | `docs/answering-v2.1.md`                                                   |
| 构建产物         | `releases/`（已被 `.gitignore` 忽略）                                      |
| Windows 运行数据 | `%APPDATA%\OCS Desktop Community`                                          |
| 内置 Chrome      | `%APPDATA%\OCS Desktop Community\bin\chrome`                               |
| 超星专用登录态   | `%APPDATA%\OCS Desktop Community\answering\profiles`                       |
| OpenAI Key       | `%APPDATA%\OCS Desktop Community\answering\openai.key`（safeStorage 加密） |
| 答题日志         | 应用日志目录下的 `answering` 相关日志                                      |

---

## 2. 功能总览

社区版在保留上游浏览器分身、脚本管理、拓展管理、下载、更新等能力的基础上，新增了面向超星章节练习的 Agent 自动答题：

- 四种智能体：Codex（ChatGPT 登录额度）、WorkBuddy（订阅积分）、TRAE（企业旗舰版 CLI 2.0）、OpenAI API（API Key）。
- 专用浏览器：独立的 Chromium profile，与普通浏览器分身隔离；首次启动自动下载内置 Chrome for Testing 137。
- 题目覆盖：单选、多选、判断、普通文本填空、UEditor 富文本主观题、连线题、阅读理解、听力题。
- 运行能力：页面/任务点识别、题目提取、并发作答、复核、逐题人工审核、手动/自动提交、提交回执、下一任务点导航、暂停/恢复/停止。
- 安全与隐私：所有 Provider 使用使用者自己的账号或 Key；Key 使用系统凭证加密；诊断导出脱敏；不包含作者账号或登录态。

---

## 3. 新增模块与职责

### 3.1 主进程答题模块 `packages/app/src/answering/`

| 文件              | 职责                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `controller.ts`   | 运行状态机与生命周期；页面探测、题目分发、并发控制、复核/人工审核、提交/回执、导航、暂停/恢复/停止、用量统计、诊断导出。                    |
| `browser-host.ts` | 答题专用浏览器的 `utilityProcess` 管理；独立 profile；标签页列举；题目提取、回填、提交校验、下一页、音频读取；删除时的 profile 清理与重试。 |
| `settings.ts`     | 答题配置默认值与校验；OpenAI Key 的 safeStorage 加密存储；Provider 连接测试；CLI 登录窗口调度；已保存连接恢复。                             |
| `codex.ts`        | 官方 Codex App Server JSON-RPC；模型目录与额度读取；代理；最小环境变量白名单。                                                              |
| `workbuddy.ts`    | WorkBuddy Code CLI 的 ACP 调用；模型目录/积分解析；登录与额度错误识别；独立 `CODEBUDDY_CONFIG_DIR`。                                        |
| `trae.ts`         | TRAE CLI 2.0 调用；CLI 路径探测；登录状态检查；JSON Schema 输出；题图输入；独立 `TRAE_HOME`。                                               |
| `openai.ts`       | OpenAI Responses API；结构化 JSON Schema；题图输入；HTTP/业务错误映射；Token/用量统计。                                                     |
| `login-window.ts` | Windows PowerShell 交互式登录窗口；登录命令与参数经环境变量传递；10 分钟超时释放 busy。                                                     |
| `listening.ts`    | 本机 faster-whisper 转写；音频只经标准输入，不落盘；时长/大小/文本长度校验。                                                                |
| `errors.ts`       | `AnsweringError`、Provider 失败信息与模型用量类型。                                                                                         |

### 3.2 答题 Worker `packages/app/src/worker/answering/`

| 文件                    | 职责                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entry.ts`              | 通过 `--ocs-answering-worker` 参数分流答题 Worker，不影响原有脚本 Worker。                                                                              |
| `chaoxing.ts`           | 超星适配核心：域名/路径判定、iframe 遍历、任务点与章节测验识别、题干/选项/题图/听力提取、答案回填与回读、提交按钮/确认弹窗/回执、下一页导航、提交历史。 |
| `capture.ts`            | 在后台 Chromium 中渲染题目片段，处理自定义字体、题图、视口外截图，避免污染课程页滚动位置。                                                              |
| `home.ts`               | 专用浏览器的快捷导航页；在线导航不可用时回退到本地离线页。                                                                                              |
| `listening.ts`          | 识别听力播放器、解析音频地址、读取音频并限制大小/跨域。                                                                                                 |
| `submission-history.ts` | 提交状态的持久化状态机：`pending` / `confirmed` / 未点击释放，防止重复点击与重启后重复提交。                                                            |

### 3.3 共享契约 `packages/common/src/answering.ts`

- 协议版本 `ANSWERING_VERSION`。
- Provider、题型、运行状态、错误码、复核结论、用量、题目/附件/页面快照等类型。
- 默认答题配置、配置校验、题目答案校验、Provider 并发上限。
- 主进程、Worker、渲染层三端共用的结构化协议。

### 3.4 渲染层 `packages/web`

| 文件                                     | 职责                                                                                                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/browsers/AnsweringPanel.vue` | 答题面板：专用浏览器、标签页、Provider 选择与一键连接、模型/思考强度、并发、复核、人工审核、授权勾选、开始/暂停/恢复/停止、用量、人工审核与冲突处理、诊断导出。 |
| `components/AgentAnsweringGuide.vue`     | 5 步内置教程弹窗，使用 5 张界面截图。                                                                                                                           |
| `assets/img/agent-guide/*.png`           | 教程截图，仅包含软件界面，不含账号、头像、学校或课程信息。                                                                                                      |
| `App.vue`                                | 欢迎页“Agent 答题教程”入口；挂载教程弹窗；为浏览器面板增加 `:key`，切换分身时重置面板状态。                                                                     |
| `components/Title.vue`                   | 帮助菜单增加“Agent 答题教程”。                                                                                                                                  |
| `components/BeginnerGuide.vue`           | 新手引导增加教程入口。                                                                                                                                          |
| `components/browsers/BrowserPanel.vue`   | 在浏览器分身面板挂载 Agent 答题；修正截图推流停止条件与画质/帧率切换。                                                                                          |

### 3.5 应用壳、IPC 与社区化

| 文件                                                    | 改动                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `packages/app/src/app-identity.ts`                      | 新增。启动最早期设置应用名为 `OCS Desktop Community`，隔离 `userData` 目录。 |
| `packages/app/index.ts`                                 | 首行导入 `app-identity`；AUMID 改为 `org.ocsdesktop.community`。             |
| `packages/app/src/ipc/methods.ts`                       | 新增 23 个答题 IPC 方法；全量保存配置时保留主进程维护的答题配置。            |
| `packages/app/src/worker/entry.ts`                      | 双 Worker 入口：原脚本 Worker + 答题 Worker。                                |
| `packages/app/src/store.ts`                             | 默认端口改用 `DEFAULT_SERVER_PORT`。                                         |
| `packages/common/src/constants.ts`                      | 社区版回环端口改为 `15329`。                                                 |
| `packages/common/src/types.ts`                          | `AppStore.answering`、`answering-run` 事件、答题类型导出。                   |
| `packages/common/src/types/remote-methods.generated.ts` | 生成契约同步答题 IPC 与更新检查返回类型。                                    |
| `packages/app/electron.builder.json`                    | appId/productName/产物名改为社区版；`publish: null` 关闭内置自动更新源。     |
| `packages/app/package.json`、`package.json`             | 版本改为 `3.11.1-community.5`；Linux desktopName 改为社区版。                |
| `packages/app/src/tasks/appimage.desktop.ts`            | Linux AppImage 桌面条目、图标、StartupWMClass 改为社区版。                   |
| `packages/app/src/tasks/updater.ts`                     | 无 `app-update.yml` 的构建跳过自动更新，避免社区包被上游更新覆盖。           |

### 3.6 Web 通用修复

| 文件                                                                                                                 | 改动                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `fs/entity.ts`                                                                                                       | 新增实体删除互斥集合 `removingEntities`，防止重复删除/移动。                                                        |
| `fs/browser.ts`                                                                                                      | 浏览器删除改为互斥执行；删除前清理答题专用浏览器与 profile，失败时保留实体并提示。                                  |
| `fs/folder.ts`                                                                                                       | 文件夹递归删除改为异步、互斥、可中止；修正 `moveChildToIndex` 的索引偏移；新增复制粘贴目标校验。                    |
| `components/browsers/FileMultipleOperators.vue`                                                                      | 多选/搜索态统一使用可见列表；复制/剪切/粘贴改为显式剪贴板；粘贴异常恢复；批量操作异常收口；卸载时移除 resize 监听。 |
| `composables/useEntityDrag.ts`                                                                                       | 多实体拖拽按“上一个实体之后”插入，修正批量拖拽顺序。                                                                |
| `components/browsers/BrowserPanel.vue`                                                                               | 只有实际开启过面板推流才停止，避免简洁模式/关闭预览时误停卡片推流；画质/帧率切换重新下发参数。                      |
| `pages/bookmarks.vue`                                                                                                | 新增 `answering=1` 专用导航模式；优先显示超星入口；图标与 API 使用当前 origin，端口回退 15329；修复本地图标函数。   |
| `store/index.ts`                                                                                                     | 新增会话级 `agentAnsweringGuide` 标记，跨组件打开教程。                                                             |
| `CommonSelector.vue`、`OCSConfigs.vue`、`SettingPanel.vue`、`AutomationScriptTable.vue`、`DeveloperSettingPanel.vue` | 补充 Vue 模板事件/ref 参数类型，保证 `vue-tsc` 类型检查通过。                                                       |

---

## 4. 关键缺陷修复清单

### 4.1 多选题已有勾选被当作完整答案

- 文件：`packages/app/src/worker/answering/chaoxing.ts`、`packages/app/src/answering/controller.ts`
- 行为：多选题只要检测到已有勾选，就将 `existingAnswerComplete` 标记为 `false`；开启“保留已有答案”时该题记为 `PARTIAL`，按跳过统计并提示 `QUESTION_PARTIAL_ANSWER`。
- 目的：避免把只勾了一部分的答案误认为完整答案后覆盖或自动提交。
- 影响：即使已有勾选实际上已经完整，也会保守地要求人工核对。这是当前设计取舍，见“已知限制”。

### 4.2 导航暂停恢复后重复点击

- 文件：`packages/app/src/worker/answering/chaoxing.ts`
- 修复：导航状态增加 `clicked` 标记；恢复时只有“尚未点击且页面位置未变化”才重新点击，已经发出 `next.click` 后只等待/点击“继续”，避免重复切换任务点。
- 测试：`answering.controller.test.ts`、`answering.test.ts` 导航用例。

### 4.3 跨域确认弹窗被误判为未就绪

- 文件：`packages/app/src/worker/answering/chaoxing.ts`、`packages/app/src/answering/controller.ts`
- 修复：确认弹窗与答题表单位于不同来源时保留 `SUBMIT_CROSS_ORIGIN`，不自动隐藏弹窗、不转成 `SUBMIT_NOT_READY`；面板提示用户在专用浏览器核对并手动提交，再查询回执。
- 测试：提交/导航相关控制器与平台用例。

### 4.4 提交弹窗超时后的状态保留

- 文件：`packages/app/src/worker/answering/submission-history.ts`、`packages/app/src/answering/controller.ts`
- 修复：提交状态使用独占目录表示 `pending`，确认后写入 `confirmed`；只有“尚未点击”的取消才释放 pending，点击后状态未知则保留，防止重复提交；面板超时不再永久占用 busy。
- 测试：`answering.submission.test.ts`、`answering.controller.test.ts`。

### 4.5 暂停期间停止按钮被 busy 锁住

- 文件：`packages/web/src/components/browsers/AnsweringPanel.vue`
- 修复：暂停后仍可停止；停止按钮只受 `stopping` 等自身状态约束，不被全局 `busy` 长期锁死。
- 测试：面板手动验证 + 控制器暂停/停止用例。

### 4.6 epoch 失效范围过大与 frame 分离

- 文件：`packages/app/src/worker/answering/chaoxing.ts`
- 修复：只有影响题目区域的主 frame 导航或题目 frame 分离才递增 epoch；提交、回填、导航前校验 epoch；frame 已分离时抛 `PAGE_STALE` / `SUBMIT_UNKNOWN`，避免对已卸载 frame 操作。
- 测试：嵌套 iframe、页面中断、提交回执平台用例。

### 4.7 听力环境缺失阻断整页、rejected Promise 缓存

- 文件：`packages/app/src/answering/listening.ts`、`packages/app/src/answering/workbuddy.ts`、`packages/app/src/worker/answering/listening.ts`
- 修复：本机转写环境缺失时返回 `LISTENING_SETUP_REQUIRED`，只阻塞需要听力的题组，不使整个页面失败；音频读取支持同源请求与 Node 回退；WorkBuddy 模型目录查询失败会清除 rejected Promise 缓存，允许后续重试。
- 测试：`answering.test.ts` 听力题组、`answering.workbuddy.test.ts`。

### 4.8 Provider 账号/额度错误与并发

- 文件：`packages/app/src/answering/controller.ts`
- 修复：登录、额度、限流、鉴权错误统一进入 `accountProviderErrors`，暂停整个运行并保留已完成题目；普通单题失败只标记该题失败；Codex/WorkBuddy 按配置并发，其他 Provider 顺序执行。
- 测试：`answering.controller.test.ts` 并发、Provider 暂停、限额用例。

### 4.9 Codex 子进程环境变量泄露风险

- 文件：`packages/app/src/answering/codex.ts`
- 修复：不再把整个 `process.env` 传给 Codex CLI，只透传运行必需的白名单（PATH、系统目录、用户目录、临时目录、语言、代理、证书、`CODEX_HOME` 等），避免把使用者其他 API Key/账号变量带入子进程。
- 测试：`answering.codex.test.ts` 的环境隔离用例。

### 4.10 答题浏览器 profile 清理失败残留

- 文件：`packages/app/src/answering/browser-host.ts`
- 修复：删除答题浏览器时先关闭 worker，再递归删除 profile；Windows 句柄未释放导致首次失败时记录警告并在后台重试，降低超星登录态残留概率。

### 4.11 删除、移动、拖拽并发

- 文件：`packages/web/src/fs/entity.ts`、`fs/browser.ts`、`fs/folder.ts`、`composables/useEntityDrag.ts`、`components/browsers/FileMultipleOperators.vue`
- 修复：
  - 实体删除互斥，重复点击直接忽略。
  - 文件夹删除先递归删除浏览器，再确认没有剩余内容，最后从父文件夹移除；删除期间内容变动则保留剩余内容并提示。
  - 正在删除的实体/文件夹不能被移动或作为复制粘贴目标。
  - 多实体拖拽按上一个实体之后插入，修正批量顺序。
  - 复制/剪切/粘贴使用显式剪贴板，粘贴异常恢复未处理项。

### 4.12 浏览器面板推流误停

- 文件：`packages/web/src/components/browsers/BrowserPanel.vue`
- 修复：只有实际启动过面板推流才发送停止；简洁模式/关闭预览不再误停卡片推流；画质或帧率变化时重新下发参数。

### 4.13 Vue 模板类型检查兼容

- 文件：`CommonSelector.vue`、`OCSConfigs.vue`、`SettingPanel.vue`、`AutomationScriptTable.vue`、`DeveloperSettingPanel.vue`
- 修复：为分页、开关、选择器、ref 回调补充显式参数类型，避免 `vue-tsc` 在新版模板类型推导下报隐式 any。

### 4.14 社区版身份、端口与更新

- 文件：`app-identity.ts`、`index.ts`、`store.ts`、`constants.ts`、`electron.builder.json`、`updater.ts`、`appimage.desktop.ts`
- 修复：
  - 独立应用名与 `userData`，避免与上游 OCS Desktop 混用数据。
  - 回环端口改为 `15329`，避开上游 `15319`。
  - 安装包/桌面条目/产物名统一为社区版。
  - `publish: null`，且无 `app-update.yml` 时跳过自动更新，避免社区包被上游更新覆盖。

### 4.15 文档与隐私说明

- 文件：`README.md`、`docs/answering-v2.1.md`、`docs/development.md`、`.gitignore`
- 内容：Agent 连接说明、隐私与数据说明、非官方分支声明、端口/更新/构建说明；`.gitignore` 增加 `.env.*`、`*.pem`、`*.pfx`、`*.key`，继续忽略 `*.ocsdata`、`releases/` 等敏感/产物文件。

---

## 5. 隐私与账号隔离

### 5.1 审计结论

- 源码、文档、教程截图、构建脚本、Git 历史中未发现作者的个人账号、API Key、Cookie、密码、私钥或本机绝对路径。
- 5 张教程截图仅包含软件界面，不含头像、姓名、学校、课程、账号；PNG 无作者元数据。
- 安装包 `app.asar`、exe、zip 扫描未发现用户名、本机路径或 Key。
- 软件运行数据位于使用者的应用数据目录和 CLI 配置目录。构建机生成的 `builder-debug.yml` 含构建路径，位于 Git 忽略的发布输出目录。

### 5.2 数据隔离

| 数据           | 位置                                      | 保护方式                                                          |
| -------------- | ----------------------------------------- | ----------------------------------------------------------------- |
| OpenAI API Key | `answering/openai.key`                    | Electron safeStorage（Windows DPAPI 等）加密；界面只读取 `hasKey` |
| 超星登录态     | `answering/profiles/<sha256(browserUid)>` | 独立 Chromium profile；删除浏览器时清理并重试                     |
| Codex 登录     | 用户主目录 `~/.codex`                     | 官方 Codex CLI 管理                                               |
| WorkBuddy 登录 | `~/.ocs-workbuddy-code`                   | OCS 专用 CLI 配置目录                                             |
| TRAE 登录      | `~/.ocs-trae-code`                        | OCS 专用 CLI 配置目录                                             |
| 诊断导出       | 用户选择的文件                            | 只含状态、汇总、用量、错误码/ProviderFailure，不含题干、答案、Key |
| 事件日志       | 应用日志目录                              | 只记录状态、汇总、Token/积分、原因、错误码                        |

### 5.3 清理本机数据

Windows：

1. 退出 OCS。
2. 删除 `%APPDATA%\OCS Desktop Community`。
3. 如想保留内置浏览器，避免重新下载，可只保留 `bin\chrome`，删除其余内容。
4. 如与他人共用同一个 Windows 账户，还应：
   - 退出 Codex 登录，或删除 `%USERPROFILE%\.codex\auth.json`；
   - 删除 `%USERPROFILE%\.ocs-workbuddy-code`；
   - 删除 `%USERPROFILE%\.ocs-trae-code`。

macOS/Linux：删除 Electron 对应的 `OCS Desktop Community` userData 目录，并清理上述 CLI 登录目录。

### 5.4 公开发布注意

- 只发布源码、安装包和 zip；不要发布 `releases/` 整个目录（`builder-debug.yml` 含本机构建路径）。
- 不要发布 `node_modules`、`out`、`dist`、日志、`.env`、`*.key`、`*.pem`、`*.pfx`、`*.ocsdata`。
- 不要复制 `%APPDATA%\OCS Desktop Community` 或任何浏览器 profile。

---

## 6. 验证记录

在 `6747553` 上重新验证，类型检查、lint 和 IPC 生成契约检查通过。配置本机 Edge 和锁定的扩展包后，Common 15 项通过，App 202 项通过、3 项跳过。下面保留原交接验证记录供比对。

更新打包后，在 Windows 11 x64 的临时目录执行 NSIS 安装，并从独立数据目录启动。Chrome 137.0.7151.55 下载并初始化成功，应用首页正常显示。使用安装目录中的听力运行时和模型转写合成英文音频，得到预期文本。最终 ZIP 和应用归档通过内容检查，包含 ScriptCat 和 Tampermonkey 的下载校验清单，Tampermonkey 扩展文件由用户按需下载。

### 6.1 原交接记录

| 项目                                                | 结果                                                         |
| --------------------------------------------------- | ------------------------------------------------------------ |
| `pnpm --filter @ocs-desktop/common build`           | 通过                                                         |
| `pnpm typecheck`                                    | 通过（common / app / web）                                   |
| `pnpm lint`                                         | 通过（Prettier + ESLint）                                    |
| `pnpm test`（干净目录，无扩展 zip）                 | Common 15 通过；App 137 通过 / 68 跳过                       |
| `pnpm test`（完整环境，含扩展 zip / 本机 Chromium） | App 142 通过 / 63 跳过                                       |
| Edge 平台样本                                       | 79/79 通过（最终隐私修复前执行；隐私修复不改变页面适配逻辑） |
| `electron-vite build`                               | 通过                                                         |
| `electron-builder` Windows 打包                     | 通过，生成 NSIS exe 与 zip                                   |
| 安装包/asar 隐私扫描                                | 未发现用户名、本机路径、Key                                  |

### 6.2 跳过项说明

以下用例在干净仓库中默认跳过，属于环境依赖而非失败：

- `answering.test.ts` 中 54 项平台样本：需要 `OCS_TEST_CHROMIUM` 指向本机 Chromium/Edge。
- `answering.submission.test.ts` 6 项：同上。
- `extensions.verify.test.ts` 5 项：需要先执行 `pnpm --filter @ocs-desktop/app fetch:extensions`。
- 其余少量 unzip/export 兼容用例按条件跳过。

运行完整平台样本：

```powershell
$env:OCS_TEST_CHROMIUM = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
pnpm --filter @ocs-desktop/app test
```

或使用本机 Chrome/Chromium 可执行文件路径。

---

## 7. 构建、运行与发布

### 7.1 环境要求

- 构建机需要 Node.js >= 22 和 pnpm 10.21.0。Windows x64 构建另需 uv 和 `curl.exe`。
- Windows 上的一键登录窗口依赖 PowerShell；macOS/Linux 可复制终端登录命令
- 网络可访问内置 Chrome 下载源、所选 Agent 服务和 npm 镜像

### 7.2 安装与开发

```bash
pnpm install --frozen-lockfile
pnpm --filter @ocs-desktop/common build
pnpm dev
```

### 7.3 构建安装包

```bash
pnpm build
```

产物在 `releases/`。Windows x64 exe 为单击 NSIS 安装包，并包含听力转写运行时及模型。便携 zip 需完整解压，依赖操作系统具有对应的 Visual C++ 运行库。exe 会尝试按需安装此运行库。首次启动会从国内镜像、Google 官方、OCS CDN 三级源下载 Chrome for Testing 137.0.7151.55，并做 SHA256 校验。

### 7.4 听力题本机环境

Windows x64 发布包含 Python 3.12、faster-whisper、PyAV 和 `small.en` 模型。下面的命令只用于手动配置源码开发环境，详见 `docs/answering-v2.1.md` 的“听力章节测验”：

```powershell
$listen = Join-Path $env:APPDATA 'OCS Desktop Community/answering/listening'
uv venv --python 3.12 (Join-Path $listen '.venv')
$python = Join-Path $listen '.venv/Scripts/python.exe'
uv pip install --python $python faster-whisper==1.2.1 av==16.1.0
& $python -c "from faster_whisper.utils import download_model; import sys; download_model('small.en', output_dir=sys.argv[1])" (Join-Path $listen 'model')
```

### 7.5 发布到 GitHub

1. 当前仓库地址：<https://github.com/Jiyun-abc/ocs-desktop-community>。
2. 在本仓库执行：

```bash
git remote add origin https://github.com/Jiyun-abc/ocs-desktop-community.git
git push -u origin main
```

3. 本仓库初始提交作者为 `OCS Desktop Community <community@users.noreply.github.com>`。如需改为自己的 GitHub 身份：

```bash
git config user.name "<GitHub 用户名>"
git config user.email "<GitHub noreply 邮箱>"
git commit --amend --reset-author --no-edit
```

4. 仓库包含 `.github/workflows/release.yml`：推送 `v*` tag 或手动触发时，在 `windows-latest` 上安装 Node.js、pnpm、uv，执行 `pnpm build`，由 `win-sign.js` 根据 Secrets 决定是否签名，然后生成 `SHA256SUMS.txt`、创建 build provenance attestation，并把 exe/zip/校验文件上传到 GitHub Release。
5. 不要上传 `builder-debug.yml` 或整个 `releases/` 目录；工作流只上传 `releases/*.exe`、`releases/*.zip` 和 `releases/SHA256SUMS.txt`。

### 7.6 代码签名

`electron.builder.json` 的 Windows 签名钩子为 `scripts/win-sign.js`：

- 未配置 `SIGNPATH_API_TOKEN` 等环境变量时自动跳过签名，不阻塞构建。
- 因此 GitHub 构建/本地构建默认是未签名安装包，Windows SmartScreen 可能提示。
- 使用 SignPath 时，在 GitHub 仓库 Secrets 中配置：
  - `SIGNPATH_API_TOKEN`
  - `SIGNPATH_ORGANIZATION_ID`
  - `SIGNPATH_PROJECT_SLUG`
  - `SIGNPATH_POLICY_SLUG`
  - 可选 `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`
- `.github/workflows/release.yml` 会把这些 Secrets 注入构建步骤；配置后无需改代码。
- 仓库中不包含任何签名凭据或私钥。
- 2026-12-09 SignPath Foundation 申请未通过，原因是项目公开知名度、社区采用和外部背书不足；当前 Release 为未签名版本。
- 后续 Release 会附带 `SHA256SUMS.txt` 和 GitHub Actions build provenance attestation；当前版本可用 SHA256 校验完整性。
- SignPath 申请文案见 [docs/signpath-application.md](docs/signpath-application.md)。
- 代码签名策略见 [docs/code-signing-policy.md](docs/code-signing-policy.md)。

### 7.7 自动更新

社区版默认关闭自动更新：

- `electron.builder.json` 为 `publish: null`，打包产物不包含 `app-update.yml`。
- `updater.ts` 检测不到 `app-update.yml` 时直接跳过检查。
- 新版通过本仓库 Releases 手动下载。

---

## 8. 已知限制与后续建议

1. **多选题部分勾选的保守处理**：已有勾选一律视为可能不完整，开启“保留已有答案”时标记 `PARTIAL` 并要求人工补齐。若希望“已有勾选按已保留处理，仅自动提交模式转人工核对”，需要调整 `chaoxing.ts` 的 `existingAnswerComplete` 判定与控制器策略，并补充回归用例。
2. **听力环境**：Windows x64 发布包内置 Python 依赖和模型。源码开发环境和其他系统需单独配置。
3. **Agent CLI 依赖**：Codex/WorkBuddy/TRAE 需要用户自行安装官方 CLI 并登录；OpenAI API 只需要 Key。
4. **TRAE 账号限制**：TRAE 中国版 CLI 2.0 需要企业旗舰版账号。
5. **平台范围**：当前答题适配仅覆盖超星及其套壳域名；其他平台会提示不支持。
6. **提交策略**：默认人工提交；自动提交需要识别到回执并满足跨域/多测验检查条件，否则转人工。
7. **平台样本测试**：需要本机 Chromium；CI 默认跳过，不会在无浏览器环境执行。
8. **扩展包**：构建时下载并校验 ScriptCat，随应用提供。Tampermonkey 5.5.1 为专有扩展，包内只有校验清单，用户选择时从 Edge 扩展商店下载。离线构建需预先缓存 ScriptCat 与 Windows 听力组件。
9. **上游更新**：社区版不自动更新，避免被上游 OCS 包覆盖而丢失 Agent 答题功能。
10. **同一 Windows 账户共用**：CLI 登录态在用户主目录，交接前需按 5.3 清理。

---

## 9. 附录：完整变更文件清单

以下清单对应原交接时的功能改动，另有本交接文档一份。

### 9.1 新增功能及文档文件（39）

| 文件                                                            | 说明                                       |
| --------------------------------------------------------------- | ------------------------------------------ |
| `LICENSE`                                                       | MIT 许可文本，保留上游版权。               |
| `docs/answering-v2.1.md`                                        | Agent 答题操作、听力环境、构建与测试说明。 |
| `packages/app/LICENSES/ocsjs-LICENSE.txt`                       | 上游/参考实现许可副本。                    |
| `packages/app/src/answering/browser-host.ts`                    | 答题专用浏览器 worker/profile/命令桥接。   |
| `packages/app/src/answering/codex.ts`                           | Codex App Server Provider。                |
| `packages/app/src/answering/controller.ts`                      | 答题运行状态机与控制器。                   |
| `packages/app/src/answering/errors.ts`                          | 答题错误与用量类型。                       |
| `packages/app/src/answering/listening.ts`                       | 本机 faster-whisper 转写。                 |
| `packages/app/src/answering/login-window.ts`                    | CLI Provider PowerShell 登录窗口。         |
| `packages/app/src/answering/openai.ts`                          | OpenAI Responses Provider。                |
| `packages/app/src/answering/settings.ts`                        | 答题配置、Key 加密、Provider 连接。        |
| `packages/app/src/answering/trae.ts`                            | TRAE CLI Provider。                        |
| `packages/app/src/answering/workbuddy.ts`                       | WorkBuddy CLI Provider。                   |
| `packages/app/src/app-identity.ts`                              | 社区版应用名与 userData 隔离。             |
| `packages/app/src/worker/answering/capture.ts`                  | 题目片段/字体/题图后台渲染。               |
| `packages/app/src/worker/answering/chaoxing.ts`                 | 超星页面识别、提取、回填、提交、导航。     |
| `packages/app/src/worker/answering/entry.ts`                    | 答题 Worker 入口。                         |
| `packages/app/src/worker/answering/home.ts`                     | 专用浏览器导航页。                         |
| `packages/app/src/worker/answering/listening.ts`                | 听力音频发现与读取。                       |
| `packages/app/src/worker/answering/submission-history.ts`       | 提交状态持久化。                           |
| `packages/app/tests/answering.browser-host.test.ts`             | 浏览器 worker 桥接测试。                   |
| `packages/app/tests/answering.codex.test.ts`                    | Codex 并发会话与环境隔离测试。             |
| `packages/app/tests/answering.connection.test.ts`               | Provider 连接/Key 保存测试。               |
| `packages/app/tests/answering.controller.test.ts`               | 控制器/并发/复核/提交/导航测试。           |
| `packages/app/tests/answering.submission.test.ts`               | 提交回执/页面中断平台测试。                |
| `packages/app/tests/answering.test.ts`                          | 超星页面适配平台测试。                     |
| `packages/app/tests/answering.trae.test.ts`                     | TRAE Provider 测试。                       |
| `packages/app/tests/answering.workbuddy.test.ts`                | WorkBuddy Provider 测试。                  |
| `packages/app/tests/answering.worker.test.ts`                   | 答题 Worker 协议测试。                     |
| `packages/app/tests/browser-folders.test.ts`                    | 文件夹删除/移动/复制测试。                 |
| `packages/app/tests/updater.test.ts`                            | 无更新配置时跳过更新测试。                 |
| `packages/common/src/answering.ts`                              | 答题协议、类型、校验、默认配置。           |
| `packages/web/src/assets/img/agent-guide/connect-agent.png`     | 教程截图：连接智能体。                     |
| `packages/web/src/assets/img/agent-guide/open-agent.png`        | 教程截图：打开面板。                       |
| `packages/web/src/assets/img/agent-guide/open-exercise.png`     | 教程截图：打开练习。                       |
| `packages/web/src/assets/img/agent-guide/review-and-submit.png` | 教程截图：核对与提交。                     |
| `packages/web/src/assets/img/agent-guide/start-answering.png`   | 教程截图：开始答题。                       |
| `packages/web/src/components/AgentAnsweringGuide.vue`           | 5 步教程弹窗。                             |
| `packages/web/src/components/browsers/AnsweringPanel.vue`       | Agent 答题面板。                           |

### 9.2 修改文件（31）

| 文件                                                                       | 说明                                                      |
| -------------------------------------------------------------------------- | --------------------------------------------------------- |
| `.gitignore`                                                               | 增加 `.env.*`、`*.pem`、`*.pfx`、`*.key` 等敏感文件忽略。 |
| `README.md`                                                                | 社区版介绍、Provider 连接说明、隐私与数据、构建命令。     |
| `docs/development.md`                                                      | 端口 15329、自动更新关闭、本地服务器说明。                |
| `package.json`                                                             | 版本 `3.11.1-community.5`。                               |
| `packages/app/package.json`                                                | 版本与 Linux desktopName。                                |
| `packages/app/electron.builder.json`                                       | 社区版 appId/productName/产物名；`publish: null`。        |
| `packages/app/index.ts`                                                    | 导入 `app-identity`；AUMID 社区化。                       |
| `packages/app/src/ipc/methods.ts`                                          | 新增答题 IPC；保存配置时保留答题配置。                    |
| `packages/app/src/store.ts`                                                | 默认端口使用共享常量。                                    |
| `packages/app/src/tasks/appimage.desktop.ts`                               | Linux 桌面条目社区化。                                    |
| `packages/app/src/tasks/updater.ts`                                        | 无 `app-update.yml` 时跳过自动更新。                      |
| `packages/app/src/worker/entry.ts`                                         | 双 Worker 入口分流。                                      |
| `packages/common/src/constants.ts`                                         | 社区版端口 15329。                                        |
| `packages/common/src/types.ts`                                             | AppStore 答题配置、答题事件、类型导出。                   |
| `packages/common/src/types/remote-methods.generated.ts`                    | 契约生成产物同步答题方法。                                |
| `packages/web/src/App.vue`                                                 | 教程入口、教程挂载、BrowserPanel key。                    |
| `packages/web/src/components/BeginnerGuide.vue`                            | 新手引导教程入口。                                        |
| `packages/web/src/components/CommonSelector.vue`                           | 分页事件参数类型。                                        |
| `packages/web/src/components/OCSConfigs.vue`                               | ref 回调参数类型。                                        |
| `packages/web/src/components/SettingPanel.vue`                             | 开关事件参数类型。                                        |
| `packages/web/src/components/Title.vue`                                    | 帮助菜单教程入口。                                        |
| `packages/web/src/components/automation-scripts/AutomationScriptTable.vue` | 分页/选择事件参数类型。                                   |
| `packages/web/src/components/browsers/BrowserPanel.vue`                    | 挂载答题面板；修正推流停止/参数更新。                     |
| `packages/web/src/components/browsers/FileMultipleOperators.vue`           | 搜索态多选、复制剪切粘贴、批量操作异常处理。              |
| `packages/web/src/components/setting/DeveloperSettingPanel.vue`            | 开关事件参数类型。                                        |
| `packages/web/src/composables/useEntityDrag.ts`                            | 多实体拖拽顺序修复。                                      |
| `packages/web/src/fs/browser.ts`                                           | 删除互斥、答题浏览器/profile 清理。                       |
| `packages/web/src/fs/entity.ts`                                            | 删除互斥辅助。                                            |
| `packages/web/src/fs/folder.ts`                                            | 递归删除、索引修正、复制/移动保护。                       |
| `packages/web/src/pages/bookmarks.vue`                                     | 专用导航模式、origin/端口、图标修复。                     |
| `packages/web/src/store/index.ts`                                          | `agentAnsweringGuide` 会话状态。                          |

### 9.3 删除文件（6）

| 文件                                   | 说明                                        |
| -------------------------------------- | ------------------------------------------- |
| `.github/workflows/build.yml`          | 上游多平台发布/COS 上传流程，社区版不使用。 |
| `.github/workflows/publish-update.yml` | 上游自动更新发布流程，社区版关闭自动更新。  |
| `.github/workflows/release-pr.yml`     | 上游 Release Please PR 流程。               |
| `.github/workflows/release-tag.yml`    | 上游 tag 发布流程。                         |
| `.release-please-manifest.json`        | 上游 Release Please 版本清单。              |
| `release-please-config.json`           | 上游 Release Please 配置。                  |

> 保留的 `.github/workflows/ci.yml`、`security.yml`、`build-ocr.yml` 继续用于 lint/typecheck/test、依赖审计和 OCR 模块构建。

### 9.4 发布包运行时与发布流水线增量

以下文件在原交接快照之后加入，用于把 Python、faster-whisper、PyAV 和 `small.en` 模型内置进 Windows x64 安装包，并支持 GitHub Release / SignPath：

| 文件                                                           | 说明                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `packages/app/scripts/prepare-listening.js`                    | 下载并 SHA256 校验 Python 3.12.10 嵌入式包与 `small.en` 模型；用 uv 安装锁定 wheels；打包前试加载模型。                    |
| `packages/app/scripts/listening-requirements.txt`              | 锁定听力运行时 Python 依赖版本。                                                                                           |
| `packages/app/build/installer.nsh`                             | NSIS `customInstall`：调用 VC++ 运行库检查脚本。                                                                           |
| `packages/app/build/install-listening-prerequisite.ps1`        | 检查 `av`、`ctranslate2`、`onnxruntime` 是否可导入；缺失时按需安装 Microsoft VC++ x64 运行库。                             |
| `packages/app/resources/extensions/tampermonkey.manifest.json` | 应用中心使用的 Tampermonkey 下载校验清单；不包含扩展 zip。                                                                 |
| `.github/workflows/release.yml`                                | Windows x64 发布流水线：安装 Node/pnpm/uv，执行 `pnpm build`，按 Secrets 决定是否 SignPath 签名，上传 exe/zip 到 Release。 |

同时修改了 `before-pack.js`、`fetch-extensions.js`、`electron.builder.json`、`src/answering/listening.ts`、`AnsweringPanel.vue`、`app-identity.ts`、`.gitignore` 和相关文档。

注意：

- `packages/app/resources/.listening-build/` 是构建期生成目录（Python、模型、下载缓存），已被 `.gitignore` 忽略，不应提交。
- Windows x64 构建机需要 Node.js 22+、pnpm 10.21、uv、`curl.exe` 和可访问 Python.org / ModelScope / HuggingFace / PyPI 的网络。
- 当前完整验证：Common 15 项通过；App 202 项通过、3 项跳过（使用本机 Edge 与锁定的扩展包）。

---

## 10. 快速交接清单

- [ ] 使用 Node.js >= 22、pnpm 10.21 安装依赖。
- [ ] 执行 `pnpm --filter @ocs-desktop/common build`。
- [ ] 执行 `pnpm typecheck`、`pnpm lint`、`pnpm test`。
- [ ] 如需平台样本，设置 `OCS_TEST_CHROMIUM` 并准备内置扩展 zip。
- [ ] 运行 `pnpm dev`，打开一个浏览器分身，确认“Agent 答题”入口。
- [ ] 用使用者自己的 Provider 账号完成“一键连接”，确认测试题通过。
- [ ] 在专用浏览器登录超星，打开练习页，执行“仅识别”和“识别并答题”。
- [ ] 用 Windows x64 发布包验证本机听力转写。在源码开发环境按说明配置 faster-whisper。
- [ ] 发布前确认 `releases/`、`node_modules`、`resources/.listening-build/`、运行数据目录未被提交。
- [ ] 提交全部新增构建文件：`packages/app/build/`、`prepare-listening.js`、`listening-requirements.txt`、`tampermonkey.manifest.json`。
- [ ] 创建公开 GitHub 仓库并推送 `main`。
- [ ] 如需签名，在 GitHub Secrets 配置 `SIGNPATH_*`，推送 `v*` tag 触发 `.github/workflows/release.yml`。
- [ ] GitHub Releases 只上传 exe/zip，不上传 `builder-debug.yml` 或整个 `releases/`。
