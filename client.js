// dsh-memory-layers · 客户端面板（DeepSeek Harness Web GUI）
//
// 挂到 conversation.view 的「记忆」页签，与「上下文」「轨迹」并排。
//
// 设计取向（2026-11-27 第二版）：
//   - L1 是「一眼要看到」的，给整块 + 预算环。
//   - L0/L2/L3 不显示全文，但**必须有用**：给标题索引 / 最近条目 / 今日条数，
//     扫一眼就知道里面有什么；点一下才切到大卡看全文。
//   - 不做假的编辑按钮：客户端没有写通道（能力集构建时固定），永远只读。
//   - 字体全部继承宿主 UI 字体，不自己指定 mono——小字号 mono 中文会发糊。
//
// 数据通道：remote.workspaceFiles.read（官方只读通道）。
// [dsh-managed] 2026-11-27

window.__ModuleLoader__.load({
  id: 'dsh-memora',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const LAYERS = [
      { key: 'l0', file: 'memory/L0_RECENT.md', name: 'L0', title: '便利贴', hint: '当天要用的' },
      { key: 'l1', file: 'memory/L1_CORE_MEMORY.md', name: 'L1', title: '常驻', hint: '每轮都读' },
      { key: 'l2', file: 'memory/L2_KNOWLEDGE.md', name: 'L2', title: '知识', hint: '问起才读' },
      { key: 'l3', file: 'memory/L3_ARCHIVE_MEMORY.md', name: 'L3', title: '归档', hint: '按词检索' },
    ];
    const L1_LIMIT = 1800;
    const BUFFER_LIMIT = 20;
    const DREAM_EVERY_DAYS = 7;

    const runtime = { remote: null, probe: { sessionId: '', error: '' } };

    // ── 动效样式（keyframes 只能靠 <style>，行内 style 写不了）──
    const CSS = `
@keyframes ml-spin   { from { transform: rotate(0deg) }   to { transform: rotate(360deg) } }
@keyframes ml-spin-r { from { transform: rotate(360deg) } to { transform: rotate(0deg) } }
@keyframes ml-breathe{ 0%,100% { opacity:.30; transform:scale(.92) } 50% { opacity:.85; transform:scale(1.06) } }
@keyframes ml-shimmer{ 0% { background-position: 0% 50% } 100% { background-position: 200% 50% } }
`;

    function pickSessionId(props) {
      try {
        const cands = [
          props && props.session && props.session.id,
          props && props.session && props.session.sessionId,
          props && props.sessionId,
          props && props.id,
          props && props.target && props.target.sessionId,
        ];
        for (const c of cands) if (typeof c === 'string' && c) return c;
      } catch (e) {
        runtime.probe.error = String((e && e.message) || e);
      }
      return '';
    }

    function fmtBytes(n) {
      if (typeof n !== 'number' || !isFinite(n)) return '—';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      return (n / 1024 / 1024).toFixed(1) + ' MB';
    }

    function daysSince(dateStr) {
      if (!dateStr) return null;
      const t = new Date(String(dateStr).trim() + 'T00:00:00');
      if (isNaN(t.getTime())) return null;
      return Math.floor((Date.now() - t.getTime()) / 86400000);
    }

    async function readOne(wf, sid, file) {
      try {
        // workspaceFiles 的每个方法返回 Result 包装：{ ok: true, value } / { ok: false, error }
        const st = await wf.stat(sid, file, undefined);
        const stv = st && st.ok ? st.value : null;
        const pg = await wf.read(sid, file, { offset: 1, limit: 800 }, undefined);
        const pgv = pg && pg.ok ? pg.value : null;
        if (!stv || !pgv) {
          const msg =
            (st && st.error && st.error.message) || (pg && pg.error && pg.error.message) || 'unknown';
          // 「文件还没建」是正常状态（工作区还没初始化记忆），不是故障——
          // 真故障（通道坏了、权限不对）才写进 诊断，否则面板会拿一句 no entry 吓人。
          if (!/no entry|ENOENT|not found|不存在/i.test(String(msg))) runtime.probe.error = msg;
        }
        return {
          bytes: stv && typeof stv.bytes === 'number' ? stv.bytes : null,
          text: (pgv && pgv.text) || '',
          missing: !!(st && st.ok === false),
        };
      } catch (e) {
        runtime.probe.error = String((e && e.message) || e);
        return { bytes: null, text: '', missing: true };
      }
    }

    // ── 样式常量 ──────────────────────────────────────────────────
    const C = {
      bg: 'var(--dsw-alias-bg-layer-1)',
      bgSoft: 'var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1))',
      line: 'var(--dsw-alias-border-l2)',
      fg: 'var(--dsw-alias-label-primary)',
      fg2: 'var(--dsw-alias-label-secondary)',
      fg3: 'var(--dsw-alias-label-tertiary)',
      brand: 'var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d6bfe))',
      err: 'var(--dsw-alias-state-error-primary,#e5484d)',
    };

    const mix = (c, p, base) => 'color-mix(in srgb,' + c + ' ' + p + '%,' + (base || 'transparent') + ')';

    // ── 星环：三层椭圆轨道 + 环绕光点 + 呼吸核心 ──
    function Orbit(props) {
      const size = props.size || 62;
      const hot = !!props.hot;
      const main = hot ? C.err : C.brand;
      const ring = (rx, ry, rot, dur, dir) =>
        h(
          'g',
          { style: { transformOrigin: '32px 32px', animation: (dir < 0 ? 'ml-spin-r ' : 'ml-spin ') + dur + 's linear infinite' } },
          h('ellipse', {
            cx: 32, cy: 32, rx, ry,
            transform: 'rotate(' + rot + ' 32 32)',
            fill: 'none', stroke: main, strokeWidth: 0.9, strokeOpacity: 0.5,
          }),
          h('circle', { cx: 32 + rx, cy: 32, r: 1.7, fill: main, opacity: 0.9 }),
        );
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 64 64', style: { flex: '0 0 auto', overflow: 'visible' } },
        h(
          'defs',
          {},
          h('radialGradient', { id: 'ml-core' }, h('stop', { offset: '0%', stopColor: main, stopOpacity: 0.95 }), h('stop', { offset: '100%', stopColor: main, stopOpacity: 0 })),
        ),
        h('circle', { cx: 32, cy: 32, r: 15, fill: 'url(#ml-core)', style: { transformOrigin: '32px 32px', animation: 'ml-breathe 4.5s ease-in-out infinite' } }),
        ring(24, 24, 0, 26, 1),
        ring(24, 9, 38, 17, -1),
        ring(20, 6, -52, 12, 1),
        h('circle', { cx: 32, cy: 32, r: 2.6, fill: main }),
      );
    }

    function Stat(label, value, accent) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
        h('div', { style: { fontSize: 10.5, color: C.fg3, letterSpacing: '.06em' } }, label),
        h(
          'div',
          { style: { fontSize: 13.5, fontWeight: 600, color: accent || C.fg, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 } },
          value,
        ),
      );
    }

    // ── 每层「里面有什么」的一行摘要 ──
    function digest(r) {
      if (!r || r.missing) return '这一层还没生成';
      const lines = (r.text || '').split(/\r?\n/);
      if (r.key === 'l0') {
        const items = lines.filter((x) => /^\s*[-*]\s+/.test(x)).map((x) => x.replace(/^\s*[-*]\s+/, '').trim());
        if (!items.length) return '今天还没记东西';
        return items.length + ' 条：' + items.slice(0, 2).map((s) => s.slice(0, 18)).join(' · ');
      }
      if (r.key === 'l2') {
        const secs = lines.filter((x) => /^##\s+/.test(x)).map((x) => x.replace(/^##\s+/, '').trim());
        const facts = lines.filter((x) => /^\s*[-*]\s+/.test(x)).length;
        if (!secs.length) return '还没有条目';
        return facts + ' 条 · ' + secs.slice(0, 3).join(' / ') + (secs.length > 3 ? ' …' : '');
      }
      const heads = lines.filter((x) => /^#{2,3}\s+/.test(x)).map((x) => x.replace(/^#{2,3}\s+/, '').trim());
      const facts = lines.filter((x) => /^\s*[-*]\s+/.test(x)).length;
      if (!heads.length) return '还没有归档';
      return facts + ' 条 · 最近：' + heads.slice(-1)[0].slice(0, 22);
    }

    // ── 极简 Markdown 渲染：只认标题/列表/引用/粗体/行内代码 ──
    // 目的不是完整解析，是让记忆正文看起来像文档而不是一堆星号。
    function inlineMd(text, baseKey) {
      const out = [];
      const re = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
      let m, last = 0, n = 0;
      while ((m = re.exec(text))) {
        if (m.index > last) out.push(text.slice(last, m.index));
        if (m[2]) out.push(h('strong', { key: baseKey + 'b' + n++ }, m[2]));
        else out.push(h('code', {
          key: baseKey + 'c' + n++,
          style: {
            fontSize: 12, padding: '1px 5px', borderRadius: 5,
            background: mix(C.fg3, 14), color: C.fg, fontFamily: C.mono,
          },
        }, m[3]));
        last = m.index + m[0].length;
      }
      if (last < text.length) out.push(text.slice(last));
      return out.length ? out : [text];
    }

    function renderMd(text, mono) {
      const lines = String(text).split(String.fromCharCode(10)).map(function (x) { return x.split(String.fromCharCode(13)).join('') });
      return lines.map((line, i) => {
        const key = 'ln' + i;
        const t = line.replace(/\s+$/, '');
        if (!t) return h('div', { key, style: { height: 8 } });
        let m;
        if ((m = /^(#{1,4})\s+(.*)$/.exec(t))) {
          const lvl = m[1].length;
          return h('div', {
            key,
            style: {
              fontSize: lvl <= 2 ? 15 : 13.5,
              fontWeight: 700,
              marginTop: i === 0 ? 0 : 14,
              marginBottom: 6,
              color: lvl <= 2 ? C.fg : C.fg2,
              letterSpacing: '.01em',
            },
          }, inlineMd(m[2], key));
        }
        if ((m = /^>\s?(.*)$/.exec(t))) {
          return h('div', {
            key,
            style: {
              fontSize: 12, color: C.fg3, paddingLeft: 10,
              borderLeft: '2px solid ' + mix(C.brand, 35), marginBottom: 3, lineHeight: 1.65,
            },
          }, inlineMd(m[1], key));
        }
        if ((m = /^\s*[-*]\s+(.*)$/.exec(t))) {
          const indent = (t.match(/^\s*/) || [''])[0].length;
          return h('div', {
            key,
            style: {
              display: 'flex', gap: 8, paddingLeft: 4 + indent * 3,
              marginBottom: 3, lineHeight: 1.72,
            },
          },
            h('span', { style: { color: mix(C.brand, 70), flex: '0 0 auto', lineHeight: 1.72 } }, '·'),
            h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, inlineMd(m[1], key)),
          );
        }
        return h('div', { key, style: { marginBottom: 3, lineHeight: 1.78 } }, inlineMd(t, key));
      });
    }

    const MANUAL = [
      '# 记忆手册',
      '',
      '## 它是干什么的',
      '把这次会话学到的东西写进五个文件，下次开会话自动带上。文件都在工作区的 `memory/` 里，插件只负责读给你看、帮你写——不联网、不上传。',
      '',
      '## 五层各管什么',
      '- **L1 常驻** `L1_CORE_MEMORY.md` —— 每轮都进上下文，上限 1800 字节。放称呼、语气、红线。改它要人点头。',
      '- **L2 知识** `L2_KNOWLEDGE.md` —— 精确事实：设备、地址、路径、账号规则。不自动注入，问到了才读。',
      '- **L3 归档** `L3_ARCHIVE_MEMORY.md` —— 决策、理由、踩过的坑。按关键词检索。',
      '- **L3_RAW 原文** `L3_RAW/` —— 会话原文，一字不改，永不删。摘要对不上时翻它。',
      '- **L0 便利贴** `L0_RECENT.md` —— 最近两周的琐事，不进检索，问「前几天那事」才看。',
      '',
      '## 第一次用：它自己装完，你不用管',
      '分两种情况，它自己判断——你什么都不用选：',
      '- **新工作区**：本来就没有历史可扫，全量扫描对它没意义，跳过。快照、自检、定时脚本在初始化那一刻就顺手装好了，红提示根本不出现。之后正常用，7 天或缓冲满 20 条整理记忆就够',
      '- **这台机器以前就聊过**（旧对话超过 3 个）：它会在 `AGENTS.md` 顶上挂一条红提示，每轮都读，不会忘。先报一次代价（几个会话、大概多少 token），然后自己把历史扫进 `L3_RAW/` 再逐批提炼进 L2/L3，扫完自动补快照/自检/定时脚本并摘掉提示',
      '',
      '不管哪种情况，`memory_backups/<时间戳>/` 是快照，`memory/scripts/tick.vbs`（Windows，隐藏窗口，不弹命令提示符）是定时导出脚本——**只生成，不替你注册计划任务**。',
      '',
      '**没做完 / 错过了怎么办**：什么都不用背——说一句「记忆装到哪了」，它调 `memory_admin({action:"onboarding-status"})` 报进度，然后从断的地方接着补：扫过的会话不重扫、装过的步骤不重装。扫描一旦清零，它自己把快照/自检/定时脚本补上并摘掉红提示；你也可以直接说「把它装好」。',
      '',
      '## 换机器 / 用别人的记忆',
      '整套东西就是 `memory/` 里几个 Markdown 文件，没有数据库、没有索引、没有外部服务，拷过去就能用。别人的记忆也一样：把目录给它，说「导入我原来的记忆」，它按格式并进来。',
      '',
      '## 怎么说它就动',
      '- 「记一条 …」→ 进缓冲，不占上下文',
      '- 「整理一下」→ 把碎片提炼成 L2/L3。不用你记：对话里它自己会问一句「要不要整理」，隔一天或攒到 8 条就提，满 20 条或 7 天说得更硬一点——你点头才做，摇头就翻篇',
      '- 「查一下 …」→ 搜 L2/L3，先过一遍同义词钩子',
      '- 「把 L1 修回来」→ 从 `applied/` 的备份恢复，并同步 AGENTS.md',
      '- 「开始全量扫描」→ 历史会话导成原文再逐批提炼。第一次必须做，费 token',
      '',
      '## 同义词钩子',
      '`memory/recall_map.json` 里一组词互为别名，命中任意一个就把整组拿去搜。问「pve」能搜到只写了 IP 的那行，靠的就是它。',
      '',
      '## 隐私边界',
      '- 只读本工作区的 `memory/` 和本机会话文件，导出只在本地',
      '- 不联网、不上传、不调外部接口',
      '- 凭据只记「在哪」，不记密码',
      '',
      '## 坏了自己修',
      '- 改 L1 前自动备份到 `memory/applied/`',
      '- AGENTS.md 里那段由插件维护，手改会被覆盖',
      '- `memory/` 整个目录可以直接 `git init` 版本化',
      '',
      '## 它做不到',
      '- 不替你判断哪条重要：提炼质量取决于那一次对话',
      '- 不做向量检索，就是文件 + 关键词',
      '- 不跨机器同步',
      '',
      '## 谁做的',
      '巴鲁斯 · 源码 github.com/him-steve/dsh-memora · MIT',
    ].join(String.fromCharCode(10))

    // ── 打包带走：纯前端拼一个自解释的 Markdown，任何大模型/别的记忆插件都能照着恢复 ──
    const PACK_GUIDE = [
      '这套东西就是几个纯文本文件：没有数据库、没有索引、不联网。',
      '这份包自解释：任何大模型、任何记忆插件都能照着恢复，不依赖生成它的插件。',
      '',
      '## 恢复步骤',
      '1. 建目录：每段前面有一行 `<!-- file: 路径 -->`，按那个路径把内容写回工作区的 `memory/`。',
      '2. 原样写回：不要改写、不要摘要、不要「优化」措辞。L1 是每轮都进上下文的那份，一个字都算钱。',
      '3. 让 AI 按这四条用（可直接粘给它）：',
      '   - 每轮先读 `L1_CORE_MEMORY.md`，那是常驻规矩。',
      '   - 问设备、地址、路径、旧决定 → 先查 `L2_KNOWLEDGE.md`；查不到就说不知道，别编。',
      '   - 问历史、为什么这么做、踩过什么坑 → 搜 `L3_ARCHIVE_MEMORY.md`。',
      '   - 问最近两周的琐事 → 看 `L0_RECENT.md`。',
      '4. 目录名不叫 `memory` 也行：换个路径后告诉 AI 哪份是 L1，其余按名字对。',
      '',
      '## 换到别的记忆系统怎么映射',
      '| 这里 | 一般是 | 怎么办 |',
      '| --- | --- | --- |',
      '| L1_CORE_MEMORY.md | 系统提示 / 人设 / 常驻记忆 | 整段抄进去，守住字节预算 |',
      '| L2 / L3 | 长期记忆库 / 知识库 | 整篇导入，或按小节切块 |',
      '| L0_RECENT.md | 短期记忆 / 工作记忆 | 只留最近两周 |',
      '| L3_RAW/ | 会话记录 | 可选，别整批塞进上下文 |',
      '| recall_map.json | 同义词表 / 别名表 | 有就用；没有就靠全文搜索 |',
      '',
      '新插件若只吃数据库或向量索引：L1 抄进常驻提示，L2/L3 当资料库挂上，L0 当最近上下文。',
    ].join(String.fromCharCode(10));

    function packDoc(rows, extras) {
      const LF = String.fromCharCode(10);
      const now = new Date();
      const pad = (n) => (n < 10 ? '0' + n : String(n));
      const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes());
      const items = [];
      for (const r of rows) {
        if (!r || r.missing || typeof r.text !== 'string') continue;
        items.push({ path: r.file, why: r.title + '：' + r.hint, text: r.text, bytes: r.bytes || r.text.length });
      }
      for (const e of extras || []) {
        if (!e || e.missing || typeof e.text !== 'string') continue;
        items.push({ path: e.file, why: e.why, text: e.text, bytes: e.text.length });
      }
      const out = [];
      out.push('# 记忆包', '');
      out.push('- 导出时间：' + now.toISOString());
      out.push('- 文件数：' + items.length + ' 个（来自面板；不含 L3_RAW 会话原文）');
      out.push('');
      out.push('## 这是什么', '');
      out.push(PACK_GUIDE);
      out.push('');
      out.push('## 文件清单', '');
      out.push('| 路径 | 字节 | 用途 |');
      out.push('| --- | --- | --- |');
      for (const it of items) out.push('| `' + it.path + '` | ' + it.bytes + ' | ' + it.why + ' |');
      out.push('');
      out.push('## 内容', '');
      for (const it of items) {
        out.push('<!-- file: ' + it.path + ' -->');
        out.push('');
        out.push('````text');
        out.push(String(it.text).replace(/\s+$/, ''));
        out.push('````');
        out.push('');
      }
      return { name: 'memory-pack-' + stamp + '.md', text: out.join(LF), count: items.length };
    }

    function saveText(name, text) {
      try {
        const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          try {
            URL.revokeObjectURL(url);
            a.remove();
          } catch (e) { /* 忽略 */ }
        }, 0);
        return true;
      } catch (e) {
        return false;
      }
    }

    function Panel(props) {
      const [rows, setRows] = React.useState([]);
      const [note, setNote] = React.useState('读取中…');
      const [tips, setTips] = React.useState({ buffer: null, dreamDays: null });
      const [active, setActive] = React.useState('l1');
      const [onb, setOnb] = React.useState(null);
      const [manual, setManual] = React.useState(false);
      const [extras, setExtras] = React.useState([]);
      const [packNote, setPackNote] = React.useState('');

      React.useEffect(() => {
        let alive = true;
        const sid = pickSessionId(props);
        runtime.probe.sessionId = sid;
        const wf = runtime.remote && runtime.remote.workspaceFiles;

        if (!wf || !sid) {
          setNote(!wf ? '客户端没拿到 workspaceFiles 通道' : '没有会话 id，定位不到工作区');
          setRows(LAYERS.map((l) => ({ ...l, bytes: null, text: '', missing: true })));
          return () => { alive = false; };
        }

        runtime.probe.error = ''; // 每次重读都重新判，别让上一次的旧错误赖着不走
        Promise.all([
          Promise.all(LAYERS.map((l) => readOne(wf, sid, l.file).then((r) => ({ ...l, ...r })))),
          readOne(wf, sid, 'memory/temp_new_memory.log'),
          readOne(wf, sid, 'memory/.last-dream'),
          readOne(wf, sid, 'memory/.onboarding.json'),
          readOne(wf, sid, 'memory/recall_map.json'),
          readOne(wf, sid, 'memory/TOPICS.md'),
        ])
          .then(([layerRows, buf, dream, onbFile, recallFile, topicsFile]) => {
            if (!alive) return;
            setRows(layerRows);
            setNote('');
            setExtras([
              { file: 'memory/recall_map.json', why: '同义词钩子：一组词互为别名', text: recallFile.text, missing: recallFile.missing },
              { file: 'memory/TOPICS.md', why: '主题索引', text: topicsFile.text, missing: topicsFile.missing },
            ]);
            const bufLines = (buf.text || '').split(/\r?\n/).filter((x) => x.trim()).length;
            const last = (dream.text || '').trim();
            setTips({ buffer: buf.missing ? null : bufLines, dreamDays: last ? daysSince(last) : null });
            try {
              setOnb(onbFile && !onbFile.missing ? JSON.parse(onbFile.text) : null);
            } catch (e) {
              setOnb(null);
            }
          })
          .catch((e) => { if (alive) setNote(String((e && e.message) || e)); });

        return () => { alive = false; };
      }, []);

      const byKey = {};
      for (const r of rows) byKey[r.key] = r;
      const l1 = byKey.l1;
      const total = rows.reduce((s, r) => s + (typeof r.bytes === 'number' ? r.bytes : 0), 0);
      const l1Pct = l1 && typeof l1.bytes === 'number' ? Math.min(100, Math.round((l1.bytes / L1_LIMIT) * 100)) : 0;
      const l1Over = l1 && typeof l1.bytes === 'number' && l1.bytes > L1_LIMIT;
      const dreamDue = tips.dreamDays !== null && tips.dreamDays >= DREAM_EVERY_DAYS;
      const bufFull = tips.buffer !== null && tips.buffer >= BUFFER_LIMIT;
      const alert = bufFull || dreamDue;
      // 轻提示：还没到点，但聊得够多了——面板给一句浅色的「可以整理了」
      const softHint = !alert && ((tips.buffer !== null && tips.buffer >= 8) || (tips.dreamDays !== null && tips.dreamDays >= 1));

      const shell = {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden',
        padding: '14px 16px 12px', gap: 12, boxSizing: 'border-box',
        color: C.fg, fontSize: 13, fontFamily: 'inherit',
        WebkitFontSmoothing: 'antialiased', MozOsxFontSmoothing: 'grayscale',
        background: 'radial-gradient(1200px 300px at 12% -20%,' + mix(C.brand, 10) + ',transparent 70%)',
      };

      // ── 顶栏 ──
      const header = h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', flex: '0 0 auto' } },
        h(Orbit, { size: 46, hot: alert }),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
          h('div', { style: { fontSize: 15, fontWeight: 700, letterSpacing: '.02em' } }, '记忆'),
          h('div', { style: { fontSize: 11, color: C.fg3 } }, '五层 · 文件是本体，插件只是壳'),
        ),
        h('div', { style: { width: 1, height: 26, background: C.line, margin: '0 4px' } }),
        Stat('总体量', fmtBytes(total)),
        Stat('缓冲', tips.buffer === null ? '—' : tips.buffer + ' / ' + BUFFER_LIMIT, bufFull ? C.err : null),
        Stat('上次整理', tips.dreamDays === null ? '还没做过' : tips.dreamDays === 0 ? '今天' : tips.dreamDays + ' 天前', dreamDue ? C.err : null),
        alert &&
          h(
            'div',
            {
              style: {
                marginLeft: 'auto', fontSize: 11.5, padding: '4px 11px', borderRadius: 999,
                background: mix(C.err, 14), color: C.err, border: '1px solid ' + mix(C.err, 32),
              },
            },
            bufFull ? '缓冲满了，该整理' : '有 ' + tips.dreamDays + ' 天没整理',
          ),
        softHint &&
          h(
            'div',
            {
              title: '不用你动手：对话里它自己会问一句要不要整理',
              style: {
                marginLeft: 'auto', fontSize: 11.5, padding: '4px 11px', borderRadius: 999,
                background: mix(C.fg2, 8), color: C.fg2, border: '1px solid ' + mix(C.fg2, 20),
              },
            },
            tips.buffer !== null && tips.buffer >= 8 ? '聊了不少，可以整理了' : '隔了一阵，可以整理',
          ),
        h(
          'span',
          {
            onClick: () => {
              const doc = packDoc(rows, extras);
              if (!doc.count) {
                setPackNote('没有可打包的内容');
                return;
              }
              const okSave = saveText(doc.name, doc.text);
              setPackNote(okSave ? '已导出 ' + doc.count + ' 个文件' : '浏览器拦下了下载');
            },
            title: '把记忆打包成一个 Markdown，带说明书，任何 AI 都能照着恢复',
            style: {
              marginLeft: alert || softHint ? 8 : 'auto', cursor: 'pointer', fontSize: 11.5,
              padding: '4px 11px', borderRadius: 999,
              color: C.fg2, background: mix(C.fg3, 10), border: '1px solid ' + C.line,
              transition: 'background .15s ease',
            },
          },
          packNote || '打包',
        ),
        h(
          'span',
          {
            onClick: () => setManual((v) => !v),
            title: '用法速查',
            style: {
              marginLeft: 8, cursor: 'pointer', fontSize: 11.5,
              padding: '4px 11px', borderRadius: 999,
              color: manual ? C.bg : C.fg2,
              background: manual ? C.brand : mix(C.fg3, 10),
              border: '1px solid ' + (manual ? C.brand : C.line),
              transition: 'background .15s ease',
            },
          },
          manual ? '← 回到记忆' : '手册',
        ),
      );

      // ── 大卡 ──
      const cur = byKey[active] || byKey.l1 || null;
      const curIsL1 = active === 'l1';
      const curLines = cur && cur.text ? cur.text.split(/\r?\n/).length : 0;
      const curMeta = curIsL1
        ? (l1 && typeof l1.bytes === 'number' ? l1.bytes : '—') + ' / ' + L1_LIMIT + ' B'
        : curLines + ' 行';

      // 四个文件一个都没有 = 这个工作区还没建记忆。给引导卡，别摊一排空卡片 + 一句 no entry。
      const notInit = rows.length > 0 && rows.every((r) => r.missing);
      const emptyCard = h(
        'div',
        {
          style: {
            flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 12, padding: '28px 24px',
            border: '1px dashed ' + C.line, borderRadius: 16, background: C.bg, textAlign: 'center',
          },
        },
        h('div', { style: { fontSize: 15.5, fontWeight: 700, color: C.fg } }, '这个工作区还没有记忆'),
        h(
          'div',
          { style: { fontSize: 12.5, color: C.fg2, lineHeight: 1.85, maxWidth: 470 } },
          'memory/ 目录还没建。跟它说一句「初始化记忆」，它会在当前工作区建好 L1/L2/L3、缓冲、同义词钩子和 AGENTS.md 的记忆段——之后每轮对话都会自动带上 L1。',
        ),
        h(
          'div',
          { style: { fontSize: 11.5, color: C.fg3, lineHeight: 1.8 } },
          '已经有别处的记忆？说「导入我原来的记忆」。',
        ),
      );

      const bigCard = h(
        'div',
        {
          style: {
            display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 0',
            border: '1px solid ' + (curIsL1 && l1Over ? C.err : C.line), borderRadius: 16,
            background: C.bg, overflow: 'hidden',
            boxShadow: '0 1px 2px rgba(0,0,0,.05),0 18px 44px -26px rgba(0,0,0,.35)',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px',
              borderBottom: '1px solid ' + C.line,
              background: 'linear-gradient(180deg,' + C.bgSoft + ',' + mix(C.brand, 4, C.bg) + ')',
            },
          },
          h('span', { style: { fontSize: 11.5, fontWeight: 700, letterSpacing: '.08em', color: C.brand } }, (cur && cur.name) || 'L1'),
          h('span', { style: { fontSize: 13.5, fontWeight: 600 } }, (cur && cur.title) || '常驻'),
          h('span', { style: { fontSize: 11.5, color: C.fg3 } }, curIsL1 ? '每轮都进上下文 · 改它要人点头' : (cur && cur.hint) || ''),
          h(
            'div',
            { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 } },
            curIsL1
              ? h(
                  'div',
                  { style: { width: 104, height: 5, borderRadius: 3, overflow: 'hidden', background: mix(C.fg3, 20) } },
                  h('div', { style: { width: l1Pct + '%', height: '100%', background: l1Over ? C.err : C.brand, transition: 'width .3s ease' } }),
                )
              : null,
            h('span', { style: { fontSize: 11.5, color: curIsL1 && l1Over ? C.err : C.fg2, fontVariantNumeric: 'tabular-nums' } }, curMeta),
            curIsL1
              ? null
              : h('span', { onClick: () => setActive('l1'), style: { cursor: 'pointer', fontSize: 11.5, color: C.brand } }, '← 回到 L1'),
          ),
        ),
        h(
          'div',
          {
            style: {
              flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '16px 20px 20px',
              fontSize: 13, lineHeight: 1.78, wordBreak: 'break-word',
              fontFamily: 'inherit', letterSpacing: '.01em',
            },
          },
          note || !cur
            ? h('div', { style: { color: C.fg3 } }, note || '…')
            : cur.missing
              ? h('div', { style: { color: C.fg3 } }, '这一层还没生成。对我说「初始化记忆」，我会跑 memory_admin（action: init）。')
              : cur.text
                ? renderMd(cur.text)
                : h('div', { style: { color: C.fg3 } }, '(空)'),
        ),
      );

      // ── 三张小卡：给「里面有什么」，点开看全文 ──
      const minors = ['l0', 'l2', 'l3'].map((k) => {
        const r = byKey[k];
        const on = active === k;
        if (!r) {
          return h('div', { key: k, style: { border: '1px solid ' + C.line, borderRadius: 14, padding: '11px 13px', background: C.bg } },
            h('div', { style: { fontSize: 11, color: C.fg3 } }, k.toUpperCase()));
        }
        const pct = total > 0 && typeof r.bytes === 'number' ? Math.max(2, Math.round((r.bytes / total) * 100)) : 0;
        return h(
          'div',
          {
            key: k,
            title: '点一下看全文 · ' + r.file,
            onClick: () => setActive(on ? 'l1' : k),
            style: {
              border: '1px solid ' + (on ? C.brand : C.line), borderRadius: 14, padding: '11px 13px 10px',
              background: on ? mix(C.brand, 8, C.bg) : C.bg,
              display: 'flex', flexDirection: 'column', gap: 5, cursor: 'pointer',
              transition: 'border-color .15s ease,background .15s ease,transform .15s ease',
              position: 'relative', overflow: 'hidden',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', gap: 7 } },
            h('span', { style: { fontSize: 11, fontWeight: 700, color: C.fg3, letterSpacing: '.08em' } }, r.name),
            h('span', { style: { fontSize: 12.5, color: C.fg2 } }, r.title),
            h('span', { style: { fontSize: 10.5, color: C.fg3, marginLeft: 'auto' } }, r.hint),
          ),
          h('div', { style: { fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 } },
            r.missing ? '未建' : fmtBytes(r.bytes)),
          h('div', { style: { fontSize: 11, color: C.fg3, lineHeight: 1.5, minHeight: 32 } }, digest(r)),
          h('div', { style: { height: 2, borderRadius: 2, background: mix(C.fg3, 14), overflow: 'hidden' } },
            h('div', { style: { width: pct + '%', height: '100%', background: mix(C.brand, 55) } })),
        );
      });

      const minorGrid = h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 10, flex: '0 0 auto' } },
        minors,
      );

      const memoryEmpty = !((byKey.l2 && byKey.l2.bytes) || (byKey.l3 && byKey.l3.bytes));

      // ── 底栏 ──
      const footer = h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5, color: C.fg3, flex: '0 0 auto' } },
        memoryEmpty &&
          h('span', { style: { color: C.brand, marginRight: 6 } }, '有旧笔记？说「导入我原来的记忆」'),
        h('span', null, '只读视图。要改：'),
        h('span', { style: { color: C.fg2 } }, '「记一条 …」'),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', { style: { color: C.fg2 } }, '「整理一下」'),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', { style: { color: C.fg2 } }, '「查一下 …」'),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', { style: { color: C.fg2 } }, '「把 L1 修回来」'),
        !memoryEmpty &&
          runtime.probe.error &&
          h('span', { style: { marginLeft: 'auto', color: C.err, fontSize: 10.5 } }, '诊断: ' + runtime.probe.error),
      );

      const onbPendingSteps = onb && onb.steps && typeof onb.steps === 'object'
        ? Object.keys(onb.steps).filter((k) => k !== 'scan' && onb.steps[k] !== 'done' && onb.steps[k] !== 'skipped').length
        : 0;
      const onbBar =
        onb && (onb.fullScan === 'pending' || onbPendingSteps > 0)
          ? h(
              'div',
              {
                style: {
                  display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '0 0 auto',
                  fontSize: 12, padding: '9px 13px', borderRadius: 11,
                  background: mix(C.err, 8), border: '1px solid ' + mix(C.err, 26), color: C.err,
                },
              },
              h('span', { style: { fontWeight: 700 } }, '首启没做完'),
              h(
                'span',
                { style: { color: C.fg2 } },
                onb.fullScan === 'pending'
                  ? ((byKey.l2 && byKey.l2.bytes > 200) || (byKey.l3 && byKey.l3.bytes > 200)
                      ? '首启全量扫描还没跑：已有的记忆照常能用，但历史对话还没进原文库。说「开始全量扫描」可以补上。'
                      : '首启全量扫描没做，L2/L3 还是空的。说「开始全量扫描」，让它把历史对话扫一遍。')
                  : '历史对话扫完了，还差 ' + onbPendingSteps + ' 项安装（快照 / 自检 / 定时脚本）。说「把它装好」，一次做完。',
              ),
            )
          : null;

      const manualCard = h(
        'div',
        {
          style: {
            flex: '1 1 0', minHeight: 0, overflow: 'auto', padding: '16px 20px 22px',
            border: '1px solid ' + C.line, borderRadius: 16, background: C.bg,
            fontSize: 13, lineHeight: 1.78, wordBreak: 'break-word',
            boxShadow: '0 1px 2px rgba(0,0,0,.05),0 18px 44px -26px rgba(0,0,0,.35)',
          },
        },
        renderMd(MANUAL),
      );

      if (manual) return h('div', { style: shell }, h('style', null, CSS), header, manualCard);
      return h(
        'div',
        { style: shell },
        h('style', null, CSS),
        header,
        onbBar,
        notInit ? emptyCard : [bigCard, minorGrid],
        footer,
      );
    }

    return {
      name: 'dsh-memora',
      // 调试用：预览/自测可以直接调它验证打包格式，运行时没人用
      __pack: packDoc,
      // remote 必须声明在模块级 inject 里，而且要字段级：只写 'remote' 不够，
      // 不写 'remote.workspaceFiles' 会在取属性时抛 without inject。
      inject: ['slots', 'remote', 'remote.workspaceFiles'],
      apply(ctx) {
        try {
          runtime.remote = ctx.remote;
          if (!runtime.remote || !runtime.remote.workspaceFiles) {
            runtime.probe.error = 'remote 已注入但 workspaceFiles 不可用';
          }
        } catch (e) {
          runtime.probe.error = 'inject remote failed: ' + ((e && e.message) || e);
        }

        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register(
            { name: 'conversation.view', id: 'memory-layers', order: 25, label: () => '记忆' },
            Panel,
          ),
        );
      },
    };
  },
});
