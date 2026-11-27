// dsh-memory-layers · 客户端面板（DeepSeek Harness Web GUI）
//
// 挂到 conversation.view 的「记忆」页签，与「上下文」「轨迹」并排。
//
// 设计取向（2026-11-27 定）：**好看优先于能操作**。
//   - L1 是唯一的「一眼要看到」的东西，给它整块空间 + 预算条。
//   - L0/L2/L3 只显示体量，不显示正文——十几万字没人看，堆在页面上只是噪音。
//   - 真正的操作都交给对话（「记一条…」「做下梦」），页面不复刻一套编辑 UI。
//
// 数据通道：remote.workspaceFiles.read（官方只读通道）。
// 客户端没有写通道（能力集构建时固定，第三方注册不了 Remote），
// 所以这里永远只读，不做假的「保存」按钮。
// [dsh-managed] 2026-11-27

window.__ModuleLoader__.load({
  id: '@steve/dsh-memory-layers',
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
      const t = new Date(dateStr + 'T00:00:00');
      if (isNaN(t.getTime())) return null;
      return Math.floor((Date.now() - t.getTime()) / 86400000);
    }

    async function readOne(wf, sid, file) {
      try {
        // workspaceFiles 的每个方法返回 Result 包装：{ ok: true, value } / { ok: false, error }
        const st = await wf.stat(sid, file, undefined);
        const stv = st && st.ok ? st.value : null;
        const pg = await wf.read(sid, file, { offset: 1, limit: 600 }, undefined);
        const pgv = pg && pg.ok ? pg.value : null;
        if (!stv || !pgv) {
          runtime.probe.error =
            (st && st.error && st.error.message) || (pg && pg.error && pg.error.message) || 'unknown';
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

    // ── 样式 ──────────────────────────────────────────────────────
    const C = {
      bg: 'var(--dsw-alias-bg-layer-1)',
      bgSoft: 'var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1))',
      line: 'var(--dsw-alias-border-l2)',
      fg: 'var(--dsw-alias-label-primary)',
      fg2: 'var(--dsw-alias-label-secondary)',
      fg3: 'var(--dsw-alias-label-tertiary)',
      brand: 'var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d6bfe))',
      err: 'var(--dsw-alias-state-error-primary,#e5484d)',
      mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
    };

    function Stat(label, value, accent) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
        h('div', { style: { fontSize: 10.5, color: C.fg3, letterSpacing: '.02em' } }, label),
        h('div', { style: { fontSize: 13, fontWeight: 600, color: accent || C.fg, fontVariantNumeric: 'tabular-nums' } }, value),
      );
    }

    function Panel(props) {
      const [rows, setRows] = React.useState([]);
      const [note, setNote] = React.useState('读取中…');
      const [tips, setTips] = React.useState({ buffer: null, dreamDays: null });
      const [active, setActive] = React.useState('l1');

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

        Promise.all([
          Promise.all(LAYERS.map((l) => readOne(wf, sid, l.file).then((r) => ({ ...l, ...r })))),
          readOne(wf, sid, 'memory/temp_new_memory.log'),
          readOne(wf, sid, 'memory/.last-dream'),
        ])
          .then(([layerRows, buf, dream]) => {
            if (!alive) return;
            setRows(layerRows);
            setNote('');
            const bufLines = (buf.text || '').split(/\r?\n/).filter((x) => x.trim()).length;
            const last = (dream.text || '').trim();
            setTips({
              buffer: buf.missing ? null : bufLines,
              dreamDays: last ? daysSince(last) : null,
            });
          })
          .catch((e) => {
            if (alive) setNote(String((e && e.message) || e));
          });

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

      const shell = {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden',
        padding: '14px 16px 12px', gap: 12, boxSizing: 'border-box',
        color: C.fg, fontSize: 13,
      };

      // ── 顶栏 ──
      const header = h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' } },
        h('div', { style: { fontSize: 15, fontWeight: 700, letterSpacing: '.01em' } }, '记忆'),
        Stat('总体量', fmtBytes(total)),
        Stat('缓冲', tips.buffer === null ? '—' : tips.buffer + ' / ' + BUFFER_LIMIT, bufFull ? C.err : null),
        Stat(
          '上次做梦',
          tips.dreamDays === null ? '还没做过' : tips.dreamDays === 0 ? '今天' : tips.dreamDays + ' 天前',
          dreamDue ? C.err : null,
        ),
        (dreamDue || bufFull) &&
          h(
            'div',
            {
              style: {
                marginLeft: 'auto', fontSize: 11.5, padding: '3px 9px', borderRadius: 999,
                background: 'color-mix(in srgb,' + C.err + ' 14%,transparent)',
                color: C.err, border: '1px solid color-mix(in srgb,' + C.err + ' 30%,transparent)',
              },
            },
            bufFull ? '缓冲满了，该做梦' : '有 ' + tips.dreamDays + ' 天没整理',
          ),
      );

      // ── 大卡：显示当前选中的层（默认 L1）──
      const cur = byKey[active] || byKey.l1 || null;
      const curIsL1 = active === 'l1';
      const curLines = cur && cur.text ? cur.text.split(/\r?\n/).length : 0;
      const curMeta = curIsL1
        ? (l1 && typeof l1.bytes === 'number' ? l1.bytes : '—') + ' / ' + L1_LIMIT + ' B'
        : curLines + ' 行';

      const bigCard = h(
        'div',
        {
          style: {
            display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 0',
            border: '1px solid ' + (curIsL1 && l1Over ? C.err : C.line), borderRadius: 14,
            background: C.bg, overflow: 'hidden',
            boxShadow: '0 1px 2px rgba(0,0,0,.04),0 8px 24px -12px rgba(0,0,0,.18)',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex', alignItems: 'center', gap: 12, padding: '11px 16px',
              borderBottom: '1px solid ' + C.line, background: C.bgSoft,
            },
          },
          h('span', { style: { fontSize: 12.5, fontWeight: 700, letterSpacing: '.04em', color: C.brand } }, (cur && cur.name) || 'L1'),
          h('span', { style: { fontSize: 13, fontWeight: 600 } }, (cur && cur.title) || '常驻'),
          h('span', { style: { fontSize: 11.5, color: C.fg3 } }, curIsL1 ? '每轮都进上下文 · 改它要人点头' : (cur && cur.hint) || ''),
          h(
            'div',
            { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 } },
            curIsL1
              ? h(
                  'div',
                  {
                    style: {
                      width: 96, height: 5, borderRadius: 3, overflow: 'hidden',
                      background: 'color-mix(in srgb,' + C.fg3 + ' 22%,transparent)',
                    },
                  },
                  h('div', {
                    style: {
                      width: l1Pct + '%', height: '100%',
                      background: l1Over ? C.err : C.brand, transition: 'width .3s ease',
                    },
                  }),
                )
              : null,
            h(
              'span',
              { style: { fontSize: 11.5, color: curIsL1 && l1Over ? C.err : C.fg2, fontVariantNumeric: 'tabular-nums' } },
              curMeta,
            ),
            curIsL1
              ? null
              : h(
                  'span',
                  {
                    onClick: () => setActive('l1'),
                    style: { cursor: 'pointer', fontSize: 11.5, color: C.brand, textDecoration: 'underline' },
                  },
                  '回到 L1',
                ),
          ),
        ),
        h(
          'div',
          {
            style: {
              flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '14px 18px 18px',
              fontFamily: C.mono, fontSize: 12.5, lineHeight: 1.75,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            },
          },
          note || !cur
            ? note || '…'
            : cur.missing
              ? '这一层还没生成。对我说「初始化记忆」，我会跑 memory_init。'
              : cur.text || '(空)',
        ),
      );

      // ── 底层小卡（只给体量，不给正文）──
      const minors = ['l0', 'l2', 'l3'].map((k) => {
        const r = byKey[k];
        if (!r) {
          return h('div', { key: k, style: { border: '1px solid ' + C.line, borderRadius: 12, padding: '10px 13px', background: C.bg } },
            h('div', { style: { fontSize: 12, color: C.fg2 } }, k.toUpperCase()),
            h('div', { style: { fontSize: 16, fontWeight: 700, marginTop: 3 } }, '…'));
        }
        return h(
          'div',
          {
            key: k,
            title: '点一下看内容 · ' + r.file,
            onClick: () => setActive(active === k ? 'l1' : k),
            style: {
              border: '1px solid ' + (active === k ? C.brand : C.line), borderRadius: 12, padding: '10px 13px',
              background: active === k ? 'color-mix(in srgb,' + C.brand + ' 8%,' + C.bg + ')' : C.bg,
              display: 'flex', flexDirection: 'column', gap: 2, cursor: 'pointer',
              transition: 'border-color .15s ease,background .15s ease',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', gap: 7 } },
            h('span', { style: { fontSize: 11, fontWeight: 700, color: C.fg3, letterSpacing: '.06em' } }, r.name),
            h('span', { style: { fontSize: 12, color: r.key === 'l0' ? C.brand : C.fg2 } }, r.title),
            h('span', { style: { fontSize: 10.5, color: C.fg3, marginLeft: 'auto' } }, r.hint),
          ),
          h(
            'div',
            { style: { fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums', lineHeight: 1.25 } },
            r.missing ? '未建' : fmtBytes(r.bytes),
          ),
          h(
            'div',
            { style: { fontSize: 11, color: C.fg3 } },
            r.missing
              ? '这一层还没生成'
              : r.key === 'l0'
                ? (r.text || '').split(/\r?\n/).filter((x) => /^\s*-/.test(x)).length + ' 条'
                : r.key === 'l2'
                  ? '问起具体事才整读'
                  : '按关键词检索',
          ),
        );
      });

      const minorGrid = h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 10, flex: '0 0 auto' } },
        minors,
      );

      // ── 底栏 ──
      const footer = h(
        'div',
        {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            fontSize: 11.5, color: C.fg3, flex: '0 0 auto',
          },
        },
        h('span', null, '这个页签只读。'),
        h('span', { style: { color: C.fg2 } }, '要改：'),
        h('span', null, '对我说「记一条 …」'),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', null, '「做下梦」'),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', null, '「查一下 …」'),
        h('span', { style: { opacity: 0.5 } }, '·'),
        h('span', null, 'L1 改坏了就说「把 L1 修回来」'),
        runtime.probe.error &&
          h('span', { style: { marginLeft: 'auto', color: C.err, fontSize: 10.5 } }, '诊断: ' + runtime.probe.error),
      );

      return h('div', { style: shell }, header, bigCard, minorGrid, footer);
    }

    return {
      name: '@steve/dsh-memory-layers',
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
