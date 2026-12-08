# 听力转写运行时第三方组件声明

OCS Desktop Community 的 Windows x64 发布包内置以下组件，用于本机听力题转写。各组件的完整许可证文本随安装包附带：

- Python 运行时：`resources/listening/python/LICENSE.txt`
- 语音模型：`resources/listening/model/LICENSE`
- Python 包：`resources/listening/python/site-packages/*.dist-info/` 中的许可证文件

## 主要组件

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| Python | 3.12.10 | Python Software Foundation License |
| faster-whisper | 1.2.1 | MIT |
| CTranslate2 | 4.9.2 | MIT |
| PyAV | 16.1.0 | BSD-3-Clause |
| NumPy | 2.5.5 | BSD-3-Clause |
| onnxruntime | 1.32.0 | MIT |
| tokenizers | 0.23.3 | Apache-2.0 |
| huggingface_hub | 2.6.0 | Apache-2.0 |
| protobuf | 7.36.2 | BSD-3-Clause |
| PyYAML | 6.0.4 | MIT |
| tqdm | 4.70.1 | MPL-2.0 AND MIT |
| flatbuffers | 25.12.19 | Apache-2.0 |
| OpenAI Whisper `small.en` 模型 | Systran/faster-whisper-small.en | MIT |

其余传递依赖（anyio、click、colorama、filelock、fsspec、h11、hf-xet、httpcore2、httpx2、idna、packaging、truststore、typing-extensions 等）的许可证文本同样位于对应 `*.dist-info` 目录。若某个组件未附带独立许可证文件，以该组件在上游发布页面的声明为准。

以上组件由其各自作者/团队开发并保留所有权利，与 OCS Desktop Community 无隶属或背书关系。
