# 知识库索引

本目录汇总制作「企鹅提词板」所需的知识：酒馆助手与 SillyTavern 的官方文档、类型定义、
官方源码，以及公开的社区文档。API 签名都已核对过原始 `.d.ts`，确保准确。

> 阅读顺序建议：01 → 02 → 03 → 04 → 05 → 08 → 06 → 07

## 版权与出处

本知识库的内容都基于**公开资料**整理，**不含任何第三方作品的代码摘录**。

- 酒馆助手接口签名：[JS-Slash-Runner](https://github.com/N0VI028/JS-Slash-Runner) 的 `@types/` 类型定义与官方文档
- SillyTavern 机制描述：[官方源码](https://github.com/SillyTavern/SillyTavern)，核实版本 1.19.0
  （见 [09-输入框机制源码核实.md](09-输入框机制源码核实.md)）
- 编写模板与工具：[tavern_helper_template](https://github.com/StageDog/tavern_helper_template)

## 目录

> 说明：01-08 提炼自上述公开资料；09 是直接拉取 SillyTavern 官方源码核实的补充，
> 两者若有冲突以 09 为准。

| 文档 | 内容 | 什么时候看 |
| --- | --- | --- |
| [01-基础概念与技术选型.md](01-基础概念与技术选型.md) | 酒馆助手脚本 / 前端界面 / 原生插件三种形态的区别，本项目为什么选脚本 | 想搞清楚"我到底该做哪种东西"时 |
| [02-酒馆助手API参考.md](02-酒馆助手API参考.md) | `TavernHelper` 全局对象全部接口，脚本按钮、事件、变量、消息、4.12+ 文件 API 与版本门禁 | 写代码要查 API 时 |
| [03-输入框注入方案.md](03-输入框注入方案.md) | **本项目核心**：往 `#send_textarea` 注入文本并控制光标位置的完整方案 | 实现"点击条目注入"时 |
| [04-数据持久化.md](04-数据持久化.md) | 七种变量作用域、localStorage、版本迁移，以及本项目双池（通用/本卡）与文件备份的现状 | 设计条目存储或备份时 |
| [05-UI模式.md](05-UI模式.md) | 悬浮球、悬浮面板、居中弹窗、拖动、主题适配的现成代码骨架 | 做界面时 |
| [06-酒馆命令手册速查.md](06-酒馆命令手册速查.md) | STscript 命令分类与高频命令（`/setinput`、`/trigger`、`/popup` 等） | 需要走命令通道时 |
| [07-避坑清单.md](07-避坑清单.md) | 从真实项目踩坑总结的必读规则，出错时先查这里 | 每次写代码前扫一眼 |
| [08-构建与分发.md](08-构建与分发.md) | 脚本 JSON 封装格式、构建校验与原子写入、`.script-id` 纪律、自动更新 loader 与 CDN 缓存 caveat | 准备打包发布时 |
| [09-输入框机制源码核实.md](09-输入框机制源码核实.md) | 拉取 SillyTavern 1.19.0 官方源码核实的输入框机制，含每条结论的源码出处 | 03 文档想深究"为什么"、或注入出问题时排查 |
| [10-世界书绑定脚本评估.md](10-世界书绑定脚本评估.md) | 酒馆助手 4.13 世界书绑定脚本是什么、对本工具分发的利弊与不做结论 | 考虑新增分发形态时 |

## 核心结论速览

1. **技术选型**：做成「酒馆助手脚本」（单文件 JS，贴进酒馆助手脚本库），不做原生插件。理由见 01。
2. **入口**：`appendInexistentScriptButtons()` + `eventOn(getButtonEvent('按钮名'), cb)` 注册酒馆脚本按钮；另有可拖动悬浮球作为常驻入口。
3. **注入输入框**：`#send_textarea` 是输入框 id，改 `value` 后必须 `dispatchEvent(new Event('input', {bubbles: true}))`，光标用 `setSelectionRange()` 控制（详见 03）。
4. **数据存储**：本项目是双池——通用池存全局变量 `{type: 'global'}`（含设置，跨角色卡可用），本卡池存角色卡变量 `{type: 'character'}`（随卡导出、换卡会被覆盖）；酒馆助手 4.12+ 时另自动备份到酒馆存档 `users/files/`（见 04）。
5. **最高优先级避坑**：所有全局 API 都要 `typeof fn === 'function'` 防御；脚本运行在 iframe 里，操作酒馆页面必须用 `window.parent.document`；初始化前先清理旧实例。

## 资料出处

全部来自下面这些公开来源：

| 来源 | 用到了什么 |
| --- | --- |
| [JS-Slash-Runner](https://github.com/N0VI028/JS-Slash-Runner) | 接口定义 22 个 `.d.ts`、官方文档 66 篇 |
| [tavern_helper_template](https://github.com/StageDog/tavern_helper_template) | `@types/` 全量类型定义、`util/` 工具、`slash_command.txt` |
| [SillyTavern](https://github.com/SillyTavern/SillyTavern) | 输入框机制的源码核实（版本 1.19.0） |

权威入口：

- 酒馆助手官方文档：<https://n0vi028.github.io/JS-Slash-Runner-Doc>
- 酒馆助手源码：<https://github.com/N0VI028/JS-Slash-Runner>
- 编写模板（青空莉）：<https://stagedog.github.io/青空莉/工具经验/实时编写前端界面或脚本/>
- 命令手册：<https://rentry.org/sillytavern-script-book>
- SillyTavern 源码：<https://github.com/SillyTavern/SillyTavern>
