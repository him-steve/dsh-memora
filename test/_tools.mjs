// 测试用的小垫片：六个工具里管理类合并成了 memory_admin(action)，
// 但很多断言按老名字写更直白，这里把老名字映射回去，顺带把 dispatch 本身测到。
export function withAdminAliases(byName) {
  const admin = byName.memory_admin
  if (!admin) throw new Error('没注册 memory_admin')
  const call = (action) => ({
    execute: (args = {}, exec = {}) => admin.execute({ ...args, action }, exec),
  })
  const out = { ...byName }
  for (const a of ['init', 'build', 'archive', 'export', 'import', 'restore']) out['memory_' + a] = call(a)
  out.memory_onboarding = {
    execute: (args = {}, exec = {}) => {
      const { action = 'status', ...rest } = args
      return admin.execute({ ...rest, action: 'onboarding-' + action }, exec)
    },
  }
  return out
}
