# SignPath Foundation 申请资料

申请入口：<https://signpath.org/apply>

> 状态：2026-12-09 申请未通过。SignPath 反馈的原因是项目公开知名度、社区采用和外部背书不足；本文保留作为后续重新申请的资料。

> 除 First Name、Last Name、Email 和两项同意勾选外，以下内容均可直接复制。最后提交必须由账号本人完成。

## 表单字段

| 字段                            | 填写内容                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Project Name                    | OCS AGENT                                                                                                      |
| Repository URL                  | https://github.com/Jiyun-abc/ocs-desktop-community                                                             |
| Homepage URL                    | https://github.com/Jiyun-abc/ocs-desktop-community                                                             |
| Download URL                    | https://github.com/Jiyun-abc/ocs-desktop-community （README 的“下载与代码签名”已说明使用 SignPath Foundation） |
| Privacy Policy URL              | https://github.com/Jiyun-abc/ocs-desktop-community/blob/main/docs/privacy.md                                   |
| Wikipedia URL                   | 留空                                                                                                           |
| Tagline                         | A community fork of OCS Desktop adding an AI agent answering panel for Chaoxing exercises.                     |
| Category                        | Educational（也可选 AI Tools）                                                                                 |
| Maintainer Type                 | Individual maintainer(s)（若按社区项目填写，可选 Independent community project）                               |
| Build System                    | GitHub Actions                                                                                                 |
| First Name                      | 你本人填写                                                                                                     |
| Last Name                       | 你本人填写                                                                                                     |
| Email                           | 你本人填写                                                                                                     |
| Company Name                    | 留空或你本人填写                                                                                               |
| Primary Discovery Channel       | AI / LLM tools                                                                                                 |
| Please specify the exact source | AI assistant recommendation during project setup                                                               |
| Code of Conduct                 | 你本人勾选                                                                                                     |
| Privacy consent                 | 你本人勾选                                                                                                     |
| Marketing consent               | 可选，不勾选不影响申请                                                                                         |

## Description

```text
OCS AGENT is a community fork of OCS Desktop for Windows. It adds an AI agent answering panel for Chaoxing chapter exercises, supporting Codex, WorkBuddy, TRAE, the OpenAI API, and the DeepSeek API with each user's own account or API key. The application does not bundle credentials or telemetry. The Windows x64 installer includes Electron, ScriptCat, Python 3.12, faster-whisper, PyAV, and the OpenAI Whisper small.en model for local listening transcription.
```

## Reputation

```text
New community fork of the established OCS project:
- Upstream OCS Desktop: https://github.com/ocsjs/ocs-desktop (295 stars, 50 forks, active since 2023)
- Upstream OCS scripts: https://github.com/ocsjs/ocsjs (5,677 stars, 391 forks, active since 2020)
- This fork: https://github.com/Jiyun-abc/ocs-desktop-community

The fork builds on the upstream release and existing user base. Independent download statistics for this new repository are not yet available.
```

## Build instructions

```text
- Windows x64 build environment
- Node.js 22+, pnpm 10.21
- uv and Windows built-in curl.exe
- pnpm install --frozen-lockfile
- pnpm build
- Output: Windows x64 NSIS installer and ZIP under releases/
```

## Signing need

```text
Authenticode-sign the Windows application and installer to reduce SmartScreen warnings and protect users from tampered downloads.
```

## 提交前的最后检查

1. 确认仓库为 Public。
2. 确认 README 的“下载与代码签名”提到 SignPath Foundation。
3. 确认 `docs/privacy.md` 可访问。
4. 在申请页填写本人姓名和邮箱，勾选 Code of Conduct 与隐私同意。
5. 提交后等待 SignPath 审核。

## 审核通过后

1. 在 SignPath 后台创建 Organization、Project、PE Artifact Configuration 和 Signing Policy。
2. 生成 API Token。
3. 在 GitHub 仓库 Secrets 中配置：
   - `SIGNPATH_API_TOKEN`
   - `SIGNPATH_ORGANIZATION_ID`
   - `SIGNPATH_PROJECT_SLUG`
   - `SIGNPATH_POLICY_SLUG`
   - 可选 `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`
4. 推送 `v*` tag，触发 `.github/workflows/release.yml` 构建并签名。
