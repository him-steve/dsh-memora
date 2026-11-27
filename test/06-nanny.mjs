// 保姆式首启：新工作区不用扫；老用户扫完自动补装并摘提示
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { withAdminAliases } from './_tools.mjs'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-home-'))
const { seedOldSessions } = await import('./seed-old.mjs')
const mod = await import('../index.js')
const mem = await import('../core/mem.mjs')

let pass = 0, failn = 0
const ok = (n, c, x) => { if (c) { pass++; console.log('  ok   ' + n) } else { failn++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')) } }
const registered = []
const ctx = {
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch (e) { return () => {} } },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  commands: { register: () => () => {} },
  logger: { info() {}, warn() {}, error() {} },
}
mod.apply(ctx, { archiveEveryHours: 0 })
const T = withAdminAliases(Object.fromEntries(registered.map((t) => [t.name, t])))

// ---------- A. 新工作区：没有旧对话 → 不扫、init 当场装好 ----------
console.log('[A] 新工作区不需要全量扫描')
const rootA = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nannyA-')), 'ws')
fs.mkdirSync(rootA, { recursive: true })
const initA = await T.memory_init.execute({ root: rootA }, {})
ok('init 不说「首启一次装好」', !String(initA).includes('首启一次装好'), String(initA).slice(0, 120))
ok('init 说不用扫', String(initA).includes('没有旧对话要扫'), String(initA).slice(0, 160))
const agentsA = fs.readFileSync(path.join(rootA, 'AGENTS.md'), 'utf8')
ok('AGENTS.md 没有首启提示', !agentsA.includes('首启未完成'), agentsA.slice(0, 80))
ok('快照已自动建', fs.existsSync(path.join(rootA, 'memory_backups')) && fs.readdirSync(path.join(rootA, 'memory_backups')).length > 0)
ok('定时脚本已自动生成', fs.existsSync(path.join(rootA, 'memory', 'scripts', 'tick.cmd')))
const stA = await T.memory_onboarding.execute({ root: rootA, action: 'status' }, {})
ok('status 说不需要扫', String(stA).includes('不需要'), String(stA).slice(0, 120))
ok('status 说已完成', String(stA).includes('已完成'), String(stA).slice(0, 60))

// ---------- B. 老用户迁移：有旧对话 → 挂提示，扫完自动补装 ----------
console.log('\n[B] 老用户：扫完自动补装并摘提示')
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-home-old-'))
const rootB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nannyB-')), 'ws')
fs.mkdirSync(rootB, { recursive: true })
seedOldSessions(process.env.DSH_HOME, 3, rootB) // 换一台「有旧对话」的机器
const initB = await T.memory_init.execute({ root: rootB }, {})
ok('init 提到首启一次装好', String(initB).includes('首启一次装好'), String(initB).slice(0, 120))
const agentsB1 = fs.readFileSync(path.join(rootB, 'AGENTS.md'), 'utf8')
ok('AGENTS.md 挂着首启提示', agentsB1.includes('记忆还没装完'))

const doneEarly = await T.memory_onboarding.execute({ root: rootB, action: 'done' }, {})
ok('没扫完时 done 拒绝', String(doneEarly).includes('还不能收尾'), String(doneEarly).slice(0, 80))

const arch = await T.memory_archive.execute({ root: rootB, all: true }, {})
ok('扫描把 3 个会话都导出', !String(arch).includes('还没扫过：3'), String(arch).slice(-120))
await T.memory_triage.execute({ root: rootB }, {})
const rawFiles = fs.readdirSync(path.join(rootB, 'memory', 'L3_RAW')).filter((f) => f.endsWith('.md'))
ok('原文有 3 篇', rawFiles.length === 3, String(rawFiles.length))
const tri = mem.triage({ root: rootB })
const commit = await T.memory_triage_commit.execute({ root: rootB, sessions: rawFiles, digest: tri.buffer.digest }, {})
ok('commit 说首启做完了', /首启.*(完成|做完)/.test(String(commit)), String(commit).slice(-160))
ok('commit 顺手补做了快照', fs.existsSync(path.join(rootB, 'memory_backups')) && fs.readdirSync(path.join(rootB, 'memory_backups')).length > 0)
ok('commit 顺手补做了定时脚本', fs.existsSync(path.join(rootB, 'memory', 'scripts', 'tick.cmd')))
const agentsB2 = fs.readFileSync(path.join(rootB, 'AGENTS.md'), 'utf8')
ok('AGENTS.md 提示已摘掉', !agentsB2.includes('记忆还没装完'))

console.log('\n结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
