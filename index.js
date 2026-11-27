/**
 * dsh-memory-layers — 分层记忆插件（外壳）
 *
 * 真正的逻辑全在 core/mem.mjs。这个文件只做三件事：
 *   1. 把会话工作区解析成 root
 *   2. 把 6 个工具注册到 ctx.tools
 *   3. 把 mem.mjs 的返回值转成模型能读的文本
 *
 * 故意不 import '@deepseek-ai/dsh-tools'：从工作区 symlink 进来的插件包
 * 解析不到 DSH 安装内部的 @deepseek-ai/* 依赖，而 ctx.tools.register()
 * 本身吃的是纯对象。
 */

import * as mem from './core/mem.mjs'
import * as archive from './core/archive.mjs'

const defineTool = (definition) => ({
  // DSH 要求每个工具声明 output：schema 是返回值的 JSON Schema，
  // render 把它转成给模型看的文本块。我们所有工具都返回一段文本，
  // 所以这里统一补，省得每个工具重复写。
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [
      { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
    ],
  },
  ...definition,
})

export const inject = ['tools', 'commands', 'agents']

export const name = 'memory-layers'

const NO_ROOT =
  '无法确定工作区：这个工具必须由会话调用，或显式传 root（绝对路径）。未写入任何文件。'

/**
 * root 解析顺序：
 *   1. 显式 args.root（给测试和非会话场景用）
 *   2. exec.agent.session.header.cwd（正常路径）
 * 取不到就抛错，绝不 fallback 到 process.cwd()——那会把用户的记忆写进 DSH 安装目录。
 */
function resolveRoot(args, exec) {
  if (typeof args?.root === 'string' && args.root.trim()) return args.root.trim()
  const cwd = exec?.agent?.session?.header?.cwd
  if (typeof cwd === 'string' && mem.isAbsolute(cwd)) return cwd
  return null
}

function fail(message) {
  return message
}

// ── 工具 ────────────────────────────────────────────────────────────

const statusTool = defineTool({
  name: 'memory_status',
  description:
    '看记忆系统状态：五层各多少字节、L1 是否超预算、缓冲攒了几条、上次整理是几天前、有哪些主题文件。不读正文。',
  parameters: {
    root: {
      type: 'string',
      description: '工作区绝对路径。会话里可省略，插件会自动取当前会话的工作区。',
    },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const s = mem.status({ root })
    // 顺手把 AGENTS.md 里的「该整理了」刷新一下：模型每轮读 AGENTS.md，
    // 不刷新的话它永远不知道日子过了。build 内容没变就不写盘。
    try {
      mem.build({ root })
    } catch {}
    const lines = [`记忆目录：${s.dir}`, '']
    for (const l of s.layers) {
      const flag = l.over ? '  ⚠ 超出预算' : ''
      const budget = l.budget ? `（预算 ${l.budget} B）` : ''
      lines.push(
        `${l.title.padEnd(10)} ${String(l.bytes).padStart(7)} B / ${String(l.lines).padStart(3)} 行${budget}${flag}`,
      )
    }
    lines.push('', `缓冲：${s.buffer.lines} 条（满 ${s.buffer.limit} 条该整理）`)
    lines.push(
      `上次整理：${s.dream.lastAt ?? '从未'}` +
        (s.dream.daysAgo !== null ? `（${s.dream.daysAgo} 天前）` : '') +
        (s.dream.due ? '  ⚠ 该整理了' : s.dream.hint ? '  💭 可以顺嘴问一句' : ''),
    )
    lines.push(`原文：${s.raw.count} 个文件，${s.raw.bytes} 字节`)
    if (s.global) {
      const g = s.global
      const state = g.present
        ? `${g.bytes} B` + (g.synced === true ? '，已同步进 AGENTS.md' : g.synced === false ? '，⚠ 跟 $DSH_HOME/AGENTS.md 不一致，跑 memory_admin（action: build） --scope global' : '')
        : '未建（说「建全局记忆」就跑 memory_admin（action: init） --scope global）'
      lines.push(`全局层：${state}`)
    }
    if (s.topics.length) lines.push(`主题：${s.topics.map((t) => t.title).join('、')}`)
    if (s.health && s.health.issues.length) {
      lines.push('', s.health.ok ? '结构提醒：' : '⚠ 结构有问题（整理会被拒绝，先修）：')
      for (const i of s.health.issues) {
        lines.push(`${i.level === 'error' ? '✗' : '·'} ${i.msg}`)
      }
    }
    if (s.l1Snapshot) lines.push('', `L1 有改动，已存一份历史版本：${s.l1Snapshot}`)
    return lines.join('\n')
  },
})

const initTool = defineTool({
  name: 'memory_init',
  description:
    '初始化记忆系统。scope=workspace（默认）：在工作区建 L0/L1/L2/L3 与 L3_RAW/ applied/ topics/ scripts/、缓冲、.gitignore、TOPICS.md，并把 L1 写进工作区的 AGENTS.md。scope=global：只在 $DSH_HOME/memory 建一份 L1（人设、语气、跨工作区红线）并写进 $DSH_HOME/AGENTS.md，换任何工作区都生效。scope=both：两边都建。幂等。',
  parameters: {
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
    scope: { type: 'string', description: 'workspace（默认）/ global / both' },
  },
  async execute(args, exec) {
    const scope = String(args && args.scope ? args.scope : 'workspace').toLowerCase()
    if (scope === 'global') {
      const g = mem.initGlobal({})
      return [
        `全局记忆已就绪：${g.dir}`,
        g.created.length ? `新建：${g.created.join('、')}` : '新建：无（已存在）',
        `${g.agents.action} → ${g.agents.file}`,
        '',
        '全局那份只管人设、语气、跨工作区红线；设备/IP/项目细节留在各工作区的 memory/。',
        '要改全局规矩：编辑它，再跑 memory_admin（action: build） --scope global。',
      ].join(String.fromCharCode(10))
    }
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const r = mem.init({ root })
    const onb = r.onboarding || {}
    if (r.mode === 'adopt') {
      const ex = r.existing || {}
      return [
        '这个工作区已经有记忆了，不初始化，只接管。',
        `接入：L1 ${ex.l1Bytes || 0} 字节、L2 ${ex.l2Facts || 0} 条事实、L3 ${ex.l3Sections || 0} 段历史、L3_RAW ${ex.rawFiles || 0} 篇原文。`,
        '一个文件都没动：没建模板、没往 AGENTS.md 写东西、没摆全量扫描提示。',
        '',
        '现在就能用：memory_recall 查、memory_append 记、memory_triage 整理。',
        '要把它接进 AGENTS.md（模型每轮都读到）：先问用户，同意后 memory_admin({action:"build", allowAppend: true})。',
        '想补快照 / 自检 / 定时脚本：memory_admin({action:"onboarding-status"}) 看缺什么，setup 一次做完（同样先问）。',
      ].join(String.fromCharCode(10))
    }
    const onbScanNeeded = !!onb.pending && !onb.scanDone
    if (scope === 'both') {
      try {
        mem.initGlobal({})
      } catch (e) {
        // 全局失败不影响工作区
      }
    }
    const out = [`已初始化：${r.dir}`, r.created.length ? `新建：${r.created.join('、')}` : '新建：无（都已存在）']
    if (r.skipped.length) out.push(`跳过：${r.skipped.join('、')}`)
    if (r.agents.action === 'created') {
      out.push(`AGENTS.md 已写入（${r.agents.file}），下个会话生效。`)
    } else if (r.agents.action === 'appended') {
      out.push('AGENTS.md 原来就有，已把记忆段追加到末尾（别的内容一个字没动，旧版备份在 memory/applied/）。')
    } else if (r.agents.action === 'needs-permission') {
      out.push('AGENTS.md 已经存在、里面没有记忆段。没往里写——那是改用户自己的文件，得先问过他。')
      out.push('他同意后：memory_admin({action:"build", allowAppend: true})。不同意就照常用，只是模型不会自动读到记忆入口（memory_recall 照样能用）。')
    } else if (r.agents.action === 'replaced') {
      out.push('AGENTS.md 里的记忆段已按 L1 重新生成，其余内容没动。')
    } else if (r.agents.action === 'unchanged') {
      out.push('AGENTS.md 里的记忆段跟 L1 一致，没动。')
    } else if (r.agents.action === 'stale') {      out.push('AGENTS.md 里的记忆段跟 L1 已经不一样了（有人手改过）。没动它——要同步就跑 memory_admin（action: build），要保留手改就继续手改。')
    } else if (r.agents.action === 'error') {
      out.push(`AGENTS.md 没写成：${r.agents.message}。手工把 memory/L1_CORE_MEMORY.md 贴进 AGENTS.md 也行。`)
    }
    if (r.next) out.push('', '---', r.next)
    out.push(
      '',
      '如果是用户第一次用（刚刚让建的），别直接就完事——接着问三个问题，一次问完：',
      '① 怎么称呼你；② 这台机器你主要拿来做什么；③ 有什么我必须守的规矩（比如别删数据、别花钱、别开公网）。',
      '拿到回答就分拣：规矩进 L1（改完记得提醒重跑 init 或手动镜像进 AGENTS.md）、具体事实进 L2、有理由的历史进 L3。',
      '',
      '问完再补一句：如果这个人以前用过别的 AI（有 AGENTS.md / CLAUDE.md / .cursorrules / NOTES.md），',
      '说一句「导入我原来的记忆」，就调 memory_admin（action: import） 读一遍，按同样的规则分拣进去，别让他重讲一遍。',
      '',
      ...(onbScanNeeded
        ? [
            '⛔ 还有一件必须做的事：首启一次装好。这台机器上有旧对话（' + (onb.oldSessions || '若干') + ' 个会话是 24 小时前的），',
            '把它们扫一遍，记忆才有东西可查；不扫的话 L2/L3 是空的。',
            '现在 AGENTS.md 顶上已经挂了一条强制提示，每轮都在，直到装完为止——用户先聊别的也别理它，先把这件事说出来。',
            '**别等用户下指令，也别指望他自己去配**：他是来用工具的，不是来装系统的。你先用一句话说清代价（大概 N 个会话、M 万字），然后直接开工；只有他明确说「先别扫 / 以后再说」才停手。',
            '按顺序做（中断了先调 memory_admin({action:"onboarding-status"}) 看还差哪步，别从头重来）：',
            '① memory_admin({action:"archive", all:true}) 反复调到「还没扫过」归零；',
            '② memory_triage → memory_triage_commit（sessions 填文件名，一批 8 篇），直到未提炼归零；',
            '③ 扫完别另外点安装：memory_triage_commit 收尾时会自己补做快照、自检、定时脚本（也可以 memory_admin({action:"onboarding-setup"}) 手动来一遍）；',
            '④ 四项全绿时 commit 自己调 done 摘掉提示；想手动收尾就 memory_admin({action:"onboarding-done"})，它也会先补做完安装再收尾。',
            '能一口气做完就别拆成几轮。用户中途打断，回来第一句先 status 再接着做；也可以指他去面板「记忆 → 手册 → 第一次用」看流程。',
          ]
        : [
            '这个工作区是新开的，没有旧对话要扫——全量扫描对它没意义，别去扫。',
            '快照、自检、定时脚本 init 已经顺手装好了（memory_backups/、memory/scripts/tick.*），首启就算完成。',
            '之后正常用：每 7 天、或缓冲满 20 条，整理记忆（memory_triage → memory_triage_commit）就够了。',
            '只有一种情况要回头扫：用户以前在别的机器/别的工具里攒了记录，或者他明确说「把我以前的对话全导一遍」。',
          ]),
      '',
      '这三件都在本地做，不联网。有两处要人点头才动：定时脚本只生成 tick.cmd/tick.sh，不自动注册计划任务；memory_admin（action: archive） 默认扫 $DSH_HOME/sessions 下所有工作区，会把别的项目的对话也导进来——用户只要本工作区就说一声。',
      '',
      '---',
      '',
      '除此之外的可选自动化默认一律不装，只摆出来让他挑：',
      '① 定时导出的周期（脚本默认每 4 小时，挂不挂、多久一次他定）；',
      '② 主题分档：把长内容按主题拆进 memory/topics/。',
      '问法：「这两样要不要？不要就当没有，需要时随时说。」',
    )
    return out.join('\n')
  },
})

const buildTool = defineTool({
  name: 'memory_build',
  description:
    '把 memory/L1_CORE_MEMORY.md 同步进工作区根的 AGENTS.md。模型每轮读的是 AGENTS.md，L1 只是给人看的源文本——改了 L1 或 status 报 AGENTS_STALE 就要跑这个。会先把旧 AGENTS.md 备份到 memory/applied/。',
  parameters: {
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
    scope: { type: 'string', description: 'workspace（默认）/ global' },
    allowAppend: {
      type: 'boolean',
      description:
        'AGENTS.md 已存在但没有记忆段时，是否允许在末尾追加。默认 false——那等于改用户自己的文件，要先问过他。',
      output: false,
    },
    repair: {
      type: 'boolean',
      description:
        'AGENTS.md 里有个只有开头没有结尾的记忆段标记时，是否把它整段重建。默认 false——先让用户看一眼那段内容再决定，因为那可能是他自己写的。',
      output: false,
    },
  },
  async execute(args, exec) {
    const scope = String(args && args.scope ? args.scope : 'workspace').toLowerCase()
    const allowAppend = args && args.allowAppend === true
    if (scope === 'global') {
      const g = mem.build({ scope: 'global', allowAppend: true })
      return `全局 AGENTS.md 已同步（${g.file}），记忆段 ${g.bytes} 字节。`
    }
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const repair = args && args.repair === true
    const r = mem.build({ root, allowAppend, repair })
    if (r.action === 'stray-marker') {
      return [
        '没写。AGENTS.md 里有一个只有开头、没有结尾的记忆段标记。',
        '两种可能：上次写到一半断了，或者这段标记本来就是用户自己写的。',
        '先看一遍那段的内容；确认是插件写的、要重建，再 memory_admin({action:"build", repair: true})。',
      ].join(String.fromCharCode(10))
    }
    if (r.action === 'needs-permission') {
      return [
        '没写。这个工作区的 AGENTS.md 已经有内容，而且里面没有记忆段。',
        '往里追加等于改动用户自己的文件，得先问过他。',
        '他同意之后，跑 memory_admin({action:"build", allowAppend: true})；或者让他自己把那一段复制进去。',
        `记忆段正文 ${r.bytes} 字节，在 memory/L1_CORE_MEMORY.md。`,
      ].join(String.fromCharCode(10))
    }
    const map = {
      created: 'AGENTS.md 新建了',
      appended: '已追加到 AGENTS.md 末尾（原文没动）',
      replaced: '已替换 AGENTS.md 里的记忆段',
      unchanged: '已经一致，没动',
    }
    return `${map[r.action] || r.action}
${r.file}
记忆段 ${r.bytes} 字节。`
  },
})

const appendTool = defineTool({
  name: 'memory_append',
  description:
    '记一条到记忆。默认进缓冲（temp_new_memory.log），等整理时再整理进 L2/L3。也可直接指定 layer：l0（当天便利贴）、l2（热知识）、l3（归档）。l1 会被拒绝——那层每轮都进上下文，必须人确认。',
  parameters: {
    text: { type: 'string', required: true, description: '要记的内容，一句话讲清事实。' },
    layer: {
      type: 'string',
      description: 'buffer（默认）| l0 | l2 | l3。写 l1 会被拒绝。',
    },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const r = mem.append({ root, text: args.text, layer: args.layer || 'buffer' })
    const where = r.layer === 'buffer' ? `缓冲（现 ${r.lines} 条）` : r.target
    const long = String(args.text || '').length > 4000
      ? '\n⚠ 这条 ' + String(args.text).length + ' 字，比一般的记忆条目长得多。缓冲里的每一条都会进整理时的上下文，太长会挤掉别的条目——建议拆成几条，或只留结论。'
      : ''
    // 缓冲一变，AGENTS.md 里的「该整理了」可能刚从无到有；写进去，下一轮模型就看见了。
    try {
      mem.build({ root })
    } catch {}
    const d = mem.dreamStatus({ root })
    const hint = d.due
      ? '\n⏰ ' + d.reasons.join('；') + ' —— 回完这句问一句「要不要整理进记忆」，他同意再做 memory_triage → memory_triage_commit。'
      : d.hint
        ? '\n💭 ' + d.hintReasons.join('；') + ' —— 顺嘴问一句要不要整理，只问一次。'
        : ''
    return `已记入 ${where}。${long}${hint}`
  },
})

const recallTool = defineTool({
  name: 'memory_recall',
  description:
    '在记忆里搜关键词，返回「文件:行号 内容」。默认搜 L2 知识、L3 归档和 topics/ 主题正文，不碰 L3_RAW 原文（量大、少用）。没命中时会列出可查的主题清单。',
  parameters: {
    query: { type: 'string', required: true, description: '关键词，支持中文。' },
    includeRaw: { type: 'boolean', description: '是否连 L3_RAW 原文一起搜，默认 false。' },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const r = mem.recall({ root, query: args.query, includeRaw: !!args.includeRaw })
    if (!r.hits.length) {
      const tail = r.topics.length
        ? `\n可查的主题：${r.topics.map((t) => `${t.title}（${t.file}）`).join('、')}`
        : '\n（也没有主题文件）'
      return `没命中「${r.query}」。${tail}`
    }
    const body = r.hits.map((h) => `${h.file}:${h.line}  ${h.text}`).join('\n')
    return `${r.hits.length} 条命中：\n\n${body}${r.truncated ? '\n\n（已截断，缩小关键词再试）' : ''}`
  },
})

const triageTool = defineTool({
  name: 'memory_triage',
  description:
    '整理第一步：备料。返回上次整理时间、缓冲条目、L0 便利贴、手机随手记、以及「已归档但还没提炼过」的原文清单（这才是整理的主要原料），外加一个 digest。归纳完调 memory_triage_commit 提交，digest 原样带回。用户说「整理记忆」「整理一下记忆」时就是调这个。',
  parameters: {
    maxPending: { type: 'number', description: '一次列多少篇未提炼原文，默认 8，全量扫描时可以给 50。' },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const maxPending = Number(args.maxPending) > 0 ? Math.floor(Number(args.maxPending)) : 8
    const r = mem.triage({ root, maxPending })
    const out = [
      `上次整理：${r.lastAt ?? '从未'}` + (r.daysAgo !== null ? `（${r.daysAgo} 天前）` : ''),
      `缓冲 digest：${r.buffer.digest}`,
      '',
      `缓冲里的条目（${r.buffer.lines.length} 条）：`,
      r.buffer.lines.length ? r.buffer.lines.map((l) => `  ${l}`).join('\n') : '  （空）',
      '',
      `L0 便利贴（${r.l0.lines.length} 条真事；文件共 ${r.l0.fileLines} 行 / ${r.l0.bytes} 字节，说明行不算条目）：`,
      r.l0.lines.length ? r.l0.lines.map((l) => `  ${l}`).join('\n') : '  （没有条目，只有模板说明）',
      '',
      `原文：共 ${r.raw.total} 个，其中 ${r.raw.pendingTotal} 个还没提炼过（下面只列最新 ${r.raw.pending.length} 篇，一次挑 3-8 篇就够，剩下的下次）`,
      '',
      r.raw.pending.length
        ? '未提炼原文（整理的主要原料）：\n' +
          r.raw.pending.map((x) => `  ${x.file}  ${x.lines} 行 / ${x.bytes} 字节`).join('\n')
        : '未提炼原文：（没有，全提炼过了）',
      '',
      `手机随手记 memo：${r.memo.lines.length} 条`,
      r.memo.lines.length ? r.memo.lines.map((l) => `  ${l}`).join('\n') : '  （空）',
      '',
      `台账：已提炼 ${r.ledger.done} 个会话` + (r.ledger.lastTriage ? `，上次 ${String(r.ledger.lastTriage).slice(0, 10)}` : ''),
      '',
      r.onboarding && r.onboarding.pending
        ? `⛔ 首启未完成：历史对话还没全量扫过（${r.onboarding.remaining != null ? `还剩 ${r.onboarding.remaining} 个会话没扫` : '先跑 memory_admin（action: archive）'}）。扫完再调 memory_admin({action:"onboarding-done"})。`
        : '首启扫描：已完成。',
      '',
      '接下来：',
      ...r.next.map((n) => `- ${n}`),
    ]
    return out.join('\n')
  },
})

const triageCommitTool = defineTool({
  name: 'memory_triage_commit',
  description:
    '整理第二步：落盘并清场。把 l3Summary 写成 L3 的「整理」一节，把 l2Append 的行追加到 L2 指定节（只能追加到已存在的 ## 节），归档缓冲和 L0 到 applied/，写上次整理日期，并把 sessions 里的原文标记为「已提炼」。必须带 memory_triage 返回的 digest，缓冲变过就拒绝。',
  parameters: {
    digest: { type: 'string', required: true, description: 'memory_triage 返回的 digest，原样带回。' },
    l3Summary: {
      type: 'string',
      required: true,
      description: '这一轮整理出的 L3 内容，用「结论/理由/后果」的格式写。',
    },
    l2Append: {
      type: 'string',
      description:
        '要追加进 L2 的行，JSON 数组字符串，形如 [{"section":"## 二、设备与环境","lines":["- 新增一条"]}]。只追加到已存在的节。',
    },
    keepL0: { type: 'boolean', description: 'true 则保留 L0 不清空，默认 false。' },
    sessions: {
      type: 'string',
      description:
        '这轮提炼过的原文文件名，JSON 数组或逗号分隔，如 ["2026-10-29-eb6abf73.md"]。传了就打台账，下次不再翻出来。',
    },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)

    let l2Append = []
    if (args.l2Append) {
      try {
        l2Append = typeof args.l2Append === 'string' ? JSON.parse(args.l2Append) : args.l2Append
      } catch {
        return 'l2Append 不是合法 JSON。要么不传，要么传 [{"section":"## 二、设备与环境","lines":["- ..."]}] 这样的数组。'
      }
      if (!Array.isArray(l2Append)) return 'l2Append 必须是数组。'
    }

    let sessions = []
    if (args.sessions) {
      const raw = String(args.sessions).trim()
      try {
        sessions = raw.startsWith('[') ? JSON.parse(raw) : raw.split(',').map((x) => x.trim())
      } catch {
        return 'sessions 解析失败。要么不传，要么传 ["2026-10-29-eb6abf73.md"] 这样的数组。'
      }
      if (!Array.isArray(sessions)) sessions = []
      sessions = sessions.filter(Boolean).map(String)
    }

    const r = mem.triageCommit({
      root,
      digest: args.digest,
      l3Summary: args.l3Summary,
      l2Append,
      keepL0: !!args.keepL0,
      sessions,
    })

    const out = [`已清场（${r.date}）`, `L3：${r.l3Section}`]
    if (r.l2.length) {
      out.push(
        'L2：' +
          r.l2.map((x) => (x.error ? `${x.section} 跳过（${x.error}）` : `${x.section} +${x.added} 行`)).join('；'),
      )
    }
    out.push(`归档：${r.archived.length ? r.archived.map((a) => a.split(/[\\/]/).slice(-2).join('/')).join('、') : '无（缓冲本来就空）'}`)
    if (r.triaged) out.push(`台账：${r.triaged} 个原文标记为已提炼`)
    out.push(`下次整理：${r.nextDream} 之后，或缓冲满 20 条时`)
    const donePending = mem.triageState({ root, maxPending: 1 }).pendingTotal
    const sd = dshSessionsDir()
    const doneRemain = sd ? archive.scanState({ root, sessionsDir: sd }).remaining : null
    const onb = mem.onboardingState({ root })
    if (onb.pending) mem.build({ root, live: { scanRemaining: doneRemain } })
    if (donePending === 0 && (doneRemain === null || doneRemain === 0)) {
      if (onb.pending) {
        // 保姆式收尾：扫完就顺手把剩下的安装做掉，不再要求用户/模型另外点一次 setup。
        const left = autoSetup(root)
        mem.completeOnboarding({ root })
        out.push('', `✅ 首启做完了：扫描清空，安装补齐（${left.join('、') || '无需补装'}），AGENTS.md 顶上的强制提示已摘掉。`)
      }
    } else {
      out.push(
        '',
        `首启进度：还有 ${donePending} 篇原文没提炼${doneRemain != null ? `，${doneRemain} 个会话还没扫` : ''}。扫完了再调 memory_admin({action:"onboarding-done"})。`,
      )
    }
    return out.join('\n')
  },
})

// 保姆式安装：快照 / 自检 / 定时脚本一次做完，并把结果记进首启状态。
// 扫描结束或用户说「收尾」时自动跑，不让任何人再单独点一次 setup。
function autoSetup(root) {
  const done = []
  const step = (key, label, fn) => {
    try {
      fn()
      mem.markOnboarding({ root, patch: { steps: { [key]: 'done' } } })
      done.push(label)
    } catch (e) {
      mem.markOnboarding({ root, patch: { steps: { [key]: 'failed' } } })
    }
  }
  step('backup', '快照', () => mem.backup({ root }))
  step('doctor', '自检', () => mem.doctor({ root }))
  step('tick', '定时脚本', () => mem.writeTickScript({ root }))
  return done
}

const onboardingTool = defineTool({
  name: 'memory_onboarding',
  description:
    '首启引导：状态、一次性安装、断点补漏。全量扫描没做完时 AGENTS.md 顶上挂着强制提示，每轮都在，优先级高于用户当下让你做的事。status 看还差哪步；setup 一次做完快照/自检/定时脚本；done 在全部做完后摘掉提示；reset 重开；skip 跳过某一项。',
  parameters: {
    action: {
      type: 'string',
      description: 'status（默认）| setup（一次装好快照+自检+定时脚本）| tick（只生成定时脚本）| skip | done | reset',
    },
    step: { type: 'string', description: 'skip 用：要跳过的步骤，backup | doctor | tick' },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const action = String((args && args.action) || 'status').trim().toLowerCase()
    const N = String.fromCharCode(10)
    const icon = (s) => (s === 'done' ? '✅' : s === 'skipped' ? '⏭' : '⏳')

    const scanNow = () => {
      const sd = dshSessionsDir()
      const sc = sd ? archive.scanState({ root, sessionsDir: sd }) : { total: 0, remaining: 0, ledger: 0 }
      return sc
    }
    const stepLines = (st) =>
      mem.ONBOARD_STEPS.filter((s) => s.key !== 'scan').map((s) => `  ${icon(st.steps[s.key])} ${s.label}`)

    if (action === 'reset') {
      mem.markOnboarding({ root, patch: { fullScan: 'pending', scanNeeded: true, doneAt: null, remaining: null, steps: mem.defaultSteps() } })
      mem.build({ root, live: { scanRemaining: scanNow().remaining } })
      return '已重新打开首启引导：AGENTS.md 顶上又有强制提示了。做完再调 memory_admin({action:"onboarding-done"})。'
    }

    if (action === 'tick') {
      const t = mem.writeTickScript({ root })
      mem.markOnboarding({ root, patch: { steps: { tick: 'done' } } })
      mem.build({ root, live: { scanRemaining: scanNow().remaining } })
      return ['✅ 定时脚本已生成（没有自动注册计划任务，挂不挂由用户定）：', `  Windows：${t.cmd}`, `  macOS/Linux：${t.sh}`, '', '挂法：Windows 任务计划程序里建每 4 小时一次的「启动程序」指向 tick.cmd；Linux 用 crontab -e 加一行 0 */4 * * * sh ' + t.sh + '。'].join(N)
    }

    if (action === 'skip') {
      const step = String((args && args.step) || '').trim().toLowerCase()
      const known = mem.ONBOARD_STEPS.map((s) => s.key)
      if (!known.includes(step) || step === 'scan') return `skip 要指定步骤：${known.filter((k) => k !== 'scan').join(' | ')}`
      mem.markOnboarding({ root, patch: { steps: { [step]: 'skipped' } } })
      mem.build({ root, live: { scanRemaining: scanNow().remaining } })
      const st = mem.onboardingState({ root })
      return `已跳过「${step}」。还差 ${st.pendingSteps.length} 步才能收尾。`
    }

    if (action === 'setup') {
      const out = ['一次性安装，三步一起做：']
      try {
        const b = mem.backup({ root })
        mem.markOnboarding({ root, patch: { steps: { backup: 'done' } } })
        out.push(`✅ 快照：${b.dir}（${b.files} 个文件，${b.bytes} 字节）`)
      } catch (e) {
        mem.markOnboarding({ root, patch: { steps: { backup: 'failed' } } })
        out.push(`❌ 快照失败：${e.message}`)
      }
      try {
        const d = mem.doctor({ root })
        mem.markOnboarding({ root, patch: { steps: { doctor: 'done' } } })
        const bad = d.checks.filter((c) => !c.ok)
        out.push(d.ok ? `✅ 自检：${d.checks.length} 项全过` : `⚠️ 自检过了 ${d.checks.length - bad.length}/${d.checks.length} 项，这几项要修：`)
        for (const c of bad) out.push(`    · ${c.name}${c.detail ? ' —— ' + c.detail : ''}`)
      } catch (e) {
        mem.markOnboarding({ root, patch: { steps: { doctor: 'failed' } } })
        out.push(`❌ 自检失败：${e.message}`)
      }
      try {
        const t = mem.writeTickScript({ root })
        mem.markOnboarding({ root, patch: { steps: { tick: 'done' } } })
        out.push(`✅ 定时脚本：${t.cmd}`)
      } catch (e) {
        mem.markOnboarding({ root, patch: { steps: { tick: 'failed' } } })
        out.push(`❌ 定时脚本失败：${e.message}`)
      }
      const sc = scanNow()
      mem.build({ root, live: { scanRemaining: sc.remaining } })
      const st = mem.onboardingState({ root })
      const pendingTotal = mem.triageState({ root, maxPending: 1 }).pendingTotal
      out.push('')
      if (sc.remaining > 0 || pendingTotal > 0) {
        out.push(`档案还在扫：未扫描会话 ${sc.remaining} 个、未提炼原文 ${pendingTotal} 篇。扫完再 memory_admin({action:"onboarding-done"})。`)
      } else if (st.pendingSteps.length > 0) {
        out.push(`安装还差 ${st.pendingSteps.length} 步：${st.pendingSteps.join('、')}。`)
      } else {
        out.push('安装部分齐了，可以 memory_admin({action:"onboarding-done"}) 收尾。')
      }
      return out.join(N)
    }

    const st = mem.onboardingState({ root })
    const pendingTotal = mem.triageState({ root, maxPending: 1 }).pendingTotal
    const sc = scanNow()

    if (action === 'done') {
      if (!st.pending) return '首启引导已经关掉了，不用再关一次。'
      const missing = []
      if (sc.remaining > 0) missing.push(`未扫描会话：${sc.remaining} 个（memory_admin（action: archive） 带 all:true 继续扫）`)
      if (pendingTotal > 0) missing.push(`未提炼原文：${pendingTotal} 篇（memory_triage → memory_triage_commit，一批 8 篇）`)
      if (missing.length) {
        return ['还不能收尾，先把这些做完：', ...missing.map((m) => '  · ' + m), '', '做完再来 memory_admin({action:"onboarding-done"})。'].join(N)
      }
      // 扫描都完了就顺手把安装做完再收尾，不要求模型/用户另外点一次 setup。
      const auto = st.pendingSteps.length > 0 ? autoSetup(root) : []
      mem.completeOnboarding({ root })
      return (
        '✅ 首启引导完成，AGENTS.md 顶上的强制提示已经摘掉。' +
        (auto.length ? `（顺手补做：${auto.join('、')}）` : '') +
        '之后按正常作息整理就行。'
      )
    }

    const out = [
      st.pending ? '首启引导：未完成，AGENTS.md 顶上正挂着强制提示。' : '首启引导：已完成（提示已摘掉）。',
      st.scanNeeded === false && st.scanDone
        ? '  ⏭ 全量扫描：不需要（这个工作区是新的，没有旧对话）'
        : st.scanDone || (sc.remaining === 0 && pendingTotal === 0)
        ? '  ✅ 全量扫描历史对话（扫完，提炼完）'
        : sc.remaining > 0
          ? `  ⏳ 全量扫描历史对话（还剩 ${sc.remaining} 个会话没导出）`
          : `  ⏳ 提炼历史原文（已全部导出，还剩 ${pendingTotal} 篇没归纳）`,
      ...stepLines(st),
    ]
    if (st.pending) {
      out.push(
        '',
        '顺序：先扫完（memory_admin（action: archive）{all:true} → memory_triage → memory_triage_commit）→ memory_admin({action:"onboarding-setup"}) 一次装好 → memory_admin({action:"onboarding-done"})。',
        '中断过就再调一次 status：已经 archive 过的会话不会再解一遍，只补没做的。',
      )
      if (sc.total > 0) out.push(`量级参考：${sc.total} 个会话解成原文约 ${Math.round(sc.total * 67)} KB，模型读一遍是几十万 token 级，先跟用户说清楚再开工。`)
    }
    return out.join(N)
  },
})


// ── 打包带走 ────────────────────────────────────────────────────────

const exportTool = defineTool({
  name: 'memory_export',
  description:
    '把整套记忆打包成**一个** Markdown 文件（memory_backups/memora-pack-<时间>.md），里面按 `<!-- file: 路径 -->` 分段，开头附恢复说明书。用途：换机器、备份、分享。目录被搬走、插件按路径找不到 memory/ 时，把这个包丢给任何 AI，它照着说明书就能把文件放回去。默认不带 L3_RAW 原文（太大），要带就 withRaw:true。',
  parameters: {
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
    withRaw: {
      type: 'boolean',
      description: '把 L3_RAW/ 里的对话原文也塞进包里。文件会大很多（几百 MB 级别也可能），默认 false。',
    },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    const r = mem.exportPack({ root, withRaw: args && args.withRaw === true })
    return [
      '打好包了：' + r.file,
      r.files + ' 个文件，' + Math.round(r.bytes / 1024) + ' KB' + (r.withRaw ? '（含 L3_RAW 原文）' : '（不含 L3_RAW 原文）'),
      '',
      '这个文件自带走说明：换机器时把它丢给 AI，说「按包里的说明书恢复」就能放回去，不依赖插件在不在。',
      r.withRaw ? '' : '要连对话原文一起带走：memory_admin({action:"export", withRaw: true})——会大很多，先看用户要不要。',
    ].join(String.fromCharCode(10))
  },
})

// ── 导入 ────────────────────────────────────────────────────────────

const importTool = defineTool({
  name: 'memory_import',
  description:
    '给已经有一堆旧记忆的用户用：扫工作区里可能存着记忆的文件（AGENTS.md、CLAUDE.md、.cursorrules、README、docs/*.md、notes/*.md 等），只读回预览，不写任何东西。拿到预览后由你自己判断每条该进哪一层，再用 memory_append 逐条写入。先跑这个，别猜用户有什么记忆。',
  parameters: {
    paths: {
      type: 'string',
      description: '想额外指定要读的文件，逗号分隔（相对工作区或绝对路径）。一般不用传，会自动扫常见位置。',
    },
    from: {
      type: 'string',
      description: '直接导入一个记忆包（memory_admin（action: export） 生成的 .md）。给了它就按包里的文件原样写回 memory/，不再扫工作区。',
    },
    maxFiles: { type: 'number', description: '最多读几个文件，默认 20。' },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)

    if (args.from) {
      const r = mem.importPack({ root, from: String(args.from) })
      return [
        `已从记忆包导入 ${r.imported} 个文件：`,
        ...r.files.map((f) => '  ' + f),
        r.backup ? `导入前的记忆已快照：${r.backup}` : '',
        '',
        '接下来跑一次 memory_admin（action: build），把 L1 同步进 AGENTS.md。',
      ].filter(Boolean).join(String.fromCharCode(10))
    }

    const extraPaths = String(args.paths || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    const r = mem.scanImport({
      root,
      extraPaths,
      maxFiles: Number(args.maxFiles) > 0 ? Number(args.maxFiles) : 20,
    })

    if (!r.count) {
      return [
        '没在工作区里找到像样的旧记忆文件。',
        '可以这样：让主人直接把旧记忆贴进来，或者把文件放到工作区根目录再跑一次。',
        '如果主人是从零开始，跳过导入直接聊天记录即可。',
      ].join('\n')
    }

    const out = [`找到 ${r.count} 个可能装着旧记忆的文件（只读，没动任何东西）：`, '']
    for (const f of r.files) {
      out.push(`### ${f.path}  ·  ${f.bytes} 字节 / ${f.lines} 行${f.truncated ? `（只显示前 30 行）` : ''}`)
      out.push(f.preview)
      out.push('')
    }
    out.push('---')
    out.push('下一步（按这个顺序做，别一次性把全文塞进 L2）：')
    out.push('1. 逐条判断：**不遵守会出事故的规矩** → 进 L1（但 L1 工具拒写，要先把候选列给主人点头，再由主人手改 `memory/L1_CORE_MEMORY.md`）。')
    out.push('2. **具体事实**（型号、IP、路径、偏好、约定）→ `memory_append` 写 `l2`，一条一行。')
    out.push('3. **有理由的历史细节**（为什么这么定、踩过什么坑）→ `memory_append` 写 `l3`。')
    out.push('4. **原始长文**（懒得提炼的旧文档）→ 让主人决定是否拷进 `memory/L3_RAW/`。')
    out.push('5. 归纳完告诉主人：进了几条 L2、几条 L3、L1 候选项有哪些。')
    return out.join('\n')
  },
})

const restoreTool = defineTool({
  name: 'memory_restore',
  description:
    '把被改乱的 L1 修回来。mode=repair（默认）只把缺失的骨架节从模板补回，你写的正文不动；mode=reset 整份换回出厂模板；from 指定 applied/ 里某个历史版本整份恢复。每次恢复前都会先把当前内容存一份。',
  parameters: {
    mode: {
      type: 'string',
      description: 'repair（默认，只补缺失的骨架节）| reset（整份换回模板）',
    },
    from: {
      type: 'string',
      description: '要恢复的历史版本，如 applied/L1-2026-11-27-1547-d00f51446a3d.md。给了它就忽略 mode。',
    },
    snapshot: {
      type: 'string',
      description: '整份快照的目录名或绝对路径，如 2026-11-27T12-00-00-000Z。给了它就把 L0/L1/L2/L3、脚本等全部恢复回来（恢复前会再存一份）。',
    },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)
    if (args.snapshot) {
      const r = mem.restoreSnapshot({ root, from: String(args.snapshot) })
      return [
        `已从快照恢复 ${r.restored} 个文件：`,
        ...r.files.map((f) => '  ' + f),
        r.backup ? `恢复前的状态已快照：${r.backup}` : '',
        '',
        '接下来跑一次 memory_admin（action: build），让 AGENTS.md 跟 L1 对齐。',
      ].filter(Boolean).join(String.fromCharCode(10))
    }
    const r = mem.restore({
      root,
      mode: args.mode === 'reset' ? 'reset' : 'repair',
      from: args.from || '',
    })
    const out = []
    if (r.mode === 'from') {
      out.push(`已从历史版本恢复：${r.from}（${r.bytes} 字节）`)
    } else if (r.mode === 'reset') {
      out.push(`已整份恢复成出厂模板（${r.bytes} 字节）。你原来写的正文没了。`)
    } else if (r.added.length) {
      out.push(`补回了缺失的节：${r.added.join('、')}（现在 ${r.bytes} 字节）`)
    } else {
      out.push(r.note || '骨架节都在，没动。')
    }
    if (r.backup) out.push(`恢复前的版本已存：${r.backup}`)
    return out.join('\n')
  },
})

// ── 斜杠命令 ────────────────────────────────────────────────────────

// /dream 是「一键整理」的可行形态：命令走官方通道（ctx.commands），
// 处理器能直接拿到 agent，用 followup 排一轮真正的工作。
// 为什么不放页面按钮：客户端没有写通道，第三方注册不了 Remote，
// 页面说的话进不来；而命令是 host 自己受理的。
const DREAM_PROMPT = [
  "整理记忆：把会话原文、缓冲和便利贴整理进 L2/L3。",
  "",
  "步骤：",
  "1. 先调 memory_admin（action: archive），把没归档过的会话导成 memory/L3_RAW/ 原文；",
  "2. 再调 memory_triage 拿缓冲条目、待提炼原文清单和 digest；",
  "3. 逐条判断：具体事实进 L2（一条一行，讲清是什么+在哪+何时有效）；有理由的历史进 L3（结论/理由/后果）；没复用价值的直接丢；",
  "4. 调 memory_triage_commit，带上刚才的 digest 落盘清场；",
  "5. 简短告诉主人：这轮进了几条 L2、几条 L3、丢了什么、下次什么时候再做。",
].join('\n')

const dreamCommand = {
  name: 'dream',
  description: '整理记忆缓冲：归纳进 L2/L3，归档清场',
  input: { hint: '[可选补充要求]' },
  async handler({ agent, rawInput }) {
    const extra = String(rawInput || '').trim()
    const text = extra ? `${DREAM_PROMPT}\n\n主人补充：${extra}` : DREAM_PROMPT
    try {
      await agent.followup({
        content: [{ type: 'text', text }],
        source: { kind: 'memory-plugin' },
      })
      return { kind: 'success', text: '开始整理记忆缓冲…' }
    } catch (e) {
      return { kind: 'error', text: '没能开始：' + ((e && e.message) || e) }
    }
  },
}

// ── 归档 ────────────────────────────────────────────────────────────

const archiveTool = defineTool({
  name: 'memory_archive',
  description:
    '把会话日志导成 memory/L3_RAW/ 里的原文（每会话一个 .md）。这是「自动记住」的来源：不导成文件，谈过的就只剩模型脑子里的印象，换个对话就没了。增量做，导过的不会重复导。默认只扫当前工作区；all:true 才扫这台机器上所有工作区（那会把别的项目的对话也导进来，先问用户）。',
  parameters: {
    sessionsDir: {
      type: 'string',
      description: 'DSH 会话目录。一般不用传，自动用 $DSH_HOME/sessions 或 ~/.dsh/sessions。',
    },
    all: {
      type: 'boolean',
      description:
        '跨工作区扫描：true 才扫这台机器上所有工作区的会话（默认只扫当前工作区）。会读到别的项目的对话，先跟用户说清范围再开。',
    },
    maxSessions: {
      type: 'number',
      description: '这轮最多处理多少个会话，默认 200，上限 2000。',
    },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
  },
  async execute(args, exec) {
    const root = resolveRoot(args, exec)
    if (!root) return fail(NO_ROOT)

    let sessionsDir = String(args.sessionsDir || '').trim()
    if (!sessionsDir) {
      const dshHome = String(process.env.DSH_HOME || '').trim()
      const base = dshHome || ((process.env.USERPROFILE || process.env.HOME || '') + '/.dsh')
      if (!base) return fail('拿不到 DSH 目录，请显式传 sessionsDir。')
      sessionsDir = base.replace(/[\/]+$/, '') + '/sessions'
    }

    const cap = Math.min(2000, Math.max(1, Number(args.maxSessions) > 0 ? Math.floor(Number(args.maxSessions)) : 200))
    const r = archive.archiveSessions({ root, sessionsDir, maxSessions: cap, all: args.all === true })
    // 首启期间：把最新剩余数写回 AGENTS.md 顶上的提示，模型每轮看到的数字才是活的
    if (mem.onboardingState({ root }).pending) mem.build({ root, live: { scanRemaining: r.remaining } })
    const rawDir = [root.replace(/[\/]+$/, ''), 'memory', 'L3_RAW'].join(String.fromCharCode(47))
    const scopeLine = r.found === false
      ? '这个工作区在会话目录里还没有记录（也可能位置不同），什么都没扫。要跨工作区扫：memory_admin({action:"archive", all:true})。'
      : `范围：${r.scope === 'all' ? '本机所有工作区' : '只当前工作区'}`
    const out = [
      scopeLine,
      `扫描 ${r.total} 个会话文件，这轮处理 ${r.files.length + r.skipped} 个，新归档 ${r.files.length} 个。`,
      `还没扫过的会话：${r.remaining} 个${r.remaining > 0 ? '（继续调 memory_admin（action: archive） 把剩下的扫完）' : '（全部扫完）'}`,
      `原文目录：${rawDir}`,
      `台账里共 ${r.ledger} 个会话。`,
    ]
    if (r.files.length) {
      out.push('', '这轮新导出的：')
      for (const c of r.files.slice(0, 12)) out.push(`  ${c.file}  ${c.blocks} 块`)
      if (r.files.length > 12) out.push(`  …还有 ${r.files.length - 12} 个`)
    }
    if (r.remaining > 0) {
      out.push('', '下一步：再调一次同样的调用把剩下的扫完；扫完再 memory_triage 备料。')
    } else {
      out.push('', '历史对话全扫完了。下一步：memory_triage 把原文和缓冲备成一桌 → memory_triage_commit → memory_admin({action:"onboarding-setup"}) 装快照/自检/定时脚本。')
    }
    return out.join('\n')
  },
})

// ── 管理动作总入口 ──────────────────────────────────────────────────
//
// 低频操作收进一个工具：12 份 schema 每轮约 2.2–2.7K token，
// 而 L1 才 1800 字节。收成 6 个工具后每轮省 1.2–1.5K token。
// 高频的 status / recall / append / triage / triage_commit 仍然单列。

const adminTool = defineTool({
  name: 'memory_admin',
  description: [
    '记忆系统的低频管理动作，全在这一个入口。先看 action（括号是典型触发场景）：',
    '- init：第一次装，或工作区里已经有别人的记忆要接管（「初始化记忆」）。',
    '- build：L1 改完同步进 AGENTS.md，或 status 报 AGENTS_STALE（「把 L1 修回来」）。',
    '- archive：把会话日志导成原文；首启全量扫描或想让今天的对话进 L3_RAW（「扫一下历史对话」）。默认只扫当前工作区，all:true 才跨工作区。',
    '- export：把整套记忆打包成一个能带走的 Markdown（「打包带走」「换机器」）。',
    '- import：读工作区里的旧记忆做预览，或从一个记忆包写回（「用别人的记忆」）。',
    '- restore：改坏了修回来，支持 repair（只补骨架）/ reset（回出厂）/ 指定快照（「记忆被改坏了」）。',
    '- onboarding-status：首启装到哪了、还差哪几步（「记忆装到哪了」）。',
    '- onboarding-setup：一次装好快照 + 自检 + 定时脚本（「把它装好」）。',
    '- onboarding-tick：只生成定时导出脚本。onboarding-skip：跳过某项（配 step）。',
    '- onboarding-done：全部做完后收尾、摘掉 AGENTS.md 顶上的提示。onboarding-reset：重开。',
    '拿不准就先调 memory_status；日常读写不用这个工具。',
  ].join(String.fromCharCode(10)),
  parameters: {
    action: {
      type: 'string',
      description:
        'init | build | archive | export | import | restore | onboarding-status | onboarding-setup | onboarding-tick | onboarding-skip | onboarding-done | onboarding-reset',
    },
    root: { type: 'string', description: '工作区绝对路径，会话里可省略。' },
    scope: { type: 'string', description: 'init/build 用：workspace（默认）/ global / both；build 只认 workspace / global' },
    allowAppend: { type: 'boolean', description: 'build 用：AGENTS.md 没有记忆段时是否允许在末尾追加，默认 false（要先问用户）' },
    repair: { type: 'boolean', description: 'build 用：只有开头没有结尾的记忆段标记，是否整段重建，默认 false' },
    all: { type: 'boolean', description: 'archive 用：true 才跨工作区扫，默认只扫当前工作区' },
    maxSessions: { type: 'number', description: 'archive 用：这轮最多处理多少个会话，默认 200，上限 2000' },
    sessionsDir: { type: 'string', description: 'archive 用：会话目录，一般不传' },
    withRaw: { type: 'boolean', description: 'export 用：是否把 L3_RAW 原文也打进包，默认 false' },
    from: { type: 'string', description: 'import 用：记忆包路径；restore 用：applied/ 里的历史版本' },
    paths: { type: 'string', description: 'import 用：额外要读的文件，逗号分隔' },
    maxFiles: { type: 'number', description: 'import 用：最多读几个文件，默认 20' },
    snapshot: { type: 'string', description: 'restore 用：整份快照的目录名或绝对路径' },
    mode: { type: 'string', description: 'restore 用：repair（默认）/ reset' },
    step: { type: 'string', description: 'onboarding-skip 用：backup | doctor | tick' },
  },
  async execute(args, exec) {
    const action = String((args && args.action) || '').trim().toLowerCase()
    const N = String.fromCharCode(10)
    if (!action) {
      return '要指定 action：init | build | archive | export | import | restore | onboarding-status | onboarding-setup | onboarding-tick | onboarding-skip | onboarding-done | onboarding-reset'
    }
    if (action.startsWith('onboarding-')) {
      const sub = action.slice('onboarding-'.length)
      const allowed = ['status', 'setup', 'tick', 'skip', 'done', 'reset']
      if (!allowed.includes(sub)) return `不认识的 action：${action}（onboarding 支持 ${allowed.map((x) => 'onboarding-' + x).join(' | ')}）`
      return onboardingTool.execute({ ...args, action: sub }, exec)
    }
    const map = { init: initTool, build: buildTool, archive: archiveTool, export: exportTool, import: importTool, restore: restoreTool }
    const tool = map[action]
    if (!tool) return `不认识的 action：${action}。可用的见上面列表。`
    return tool.execute(args, exec)
  },
})

// ── 定时归档 ────────────────────────────────────────────────────────
//
// 「自动记住」的关键一环：不导成文件，谈过的就只剩模型脑子里的印象。
// 靠 agent.followup() 不需要用户先说话，所以定时器到点自己去导。

function dshSessionsDir() {
  const dshHome = String(process.env.DSH_HOME || '').trim()
  const base = dshHome || ((process.env.USERPROFILE || process.env.HOME || '') + '/.dsh')
  if (!base) return ''
  return base.replace(/[\/]+$/, '') + '/sessions'
}

function archiveAllWorkspaces(ctx, cap = 200) {
  const dirs = new Set()
  try {
    const list = ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []
    for (const a of list) {
      const cwd = a && a.session && a.session.header && a.session.header.cwd
      if (typeof cwd === 'string' && cwd) dirs.add(cwd)
    }
  } catch {
    /* 拿不到就算了，下一轮再说 */
  }
  const sessionsDir = dshSessionsDir()
  if (!sessionsDir) return 0
  let n = 0
  for (const root of dirs) {
    try {
      // 每个工作区只导自己的会话目录，不跨区
      const r = archive.archiveSessions({ root, sessionsDir, maxSessions: cap })
      n += r.files.length
    } catch {
      /* 单个工作区失败不影响别的 */
    }
  }
  return n
}

// ── 注册 ────────────────────────────────────────────────────────────

export function apply(ctx, config = {}) {
  // 定时归档：默认 4 小时一次，config.archiveEveryHours = 0 关掉
  // 默认关：跨工作区自动导出等于替用户做了隐私决定，想要的人自己开。
  const everyHours = Number(config.archiveEveryHours ?? 0)
  if (Number.isFinite(everyHours) && everyHours > 0) {
    ctx.effect(() => {
      const timer = setInterval(() => archiveAllWorkspaces(ctx, 200), everyHours * 3600 * 1000)
      if (timer && typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    })
  }

  const tools = [statusTool, appendTool, recallTool, triageTool, triageCommitTool, adminTool]
  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool))
  }

  // commands 只在交互式 UI 里存在（有输入框的跑法都有）。
  ctx.effect(() => {
    const out = ctx.commands.register(dreamCommand)
    console.log('[memory-layers] /dream 命令已注册')
    return out
  })
}
