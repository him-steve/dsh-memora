# dsh-memora

给 DSH 的分层记忆：工作区里几个 Markdown 文件，每轮只注入约 1.4 KB，其余按需检索。

中文 | [English](README.en.md)

[![release](https://img.shields.io/github/v/release/him-steve/dsh-memora?label=release)](https://github.com/him-steve/dsh-memora/releases)
[![license](https://img.shields.io/github/license/him-steve/dsh-memora?label=license)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.x-4d6bfe)](https://github.com/deepseek-ai)

## 装

插件版：

```
dsh plugin --profile web add github:him-steve/dsh-memora
dsh web
```

或在 DSH 里让 AI 安装 `github:him-steve/dsh-memora`，或在插件市场搜索 `dsh-memora`。

文件版（不需要插件）：下载 [`dsh-memora-v0.1.0-plain.zip`](https://github.com/him-steve/dsh-memora/releases/download/v0.1.0/dsh-memora-v0.1.0-plain.zip)，把压缩包直接发给 AI，附一句：

> 按 `README.md` 的「AI 自动接入规范」把这套记忆装到当前工作区。

Agent 自行取文件、复制 `memory/`、挂载规则入口（`AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `.windsurfrules`）、读取 `L1_CORE_MEMORY.md` 并回报路径。任何能读写文件的 AI 工具均可使用；作者仅在 DSH 上实测。

![记忆页签](docs/panel-preview.png)

## 解决什么

新开对话，模型不记得上次说过什么；同一件事重复解释；已经定过的方案被重新推荐一遍。

LLM 没有跨会话状态。把结论写进文件，每轮把最必要的一小段带进上下文，是本插件做的全部。

## 结构

| 层 | 文件 | 进入上下文 | 内容 |
| --- | --- | --- | --- |
| L1 常驻 | `memory/L1_CORE_MEMORY.md` | 每轮，上限 1800 字节 | 检索顺序、写入时机、身份、硬边界 |
| L2 知识 | `memory/L2_KNOWLEDGE.md` | 按需检索 | 设备、地址、路径、账号规则、决定 |
| L3 归档 | `memory/L3_ARCHIVE_MEMORY.md` | 按需检索 | 事件经过、踩过的坑、理由 |
| L3_RAW | `memory/L3_RAW/` | 不进入 | 会话原文，只增不删 |
| L0 便利贴 | `memory/L0_RECENT.md` | 取最近两周 | 当天临时事项 |

`AGENTS.md` 是模型每轮实际读取的文件。L1 修改后通过 `memory_admin({action:"build"})` 镜像进去。

### 同义词钩子

`memory/recall_map.json` 配置词组合并。一组词互为别名，命中任一即整组检索：问「pve」可命中只写了 `192.0.2.20` 的条目。

### 全局层

`$DSH_HOME/memory/L1_CORE_MEMORY.md` → `$DSH_HOME/AGENTS.md`，跨工作区生效，只放 L1。工作区层优先级更高。

## 用

| 说法 | 动作 |
| --- | --- |
| 记一条：… | 写入缓冲，不占上下文 |
| 查一下 … | 检索 L2/L3，先过同义词钩子 |
| 整理一下 / 整理记忆 | 缓冲与未提炼原文提炼进 L2/L3 |
| 开始全量扫描 | 历史会话导入 `L3_RAW` 再逐批提炼 |
| 导入我原来的记忆 | 读取已有的 AGENTS.md / CLAUDE.md 等并按层写入 |
| 打包 | 导出单个 Markdown 记忆包 |

新开窗口接着旧活：第一句带「先查下记录再继续」；旧对话结束前把进度写进 L0。

## 首次使用

首次 `memory_init` 后分两种情况：

- 机器上有 ≥3 个 24 小时前的会话：`AGENTS.md` 顶部出现扫描提示，扫描期间保留；扫完自动补做快照、自检、定时脚本，提示消失。
- 工作区是新的：跳过扫描，直接装好快照、自检、定时脚本。

中断后调 `memory_admin({action:"onboarding-status"})` 查看剩余步骤，从断点继续。

## 6 个工具

| 工具 | 用途 |
| --- | --- |
| `memory_status` | 各层字节数、L1 是否超预算、缓冲条数、上次整理时间 |
| `memory_append` | 写一条到缓冲 |
| `memory_recall` | 关键词检索 L2/L3/L3_RAW |
| `memory_triage` | 预览待整理内容 |
| `memory_triage_commit` | 提交提炼结果到 L2/L3 |
| `memory_admin` | 其余管理动作：`init` `build` `archive` `export` `import` `restore` `onboarding-*` |

12 个工具分开注册时 schema 为 8,872 字节；合并后 6 个工具为 6,353 字节（约 1.6–1.9K token），差值即每轮固定开销。

## 数据在哪

全部在 `<工作区>/memory/`：纯 Markdown，无数据库、无外部服务、无网络请求。

- `memory_backups/<时间戳>/`：整份快照，`memory_restore` 可回滚
- `memory_backups/memora-pack-*.md`：记忆包，`memory_import` 可导入，也可交给别的记忆系统
- `memory/scripts/`：`mem.mjs` 与 `archive.mjs` 的副本，脱离插件仍可运行

卸载插件后文件保留；删除工作区才会丢。

## 命令行

不装插件也能用：

```
node memory/scripts/mem.mjs status --root <工作区>
node memory/scripts/mem.mjs init --root <工作区>
node memory/scripts/mem.mjs archive --root <工作区>
node memory/scripts/mem.mjs triage --root <工作区>
node memory/scripts/mem.mjs build --root <工作区>
```

## 记忆页签

会话顶部「记忆」页签：各层字节数、L1 预算条、缓冲与上次整理时间、全层内容、手册、打包按钮。

## 可选自动化

默认不装。`memory_admin({action:"onboarding-setup"})` 生成 `tick.cmd`、`tick.sh`、`tick.vbs`，不注册计划任务。

Windows 静默定时（需用户自行注册）：

```
schtasks /create /tn dsh-memora-export /sc hourly /mo 4 /tr "wscript.exe \"<工作区>\memory\scripts\tick.vbs\""
```

`tick.vbs` 以窗口样式 0 启动，不弹命令提示符。

## 实测数据

机器：Windows 11，DSH 0.2.x，DeepSeek-V4.1-Flash。

- 稳定后每轮输入 137–290 token，缓存命中 98.7–99.4%
- 同会话整体命中 95.6%（前两轮为冷启动）
- 无插件基线：96 个会话，命中 99.0%
- 回归 206 条、破坏性测试 90 项

## 它做不到

- 不做语义检索：关键词与同义词，无向量、无嵌入
- 不自动判断重要性：取舍发生在整理那一次对话
- 不读取其他工作区，除非显式 `all: true`
- 不改写用户手写的 `memory/*.md` 结构
- 会话存储格式变化时，历史原文可能无法解析

## 隐私

只读本工作区的 `memory/` 与会话文件；不联网、不上传、不调用外部接口。归档默认只扫当前工作区；跨区扫描需显式开启。

## 许可

MIT。作者：巴鲁斯（[github.com/him-steve](https://github.com/him-steve)）
