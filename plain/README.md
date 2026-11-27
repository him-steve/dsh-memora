# 记忆文件版（不用插件）

一套分层长期记忆，只有几个纯文本文件。放进工作区就能用：任何能读写文件的 AI 都能读——DSH、Claude、ChatGPT 项目、Cursor、Cline 都属于这一类。作者只在 DSH 上实测过，别的工具能不能顺手，取决于它怎么读规则文件。

不装插件、不用数据库、不联网。

## 三步装上

1. 把 `memory/` 整个目录放到工作区根。
2. 把 `AGENTS.sample.md` 改名为所用工具的规则文件名（DSH/Cursor 为 `AGENTS.md`），放到工作区根；或将其中条目并入该工具的系统提示。
3. 让 AI 先读 `memory/L1_CORE_MEMORY.md`。

| 工具 | 放哪 |
| --- | --- |
| DSH | 把 `AGENTS.sample.md` 改名成工作区根的 `AGENTS.md` |
| Cursor / Cline / Windsurf | `CLAUDE.md`、`.cursorrules` 或项目规则 |
| Claude 桌面 / ChatGPT 项目 | 项目说明或自定义指令，粘同一段 |
| 其他 | 任何每轮都会注入的位置 |

## 每个文件管什么

| 文件 | 作用 | 什么时候读 |
| --- | --- | --- |
| `memory/L1_CORE_MEMORY.md` | 常驻规矩：怎么查、什么时候写、人设、硬边界 | 每轮 |
| `memory/L2_KNOWLEDGE.md` | 硬事实：设备、地址、路径、项目状态 | 问到才读 |
| `memory/L3_ARCHIVE_MEMORY.md` | 决策、理由、踩过的坑 | 按关键词搜 |
| `memory/L0_RECENT.md` | 最近 14 天短期事务 | 查询涉及近 14 天时 |
| `memory/L3_RAW/` | 会话原文，一字不改 | 摘要对不上才翻 |
| `memory/recall_map.json` | 同义词表：一组词互为别名 | 查询前扩展关键词 |
| `memory/temp_new_memory.log` | 没整理的缓冲，一行一条 | 整理时清空 |
| `memory/.last-dream` | 上次整理的日期 | 判断该不该整理 |

## 日常怎么用

- 「记一条 …」→ 追加到缓冲。
- 「整理一下」→ 缓冲分拣进 L2 / L3 / L0，清空缓冲，写日期。
- 问旧事 → 先读 L2，再搜 L3，最后翻原文。

## 跟插件版差什么

插件版（`dsh-memora`）额外做这些，都是要代码的活：

- 把 DSH 的会话日志自动导成原文（解 jsonl + zstd，按会话增量）
- 面板：五层体量、缓冲进度、上次整理时间、一键打包
- 到点提醒整理（写进每轮必读的位置，不靠人记）
- 首启自动装好快照、自检、定时导出脚本

文件版没有这些，全靠人和模型照 `L1_CORE_MEMORY.md` 的规矩做。好处是不依赖任何插件、任何平台，拷走就能用。

## 换机器 / 并别人的记忆

拷目录即可。别人的记忆也是 Markdown，给个目录就能并进来。

## 许可

MIT。作者：巴鲁斯（github.com/him-steve）。
