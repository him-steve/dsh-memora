// 工具层端到端：注册出来的工具能跑，强制引导会在 AGENTS.md 里挂着
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { withAdminAliases } from './_tools.mjs'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-home-'))
const { seedOldSessions } = await import('./seed-old.mjs')
const mod = await import(
  '../index.js'
)

let pass = 0, failn = 0
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n) } else { failn++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')) } }

const registered = []
const ctx = {
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch (e) { console.log('effect error', e.message); return () => {} } },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  commands: { register: () => () => {} },
  logger: { info() {}, warn() {}, error() {} },
}
mod.apply(ctx, { archiveEveryHours: 0 })

console.log('[1] 工具都注册上了')
const names = registered.map((t) => t.name)
ok('6 个工具', names.length === 6, names.join(','))
ok('管理类合并成 memory_admin', names.includes('memory_admin'))
ok('高频 5 个都在', ['memory_status', 'memory_append', 'memory_recall', 'memory_triage', 'memory_triage_commit'].every((n) => names.includes(n)), names.join(','))
ok('每个工具都有 output 声明或 description', registered.every((t) => t.description))
const admin = registered.find((t) => t.name === 'memory_admin')
const adminActs = String(admin.description)
ok('admin 描述里列了 action 与场景', /init/.test(adminActs) && /build/.test(adminActs) && /onboarding-/.test(adminActs), adminActs.slice(0, 120))

const byName = withAdminAliases(Object.fromEntries(registered.map((t) => [t.name, t])))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-'))
const root = path.join(tmp, 'ws')
fs.mkdirSync(root, { recursive: true })
seedOldSessions(process.env.DSH_HOME, 3, root) // 老用户迁移 → 首启要扫

console.log('[2] memory_init 返回里有强制全量扫描的话')
const initOut = await byName.memory_init.execute({ root }, {})
ok('提到首启一次装好', String(initOut).includes('首启一次装好'), String(initOut).slice(0, 80))
ok('提到 memory_admin 收尾', String(initOut).includes('memory_admin'))
const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')
ok('AGENTS.md 挂着首启提示', agents.includes('记忆还没装完') || agents.includes('记忆还差几步安装'))

console.log('[3] memory_onboarding status / done 门禁')
const st = await byName.memory_onboarding.execute({ root, action: 'status' }, {})
ok('status 说未完成', String(st).includes('未完成'), String(st).slice(0, 60))
const done = await byName.memory_onboarding.execute({ root, action: 'done' }, {})
ok('台账不空时拒绝收尾', String(done).includes('还不能收尾'), String(done).slice(0, 80))

console.log('[4] memory_triage 会带出首启进度')
const tr = await byName.memory_triage.execute({ root, maxPending: 3 }, {})
ok('triage 输出带首启进度', /首启|还剩/.test(String(tr)), String(tr).slice(-120))

console.log('[5] reset / 收尾后再查')
await byName.memory_onboarding.execute({ root, action: 'reset' }, {})
const st2 = await byName.memory_onboarding.execute({ root, action: 'status' }, {})
ok('reset 后仍是未完成', String(st2).includes('未完成'))

console.log('[6] setup 一次装好：快照 + 自检 + 定时脚本')
const setup = await byName.memory_onboarding.execute({ root, action: 'setup' }, {})
ok('setup 出了快照', String(setup).includes('快照'), String(setup).slice(0, 200))
ok('setup 出了自检', String(setup).includes('自检'))
ok('setup 出了定时脚本', String(setup).includes('定时脚本'))
ok('快照目录真建了', fs.existsSync(path.join(root, 'memory_backups')))
ok('tick.cmd 真建了', fs.existsSync(path.join(root, 'memory', 'scripts', 'tick.cmd')))
const st3 = await byName.memory_onboarding.execute({ root, action: 'status' }, {})
ok('status 报安装齐了', String(st3).includes('✅ 打一份记忆快照'), String(st3).slice(0, 300))

console.log('[7] skip 与 done 门禁')
const skipOut = await byName.memory_onboarding.execute({ root, action: 'skip', step: 'nope' }, {})
ok('skip 非法步骤会提示', String(skipOut).includes('skip 要指定步骤'), String(skipOut).slice(0, 80))
const done2 = await byName.memory_onboarding.execute({ root, action: 'done' }, {})
ok('安装齐了但台账不空仍拒绝', String(done2).includes('还不能收尾'), String(done2).slice(0, 120))

console.log('[8] 坏掉的 tick 也能单独重来')
const tickOut = await byName.memory_onboarding.execute({ root, action: 'tick' }, {})
ok('tick 单独跑成功', String(tickOut).includes('定时脚本已生成'), String(tickOut).slice(0, 80))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log('\n结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
