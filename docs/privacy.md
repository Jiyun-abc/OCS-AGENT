# 隐私政策

最后更新：2026-12-27

OCS AGENT（原 OCS Desktop Community）是社区维护的非官方分支，与 OCS、OpenAI、DeepSeek、腾讯、TRAE、超星均无隶属关系。

## 本软件不收集的数据

- 不向作者或任何统计服务器上传你的超星账号、密码、Cookie、API Key 或答题内容。
- 不包含遥测、使用统计、崩溃上报或广告 SDK。

## 软件更新

手动检查或启用启动检查时，应用会请求 GitHub 上 Jiyun-abc/OCS-AGENT 的最新正式发行信息。检查不需要登录，不发送题面或账号信息。确认下载后，更新包暂存在应用数据目录的 `updates` 下。

## 保存在本机的数据

| 数据             | 位置                                     | 说明                                              |
| ---------------- | ---------------------------------------- | ------------------------------------------------- |
| OpenAI API Key   | 应用数据目录 `answering/openai.key`      | 使用 Electron safeStorage（Windows DPAPI 等）加密 |
| DeepSeek API Key | 应用数据目录 `answering/deepseek.key`    | 使用 Electron safeStorage（Windows DPAPI 等）加密 |
| 超星登录态       | 应用数据目录 `answering/profiles/<hash>` | 专用 Chromium profile，仅本机使用                 |
| 自动答题摘要 | 应用数据目录 `answering/profiles/<hash>/ocs-last-summary` | 系统安全存储可用时加密保存各分身最近一次的起止目录和答题统计，删除分身时一并清理 |
| Codex 登录       | 用户主目录 `~/.codex`                    | 由官方 Codex CLI 管理                             |
| WorkBuddy 登录   | 用户主目录 `~/.ocs-workbuddy-code`       | OCS 专用 CLI 配置目录                             |
| TRAE 登录        | 用户主目录 `~/.ocs-trae-code`            | OCS 专用 CLI 配置目录                             |

删除应用数据目录即可清除本机配置、登录态和密钥。如与他人共用同一个 Windows 账户，还应清理上述 CLI 登录目录。

## 发送给第三方智能体的数据

只有在你勾选“允许发送题面数据”并开始答题后，本软件才会把当前任务中待答题的题干、选项、题图、匹配到的同页或同章前页阅读原文、听力转写文本以及必要的提示词发送给你选择的答题和复核服务：

- Codex / OpenAI API：发送给 OpenAI
- DeepSeek API：发送给 DeepSeek
- WorkBuddy：发送给腾讯
- TRAE：发送给 TRAE

请求使用你自己的账号或 API Key，并受对应服务商的隐私政策约束。本软件不会把数据发送给上述服务商之外的其他服务器。

## 诊断导出

诊断导出只包含运行状态、汇总计数、Token/积分用量、错误码和 Provider 失败信息，不包含题干、答案、API Key 或登录 Cookie。

## 联系方式

如对隐私政策有疑问，请在本仓库提交 Issue：
<https://github.com/Jiyun-abc/OCS-AGENT/issues>
