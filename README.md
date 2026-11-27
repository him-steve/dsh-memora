# dsh-memora

[![Release](https://img.shields.io/github/v/release/him-steve/dsh-memora?label=release)](https://github.com/him-steve/dsh-memora/releases)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.x-5a67d8)](https://github.com/deepseek-ai)

给 AI 加一套分层记忆：每轮只占几百 token 知道你是谁，剩下的存在磁盘上，用到再翻。

文件是本体，插件只是壳。插件坏了、DSH 升级了、你换了别的客户端，`memory/` 里的东西都还在。

![记忆页签](docs/panel-preview.png)

## 为什么有这个东西

我用 DSH 久了，最烦两件事：换个会话它就不记得我；为了让它记得，我得把一堆背景每轮重发一遍。

后来我把自己的分层记忆整理成了这个插件。实测数据：

- 记忆库总共约 13.9 万字节（≈4.6 万 token）
- 每轮真正进上下文的只有 670 字节（≈220 token）
- 剩下的 99.5% 躺在磁盘上
- 真机 10 轮对话：稳定后每轮输入 137–290 token，缓存命中 98.7%–99.4%（整体 95.6%，前两轮冷启动拉低）；同机器不开插件的基线是 99.0%
- 6 个工具的 schema 合计 6,353 字节（≈1.6–1.9K token），合并前 12 个是 8,872 字节

省 token 只是结果。真正的做法是**按「读的代价」分层，不按「重要性」分层**——因为每轮都读的东西，多一个字都是长期成本。

## 分层

| 层 | 文件 | 什么时候读 | 预算 |
|---|---|---|---|
| L1 常驻 | `memory/L1_CORE_MEMORY.md` | 每轮（镜像进 `AGENTS.md`） | ≤1800 字节（约 600 token） |
| L2 知识 | `memory/L2_KNOWLEDGE.md` | 话题落到具体事实 | 不注入 |
| L3 归档 | `memory/L3_ARCHIVE_MEMORY.md` | 按关键词检索 | 不注入 |
| L3_RAW 原文 | `memory/L3_RAW/` | 摘要对不上时 | 永不删 |
| L0 便利贴 | `memory/L0_RECENT.md` | 问「前几天那事」 | 不进检索 |
| recall_map 钩子 | `memory/recall_map.json` | 每次 `memory_recall` 先过一遍 | 手写几十行 |

判断一条东西进哪层，只问一句：**不遵守会出事故吗？**

- 会 → L1。它每轮都在花钱，所以必须人点头才能改
- 不会，但要精确 → L2
- 是决策、理由、踩过的坑 → L3
- 是原始材料 → L3_RAW
- 是最近两周的琐事 → L0

## 同义词钩子（`recall_map.json`）

你说的词和你记下来的词常常不是一个：问「pve 那台机器还有多少内存」，L2 里写的是「192.168.1.10 跑着虚拟机」。只按字面搜，一条都命不中。

`memory/recall_map.json` 是手写的同义词表，一组词互为别名，命中任意一个就把整组一起搜：

```json
{
  "_说明": "一组里的词互为别名，命中任意一个就把整组拿去搜 L2 / L3",
  "pve": ["PVE", "proxmox", "宿主机", "192.168.1.10"],
  "nas": ["NAS", "群晖", "synology"]
}
```

- 只放**稳定、不会变的名字**（主机名、型号、别名）。会漂移的词放进去，召回会被噪声淹掉
- 以 `_` 开头的键是注释，不参与扩展
- 文件坏了或不存在就当没钩子，不影响检索

## 全局层（跨工作区）

上面五层是「一个工作区一套」。但有些规矩换个项目也成立——称呼、语气、什么情况下必须先问。这些写在工作区的 L1 里，等于每个项目抄一遍，抄着抄着就不一致了。

所以另有一套全局的，只有 L1，没有 L2/L3：

| 项 | 位置 |
|---|---|
| 全局 L1 | `$DSH_HOME/memory/L1_CORE_MEMORY.md`（`DSH_HOME` 没设就是 `~/.dsh`） |
| 镜像 | `$DSH_HOME/AGENTS.md` |
| 开关 | `memory_admin（action: init） --scope global`（只建全局）；`--scope both`（两边一起） |

- 全局只放「换个工作区也成立」的东西：我是谁、说话什么调子、跨工作区红线。设备、路径、项目细节留在工作区——它们本来就只在一个项目里成立。
- 两个 `AGENTS.md` 都会被 DSH 注入，全局的在前、当前工作区的在后。真冲突了，更具体的那份（工作区）说了算，这是 DSH 自己的优先级规则。
- 改全局 L1 一样要同步：改完跑 `memory_admin（action: build） --scope global`。`memory_status` 会告诉你全局层建没建、跟 `AGENTS.md` 对不对得上（`synced: false` 就是没同步）。

## 两个版本：插件版 与 文件版

同一套记忆，两种用法，内容同源：

| | 插件版（本仓库主体） | 文件版（`plain/`） |
|---|---|---|
| 怎么装 | 装插件 | 把 `plain/` 里的 `memory/` 与 `AGENTS.md` 拷进工作区 |
| 要什么环境 | DSH | 任何能读写文件的 AI（DSH、Claude、ChatGPT 项目、Cursor、Cline） |
| 会自己做的事 | 会话日志自动导原文、面板、到点提醒整理、快照、自检、定时导出 | 没有，全按规矩手动做 |
| 记忆本身 | 一样的几个 Markdown 文件 | 一样 |

文件版是给「不想装插件」和「不用 DSH」的人准备的：`plain/README.md` 就是装法说明，`plain/memory/L1_CORE_MEMORY.md` 是规矩本体。它就是插件导出的记忆包去掉代码之后的样子——两边的 L2/L3/L0 模板由 `tools/make-plain.mjs` 从同一份 `templates/` 生成，不会漂。

文件版是纯 Markdown，任何会读文件的 AI 都能用——Antigravity、Claude Code、Cursor、Cline 之类，喂给它的工作区就能读。**诚实说明：作者只在 DSH 上实测过**，别的客户端能用是格式上成立，不是实测结论。

## 装

三种装法，任挑一个。注意 `plugin_manager` 是 AI 的工具名、`dsh plugin` 是终端命令，别混。

**1. 丢给 AI 一句链接（最省事）**

在 DSH 任意会话里说：

> 用 plugin_manager 的 install_bundle 装 `github:him-steve/dsh-memora`

底层就是 `pnpm add`，所以三种写法都认：`github:用户名/仓库`、`https://github.com/用户名/仓库`、本地绝对路径（本地建议加 `link:`）。装完重启 DSH。

**2. 界面里加**

DSH 的「插件」面板 → 添加 → 填仓库地址。

**3. 命令行**

```bash
dsh plugin --profile web add github:him-steve/dsh-memora
```

profile 名换成你自己的（桌面端一般是 `desktop`），这条命令会把参数转给该 profile 目录里的 pnpm。装完重启。

**4. 插件市场**

市场收录之后可以直接搜「记忆」点安装。市场卡片上的安装命令是从这份 README 里抓出来的，所以上面这几行不是给人看的装饰，它就是卡片显示的内容。

装完对 AI 说一句「初始化记忆」，它会跑 `memory_admin（action: init）`，并在你的工作区建出：

```
memory/
  L0_RECENT.md          便利贴
  L1_CORE_MEMORY.md     常驻规矩（预算 1800 字节）
  L2_KNOWLEDGE.md       热知识
  L3_ARCHIVE_MEMORY.md  归档
  L3_RAW/               原文
  applied/              每次整理的归档
  topics/               长内容主题文件，正文可搜
  TOPICS.md             自动生成的主题索引
  temp_new_memory.log   缓冲
  scripts/mem.mjs       命令行工具（插件失效时靠它）
  .gitignore            默认整目录不进 Git
AGENTS.md               一段带版本号的记忆导航
```

如果你机器上已经有 `AGENTS.md`、`CLAUDE.md`、`.cursorrules` 这类旧笔记，`memory_admin（action: import）` 能读进来，按分层分拣，不用重新交代一遍。

手上如果是一个 `memora-pack-*.md` 记忆包（面板「打包」或 `memory_admin（action: export）` 生成的），`memory_admin({action:"import", from: "那份文件"})` 会按包里的 `<!-- file: memory/… -->` 段原样写回，导之前先给现有记忆打快照。

如果是全新记忆，`memory_admin（action: init）` 会顺带给你一段「第一天该问什么」，让 AI 先问清楚称呼、底线、常用设备，再动手写。

## 用

日常三句话：

- **「记一条：……」** → 进缓冲，不占上下文
- **「查一下……」** → 只在记忆里搜，返回 `文件:行号 内容`
- **「整理记忆」** → 把缓冲归纳进 L2/L3，清场，归档

整理必须由模型做：归纳是语义判断，插件不会调 LLM。插件只管备料和落盘。

### 新开窗口接着旧活

换会话不等于失忆，但模型不会自动去翻。两个小习惯，比什么技巧都管用：

- 新窗口第一句顺嘴带一句「先查下记录再继续」，它就会先 `memory_recall` 再答，而不是顺着你的话编。
- 旧对话收工前让它往 `L0` 留一条交接：「把当前进度写一条到 L0」，下次新窗口问「接着上次」就能接上。

L1 里已经写死了这条：用户说「继续」「上次」「之前」「那个」这类没交代背景的话，先查记忆再答，不许猜着编。

## 工具：6 个

五个常驻，管理类收进一个开关：

| 工具 | 干什么 |
| --- | --- |
| `memory_status` | 体检：各层体量、缓冲条数、上次整理、首启进度 |
| `memory_append` | 记一条，默认进缓冲 |
| `memory_recall` | 全文检索（L2/L3/topics/原文），返回 `文件:行号 内容` |
| `memory_triage` | 备料：把缓冲和未提炼的原文摆出来 |
| `memory_triage_commit` | 落盘：归纳结果写进 L2/L3，清缓冲，写台账 |
| `memory_admin({action})` | 其余全部：`init` / `build` / `archive` / `export` / `import` / `restore` / `onboarding-status|setup|tick|skip|done|reset` |

为什么合并：工具定义每轮都随请求发一遍。12 个分开时 schema 实测 8,872 字节（约 2.2–2.7K token），比 L1 那 1,800 字节还贵三倍多；合并成 6 个后实测 6,353 字节（约 1.6–1.9K token），省下约 2.5KB。

## 第一次用：一次装好，断了能补

初始化时它先看一眼这台机器：**以前聊过没有**。

- **新工作区**（没有旧对话）——全量扫描对它是纯浪费。跳过，初始化当场把快照、自检、定时脚本装好，直接可用。之后按正常作息整理（7 天一次，或缓冲满 20 条）就行。
- **这台机器上已经有旧对话**（超过 3 个 24 小时前的会话）——那才需要全量扫描，否则记忆只能记住「从今天起」的事。

需要扫描时，`AGENTS.md` 的记忆段顶上会挂一条清单式提示，**每轮都在**，但它不抢你正在做的事：

```
## ⏳ 记忆还没装完
（台账里还有没扫完的会话）
- ⏳ 全量扫描历史对话 —— …
- ⏳ 打一份记忆快照 —— …
- ⏳ 跑一遍自检 —— …
- ⏳ 生成定时导出脚本 —— …
```

它只在四步都做完后才消失。**提法**：模型先办完你这一轮的事，再顺口说明还差什么、大概多少个会话、大致多少 token，问你「要不要现在开始」；你说以后再说，它就记一句「首启推迟」，下一轮同样方式再问一遍。

| 步骤 | 调用 | 作用 |
| --- | --- | --- |
| ① 扫描 | `memory_admin({action:"archive"})` 反复调到「还没扫过」归零 | 把本工作区的历史会话解成 `memory/L3_RAW/` 原文（要跨工作区扫才加 `all: true`） |
| ② 提炼 | 循环 `memory_triage` / `memory_triage_commit`，一批 8 篇 | 原文归纳进 L2（事实）和 L3（历史决策） |
| ③ 安装 | `memory_admin({action:"onboarding-setup"})` | 一次做完**快照**（`memory_backups/<时间戳>/`）、**自检**（十来项 PASS/FAIL）、**定时脚本**（`memory/scripts/tick.cmd` / `tick.sh`） |
| ④ 收尾 | `memory_admin({action:"onboarding-done"})` | 核对全部归零后摘掉提示 |

**成本**：一个会话解成原文大约几十 KB，100 个会话是 7 MB 上下，模型读一遍是几十万 token 级。所以第一步它会先把「多少个会话、大概多少内容」报给你，再问你要不要开工。

**默认只扫当前工作区**。`~/.dsh/sessions` 里还有别的项目的对话——那些不会自动进来。确实想把别的项目的记录也收进来，才显式说「跨工作区扫」或调 `memory_admin({action:"archive", all: true})`。

**中途断了不用重来**：进度和每一步的勾记在 `memory/.onboarding.json`。说一句「接着装」，模型先调 `memory_admin({action:"onboarding-status"})` 看还差哪步——已经扫过的会话不会再解一遍，已打勾的安装项也跳过。

**有不想装的项**：`memory_admin({ action: 'onboarding-skip', step: 'tick' })` 标掉，不挡收尾。定时脚本只生成文件，**不会自动注册计划任务**；想让它跑，自己去任务计划程序（Windows）或 `crontab -e`（Linux/macOS）挂上。

**自检随时能查**：`memory_admin({action:"onboarding-status"})` 看清单，或 `doctor` 逐项看（L1 是否超预算、`AGENTS.md` 和 L1 是否同步、`recall_map.json` 有没有坏、有没有快照……）。

**想重新打开提示**（比如换了台机器要重扫）：`memory_admin({action:"onboarding-reset"})`。

老工作区（升级上来的、没有 `.onboarding.json` 的）按「有旧对话」处理——历史确实还没进记忆。已经扫过的，跑一次 `memory_admin({action:"onboarding-done"})` 就摘掉。

**换机器/换用户**：`~/.dsh/.dsh-memora.json` 记着「这台机器装过没有」。新机器第一次装、库里有旧对话才会摆扫描提示；同一个库里再新开工作区就不摆了。想强制重扫，`memory_admin({action:"onboarding-reset"})`。

## 整理不用你记：它自己会催

模型没有「今天是几号」的自觉，所以提醒不能靠它想起来，得写进它每轮必读的地方。

`memory_status` / `memory_append` 每次被调用，都会重算一次作息（缓冲条数、距上次整理几天），
然后把结论写进 `AGENTS.md` 的记忆段顶部——分两档：

**轻提示**（隔了 1 天，或缓冲攒到 8 条）：

```
<!-- dsh-memory-layers:dream -->
## 💭 顺嘴提一句
（缓冲 9 条）
这轮谈完，顺嘴问一句「要不我把这些整理进记忆？」——只问一次，不催、不打断。
他点头再做 memory_triage → memory_triage_commit；摇头就把这事放下。
<!-- /dsh-memory-layers:dream -->
```

**该做了**（缓冲满 20 条，或隔了 7 天）：同上，但措辞硬一点，仍然**先问一句**，不擅自打断正事。

两档都是征询式：**同意才做，不同意就翻篇**，也不重复追问。整理完（换了 `.last-dream`）下次 build 这段就消失——每次都重算，不用手删。

三道保险，缺一条都不算「无感」：

1. **模型每轮读到的 AGENTS.md** 里有这段（主路径，用户什么都不用说）
2. **面板**顶上：满了是红胶囊「缓冲满了，该整理」，没满但聊得多了是浅色「聊了不少，可以整理了」
3. **定时任务**（`memory/scripts/tick.vbs`，隐藏窗口）每 4 小时跑一次导出，顺手刷新这段提示——你不聊天，日子也照样在过

定时任务什么时候真跑由系统调度（比如挑机器空闲/电价低的时段，错过了下次补），插件只负责把脚本放到位；挂一次的命令在「可选自动化」一节，不挂也不影响前两道。

## 已经有记忆了

不少人换过来的第一句话是「我 AGENTS.md 里写了一大堆」。不用重讲一遍：

说一句 **「导入我原来的记忆」**，插件会读工作区里的 `AGENTS.md` / `CLAUDE.md` / `.cursorrules` / `README.md` / `NOTES.md`，把内容摆给你看，然后按这个规矩分拣：

- 规矩和红线 → L1（**先给你看候选，等你点头才写**，因为它每轮都花钱）
- 具体事实（设备、地址、路径）→ L2
- 有理由的历史（为什么没选那个方案）→ L3
- 长原文 → L3_RAW

只读不改原件，导入完那些文件你留着删都行。

### 已经在用别的记忆系统的：只接管，不初始化

`memory/L1_CORE_MEMORY.md` 存在，并且 L2 有事实、L3 有段、`L3_RAW/` 有原文（任一即可），`memory_admin（action: init）` 就不初始化了：

- 不建模板、不覆盖任何文件、不往 `memory/scripts/` 塞副本
- 不往 `AGENTS.md` 追加记忆段，也不摆「首启未完成」的提示
- 只登记一句「这个工作区已经接进来了」，然后 `memory_recall` / `memory_append` / `memory_triage` 直接用

你原来的 `memory/`、`AGENTS.md`、脚本一个字都不动。想让它同时接管 `AGENTS.md` 里那段，得明确说一句，才会跑 `memory_admin({action:"build", allowAppend: true})`。

同一个规矩也管「工作区已经有 `AGENTS.md`、但里面没有记忆段」的情况：**默认不追加**，因为那是改你自己的文件。

### 卸了再装：不重复、不打架

用一阵删掉插件、过半年再装回来，是常见路径。重装时它做的是「接管」，不是「重建」：

- 已有的 `memory/` 原样保留，`L2` / `L3` 不会被二次写入
- 已经扫过的会话不会重扫（台账在 `memory/triage.json`，按会话 id + 时间记账）
- `AGENTS.md` 里的记忆段只会有**一段**：就算文件里被追加过两段，`memory_admin（action: build）` 也会合并成一段
- 老版本留下的状态文件（没有分步字段）不会被拿今天的标准回头判「没装完」


## 改坏了能修

L1 少一节，整套记忆就失能了（模型不知道该去查，或者不知道红线在哪）。所以：

- `memory_status` 检查骨架节在不在，缺了报红
- 缺骨架节时，`memory_triage_commit` **直接拒绝执行**
- 每次 L1 有改动，自动存一份 `applied/L1-<时间>-<哈希>.md`
- `memory_admin（action: restore）` 三档恢复：只补缺失的节 / 整份换回模板 / 从某个历史版本恢复
- 整个 `memory/` 被搞乱了，用 `memory_admin({action:"restore", snapshot: "2026-11-27T12-00-00"})` 从某份快照整份拷回来（恢复前会先给当前状态再存一份）
- `AGENTS.md` 里留了个只有开头、没有结尾的记忆段标记（写到一半断了，或者用户自己贴的）：`memory_admin（action: build）` 不会替你切，先返回 `stray-marker`；确认要重建再加 `{ repair: true }`

这三条是代码层的，改文本绕不过去。

## 命令行（不装插件也能用）

`memory/scripts/mem.mjs` 零依赖，只需要 node：

```bash
node memory/scripts/mem.mjs status  --root .
node memory/scripts/mem.mjs init    --root /path/to/workspace
node memory/scripts/mem.mjs append  --root . "记一条"
node memory/scripts/mem.mjs recall  --root . "NAS"
node memory/scripts/mem.mjs build   --root .            # 把 L1 同步进 AGENTS.md
node memory/scripts/mem.mjs triage  --root .            # 整理前先看这一桌有什么
node memory/scripts/mem.mjs archive --root .            # 把新会话导成 L3_RAW 原文
node memory/scripts/mem.mjs dream   --root .
node memory/scripts/mem.mjs commit  --root . --digest <dream 给的> --note "结论…"
```

这是退路。插件因为 DSH 版本变了装不上，或者你换了别的客户端，`memory/` 和 `mem.mjs` 都还在。

## 记忆页签

会话顶部多一个「记忆」页签：五层多大、L1 有没有超预算、缓冲攒了几条、多久没整理。点小卡能看那层全文。只读——要改内容就说话。

右上角「手册」是用法速查：五层各管什么、说哪句话触发什么、隐私边界、坏了自己怎么修。忘了就说一句、点开看一眼，不用翻这个 README。

## 可选自动化（默认一件都不装）

这几样能省事，但都要动系统或读别的工作区，所以默认关着，只摆出来让人挑：

| 选项 | 干什么 | 为什么要问一声 |
|---|---|---|
| 定时增量导出 | 每 4 小时把新会话导成原文 | 要建计划任务，会常驻 |
| 跨工作区导出 | `memory_admin（action: archive）` 本身扫 `$DSH_HOME/sessions` 下所有工作区 | 会把你别的项目的对话也导进这个工作区的 `L3_RAW` |
| 快照备份 | 把整个 `memory/` 打时间戳副本 | 占盘 |
| 主题分档 | 长内容按主题拆进 `memory/topics/` | 多一层结构，不常用反而乱 |

要哪个就说一声，不要就当没有——随时都能加。

### 定时导出不会弹窗

`memory_admin({action:"onboarding-setup"})` 会在 `memory/scripts/` 里生成三个文件，其中 `tick.vbs` 是给计划任务用的：它用 `wscript` 以**隐藏窗口**方式跑 `tick.cmd`（窗口样式 `0`），既不弹命令提示符，也不抢你当前窗口的焦点——这跟你手动双击 `tick.cmd` 的效果不一样。

挂上去（4 小时一次，自己改间隔）：

```
schtasks /create /tn dsh-memora-export /sc hourly /mo 4 ^
  /tr "wscript.exe \"C:\你\的工作区\memory\scripts\tick.vbs\""
```

卸载：`schtasks /delete /tn dsh-memora-export /f`。

两个细节：

- 脚本会自动选运行时：机器上有 `node` 就用 `node`，没有就用 DeepSeek Harness 本体加 `ELECTRON_RUN_AS_NODE=1`（行为等同于 node），所以装了 DSH 就能跑。
- 计划任务不继承你当前的环境变量，所以 `DSH_HOME` 不是默认的 `~/.dsh` 时，生成时会把它的值写死进脚本。

手动试一次（不建任务）：

```
wscript //nologo "C:\你\的工作区\memory\scripts\tick.vbs"
```

跑完看 `memory/scripts/tick.log`，不该有任何窗口闪出来。

## 它做不到的事

这段建议先看，再决定装不装。

- **不会自动记住。** 没有「悄悄记下一切」这回事。要么你说「记一条」，要么模型判断值得记。没有后台进程在偷听。
- **不是向量检索。** `memory_recall` 就是全文匹配，关键词对不上就搜不到。想更准，主题文件里多写几个别名。
- **提炼一定会丢细节。** 整理是模型归纳，归纳就有损。所以原文永久保留，摘要对不上时能翻回去。
- **模型可以不听。** L1 里的规矩是提示词，不是代码门禁。碰上不听话的模型，它可能就是不查记忆直接编。插件能做的只有把规矩摆在那儿，以及在你改坏结构时报警。
- **只在 DSH 里自动注入。** 换了客户端，得你自己把 L1 贴进系统提示。

## 隐私

`memory/.gitignore` 写的是 `*`，整个 `memory/` 不进版本控制——里面会有你的主机名、IP、路径、口令位置。要备份用 rsync 之类，别用 Git。

## 许可

MIT

作者：巴鲁斯（GitHub [@him-steve](https://github.com/him-steve)）
