# OCS AGENT v3.11.1-community.7

本版改进了超星章节测验的审核、提交和连续翻页。听力题现在可以单独设置回填和提交方式。**默认仍需人工提交。**

## 新增与调整

- 在「Agent 答题 → 答题智能体和复核设置 → 全局审核与提交」统一设置回填前是否人工确认、是否保留已有答案，以及人工或自动提交。
- 展开「高级设置」可分别调整「听力题回填」和「含听力的测验」。例如，可以让听力题逐题确认，其他题自动回填。混合测验按题型确认，整份按含听力测验的设置提交。点击「保存设置」一并保存。
- 自动提交收到成功回执后，先检查同一任务点的剩余测验，再通过课程分页区的「下一节」「下一页」或相邻页码继续。新内容加载完成后才开始答题，到末页后结束。

## 问题修复

- 提交按钮延迟出现、暂时禁用或刷新替换时，Agent 会等待并重新定位。最终确认前再次核对题目和答案，遇到未答完提示时保留弹窗。
- 修复已跳转评分页却仍提示手动提交的问题。若显示「等待核实提交结果」，请先在浏览器查看成绩或完成状态，再点击「查询提交回执」，避免重复提交。
- 翻页后回到已处理的测验，或目录还有后续章节但翻页按钮持续禁用时，任务会停止并提示核查。
- 修复 WorkBuddy 模型列表暂缺信息时，HY4 Flash 免积分版（`hy4flash-free`）的「高」推理强度被误判为不可用的问题。主答和复核均可沿用已保存的设置。

## 兼容性与升级

- 新用户的两项听力设置默认「跟随全局」。从 community.6 正式版升级时，保留原有配置和听力逐题确认、人工提交的行为。需要联动时，请将对应选项改为「跟随全局」并保存。
- 复核有分歧时需人工定稿。音频读取或转写失败、题目未完成时需人工处理。同一卡片同时有多份待交测验时，请切换到人工提交。
- 支持 Windows 10/11 x64。请先退出旧版。应用和数据目录沿用 `OCS Desktop Community`，无需迁移数据。社区版默认不自动更新，首次启动需联网下载 Chrome for Testing。

## 下载

| 文件 | 用途 |
| --- | --- |
| `ocs-desktop-community-3.11.1-community.7-win-x64.exe` | Windows 安装包，推荐一般用户使用 |
| `ocs-desktop-community-3.11.1-community.7-win-x64.zip` | 便携版，完整解压到新目录后运行 `OCS Desktop Community.exe` |
| `OCS-AGENT-3.11.1-community.7-source.zip` | 本标签完整源码，含测试、锁文件、文档和构建脚本 |
| `SHA256SUMS.txt` | 上述三个文件的 SHA-256 校验值 |

Windows 安装包未签名。请核对文件名和校验值，参阅[安装说明](https://github.com/Jiyun-abc/OCS-AGENT/blob/v3.11.1-community.7/README.md#安装-windows-版)。连续翻页已用离线页面测试，尚未用真实课程账号验证。请仅在课程允许使用 AI 的练习中使用。

[操作指南](https://github.com/Jiyun-abc/OCS-AGENT/blob/v3.11.1-community.7/docs/answering-v2.1.md) · [完整更新日志](https://github.com/Jiyun-abc/OCS-AGENT/blob/v3.11.1-community.7/CHANGELOG.community.md) · [与上一版比较](https://github.com/Jiyun-abc/OCS-AGENT/compare/v3.11.1-community.6...v3.11.1-community.7)
