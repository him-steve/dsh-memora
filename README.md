# dsh-mem5

给 AI 加一套分层记忆：每轮只占几百 token 知道你是谁，剩下的存在磁盘上，用到再翻。

文件是本体，插件只是壳。插件坏了、DSH 升级了、你换了别的客户端，`memory/` 里的东西都还在。

## 为什么有这个东西

我用 DSH 久了，最烦两件事：换个会话它就不记得我；为了让它记得，我得把一堆背景每轮重发一遍。

后来我把自己的分层记忆整理成了这个插件。实测数据：

- 记忆库总共约 13.9 万字节（≈4.6 万 token）
- 每轮真正进上下文的只有 670 字节（≈220 token）
- 剩下的 99.5% 躺在磁盘上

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

你说的词和你记下来的词常常不是一个：问「pve 那台机器还有多少内存」，L2 里写的是「192.0.2.10 跑着虚拟机」。只按字面搜，一条都命不中。

`memory/recall_map.json` 是手写的同义词表，一组词互为别名，命中任意一个就把整组一起搜：

```json
{
  "_说明": "一组里的词互为别名，命中任意一个就把整组拿去搜 L2 / L3",
  "pve": ["PVE", "proxmox", "宿主机", "192.0.2.10"],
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
| 开关 | `memory_init --scope global`（只建全局）；`--scope both`（两边一起） |

- 全局只放「换个工作区也成立」的东西：我是谁、说话什么调子、跨工作区红线。设备、路径、项目细节留在工作区——它们本来就只在一个项目里成立。
- 两个 `AGENTS.md` 都会被 DSH 注入，全局的在前、当前工作区的在后。真冲突了，更具体的那份（工作区）说了算，这是 DSH 自己的优先级规则。
- 改全局 L1 一样要同步：改完跑 `memory_build --scope global`。`memory_status` 会告诉你全局层建没建、跟 `AGENTS.md` 对不对得上（`synced: false` 就是没同步）。

## 装

三种装法，任挑一个。注意 `plugin_manager` 是 AI 的工具名、`dsh plugin` 是终端命令，别混。

**1. 丢给 AI 一句链接（最省事）**

在 DSH 任意会话里说：

> 用 plugin_manager 的 install_bundle 装 `github:steve/dsh-mem5`

底层就是 `pnpm add`，所以三种写法都认：`github:用户名/仓库`、`https://github.com/用户名/仓库`、本地绝对路径（本地建议加 `link:`）。装完重启 DSH。

**2. 界面里加**

DSH 的「插件」面板 → 添加 → 填仓库地址。

**3. 命令行**

```bash
dsh plugin --profile web add github:steve/dsh-mem5
```

profile 名换成你自己的（桌面端一般是 `desktop`），这条命令会把参数转给该 profile 目录里的 pnpm。装完重启。

**4. 插件市场**

市场收录之后可以直接搜「记忆」点安装。市场卡片上的安装命令是从这份 README 里抓出来的，所以上面这几行不是给人看的装饰，它就是卡片显示的内容。

装完对 AI 说一句「初始化记忆」，它会跑 `memory_init`，并在你的工作区建出：

```
memory/
  L0_RECENT.md          便利贴
  L1_CORE_MEMORY.md     常驻规矩（预算 1800 字节）
  L2_KNOWLEDGE.md       热知识
  L3_ARCHIVE_MEMORY.md  归档
  L3_RAW/               原文
  applied/              每次做梦的归档
  topics/               长内容主题文件，正文可搜
  TOPICS.md             自动生成的主题索引
  temp_new_memory.log   缓冲
  scripts/mem.mjs       命令行工具（插件失效时靠它）
  .gitignore            默认整目录不进 Git
AGENTS.md               一段带版本号的记忆导航
```

如果你机器上已经有 `AGENTS.md`、`CLAUDE.md`、`.cursorrules` 这类旧笔记，`memory_import` 能读进来，按分层分拣，不用重新交代一遍。

如果是全新记忆，`memory_init` 会顺带给你一段「第一天该问什么」，让 AI 先问清楚称呼、底线、常用设备，再动手写。

## 用

日常三句话：

- **「记一条：……」** → 进缓冲，不占上下文
- **「查一下……」** → 只在记忆里搜，返回 `文件:行号 内容`
- **「做一次梦」** → 把缓冲归纳进 L2/L3，清场，归档

做梦必须由模型做：归纳是语义判断，插件不会调 LLM。插件只管备料和落盘。

## 第一次用：全量扫描是强制的

刚装上的记忆是空的——L1 只有模板，L2/L3 什么都没有。不扫历史对话，它永远只能记住「从今天起」的事。

所以第一次初始化之后，`AGENTS.md` 的记忆段顶上会挂一条强制提示：

```
## ⛔ 首启未完成：全量扫描
```

这条提示**每轮都在**，优先级高于你眼下让它做的别的事（除非你说「先别扫，我要救火」）。它只在两件事都归零后才会消失：所有会话都扫过、所有原文都提炼完。

流程（模型自己会推，你不用记）：

1. `memory_archive({ all: true })` 把 `~/.dsh/sessions` 里的历史会话解成原文，一轮 1000 个，没扫完接着调
2. 循环 `memory_triage` / `memory_triage_commit`，一批 8 篇把原文归纳进 L2/L3
3. 全零后 `memory_onboarding({ action: 'done' })` 收尾，提示自动从 `AGENTS.md` 摘掉

**成本**：一个会话解成原文大约几十 KB，100 个会话是 7 MB 上下，模型读一遍是几十万 token 级。所以第一步它会先把「多少个会话、大概多少内容」报给你，再开工。

想中途停：直接说「今天先扫到这」，进度记在 `memory/.onboarding.json`，下次自动接着扫，不会重头来。

想重新打开提示（比如换了台机器要重扫）：`memory_onboarding({ action: 'reset' })`。

老工作区（升级上来的、没有 `.onboarding.json` 的）也算未完成——因为历史对话确实还没进记忆。已经扫过的，跑一次 `memory_onboarding({ action: 'done' })` 就摘掉。

## 已经有记忆了

不少人换过来的第一句话是「我 AGENTS.md 里写了一大堆」。不用重讲一遍：

说一句 **「导入我原来的记忆」**，插件会读工作区里的 `AGENTS.md` / `CLAUDE.md` / `.cursorrules` / `README.md` / `NOTES.md`，把内容摆给你看，然后按这个规矩分拣：

- 规矩和红线 → L1（**先给你看候选，等你点头才写**，因为它每轮都花钱）
- 具体事实（设备、地址、路径）→ L2
- 有理由的历史（为什么没选那个方案）→ L3
- 长原文 → L3_RAW

只读不改原件，导入完那些文件你留着删都行。

## 改坏了能修

L1 少一节，整套记忆就失能了（模型不知道该去查，或者不知道红线在哪）。所以：

- `memory_status` 检查骨架节在不在，缺了报红
- 缺骨架节时，`memory_dream_commit` **直接拒绝执行**
- 每次 L1 有改动，自动存一份 `applied/L1-<时间>-<哈希>.md`
- `memory_restore` 三档恢复：只补缺失的节 / 整份换回模板 / 从某个历史版本恢复

这三条是代码层的，改文本绕不过去。

## 命令行（不装插件也能用）

`memory/scripts/mem.mjs` 零依赖，只需要 node：

```bash
node memory/scripts/mem.mjs status  --root .
node memory/scripts/mem.mjs init    --root /path/to/workspace
node memory/scripts/mem.mjs append  --root . "记一条"
node memory/scripts/mem.mjs recall  --root . "NAS"
node memory/scripts/mem.mjs dream   --root .
node memory/scripts/mem.mjs commit  --root . --digest <dream 给的> --note "结论…"
```

这是退路。插件因为 DSH 版本变了装不上，或者你换了别的客户端，`memory/` 和 `mem.mjs` 都还在。

## 记忆页签

会话顶部多一个「记忆」页签：五层多大、L1 有没有超预算、缓冲攒了几条、多久没做梦。点小卡能看那层全文。只读——要改内容就说话。

## 它做不到的事

这段建议先看，再决定装不装。

- **不会自动记住。** 没有「悄悄记下一切」这回事。要么你说「记一条」，要么模型判断值得记。没有后台进程在偷听。
- **不是向量检索。** `memory_recall` 就是全文匹配，关键词对不上就搜不到。想更准，主题文件里多写几个别名。
- **提炼一定会丢细节。** 做梦是模型归纳，归纳就有损。所以原文永久保留，摘要对不上时能翻回去。
- **模型可以不听。** L1 里的规矩是提示词，不是代码门禁。碰上不听话的模型，它可能就是不查记忆直接编。插件能做的只有把规矩摆在那儿，以及在你改坏结构时报警。
- **只在 DSH 里自动注入。** 换了客户端，得你自己把 L1 贴进系统提示。

## 隐私

`memory/.gitignore` 写的是 `*`，整个 `memory/` 不进版本控制——里面会有你的主机名、IP、路径、口令位置。要备份用 rsync 之类，别用 Git。

## 许可

MIT
