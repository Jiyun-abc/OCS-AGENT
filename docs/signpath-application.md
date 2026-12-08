# SignPath Foundation 申请文案

> 将以下内容填入 SignPath Foundation / Open Source 申请表单。提交前确认仓库为 Public。

```text
Project name: OCS Desktop Community
Repository: https://github.com/Jiyun-abc/ocs-desktop-community
License: MIT
Project type: Open-source Windows desktop application (Electron + Vue + TypeScript)

Description:
A community fork of OCS Desktop that adds an AI agent answering panel for Chaoxing chapter exercises. It supports Codex, WorkBuddy, TRAE, and OpenAI API using each user's own account or API key. The repository contains no credentials, cookies, or telemetry. The Windows x64 installer bundles Electron, ScriptCat, Python 3.12, faster-whisper, PyAV, and the OpenAI Whisper small.en model for local listening transcription.

Build instructions:
- Windows x64 build environment
- Node.js 22+, pnpm 10.21
- uv and Windows built-in curl.exe
- pnpm install --frozen-lockfile
- pnpm build
- Output: Windows x64 NSIS installer and ZIP under releases/

Release process:
GitHub Releases from version tags, built by GitHub Actions using .github/workflows/release.yml.

Signing need:
Authenticode-sign the Windows application and installer to reduce SmartScreen warnings and protect users from tampered downloads.

Third-party components:
Open-source Electron/Vue/Playwright dependencies, ScriptCat (GPL-3.0), Python runtime, faster-whisper, PyAV, and the MIT-licensed OpenAI Whisper small.en model. Tampermonkey is not bundled; users download it from the Edge add-on store. Full license texts are included in the repository and installer.
```

## 申请后

1. 在 SignPath 后台创建 Organization、Project、PE Artifact Configuration 和 Signing Policy。
2. 生成 API Token。
3. 在 GitHub 仓库 Secrets 中配置：
   - `SIGNPATH_API_TOKEN`
   - `SIGNPATH_ORGANIZATION_ID`
   - `SIGNPATH_PROJECT_SLUG`
   - `SIGNPATH_POLICY_SLUG`
   - 可选 `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`
4. 推送 `v*` tag，触发 `.github/workflows/release.yml` 构建并签名。
