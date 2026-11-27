// dsh-mem5 · 客户端面板（DeepSeek Harness Web GUI）
//
// 挂到 conversation.view 的「记忆」页签，与「上下文」「轨迹」并排。
// 数据通道：remote.workspaceFiles.read（官方只读通道，可读工作区任意文本文件）。
// 写操作走对话里的工具调用或命令行，客户端没有写通道。
//
// 版式沿用第一版（四张一层一卡 + 等宽正文），只把「提示」加回来：
//   - 每张卡下面一行摘要：这层里面有什么，扫一眼就知道
//   - 顶行右侧一行状态：缓冲几条、上次做梦多久前，超阈值变红
// 不做假的编辑按钮，永远只读。
// [dsh-managed] 2026-11-27

window.__ModuleLoader__.load({
  // 这个 id 必须和安装时的 bundle id 一致（profile 里依赖条目的名字），
  // 改包名时要一起改，否则页签整个不出现。
  id: 'dsh-mem5',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const LAYERS = [
      { key: 'l0', file: 'memory/L0_RECENT.md', name: 'L0 便利贴', hint: '当天要用的事，不进检索' },
      { key: 'l1', file: 'memory/L1_CORE_MEMORY.md', name: 'L1 常驻', hint: '每轮注入，≤1800 字节' },
      { key: 'l2', file: 'memory/L2_KNOWLEDGE.md', name: 'L2 知识', hint: '按需查，不注入' },
      { key: 'l3', file: 'memory/L3_ARCHIVE_MEMORY.md', name: 'L3 归档', hint: '提炼库，grep 用' },
    ];
    const L1_LIMIT = 1800;
    const BUFFER_LIMIT = 20;
    const DREAM_EVERY_DAYS = 7;

    const runtime = {
      remote: null,
      probe: { propsKeys: [], sessionId: '', error: '' },
    };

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
        runtime.probe.error = String(e && e.message ? e.message : e);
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
        // workspaceFiles 的每个方法返回 Result 包装：{ ok: true, value } 或 { ok: false, error }
        const st = await wf.stat(sid, file, undefined);
        const stv = st && st.ok ? st.value : null;
        const pg = await wf.read(sid, file, { offset: 1, limit: 400 }, undefined);
        const pgv = pg && pg.ok ? pg.value : null;
        if (!stv || !pgv) {
          runtime.probe.error =
            (st && st.error && st.error.message) || (pg && pg.error && pg.error.message) || 'unknown';
        }
        return {
          bytes: stv && typeof stv.bytes === 'number' ? stv.bytes : null,
          text: (pgv && pgv.text) || '',
          missing: !!(st && st.ok === false && /not-found|ENOENT|does not exist/i.test(String((st.error && st.error.message) || ''))),
        };
      } catch (e) {
        runtime.probe.error = String(e && e.message ? e.message : e);
        return { bytes: null, text: '', missing: true };
      }
    }

    // 每层「里面有什么」的一行摘要
    function digest(r) {
      if (!r || r.missing) return '这一层还没建';
      const lines = (r.text || '').split(/\r?\n/);
      if (r.key === 'l0') {
        const items = lines.filter((x) => /^\s*[-*]\s+/.test(x)).map((x) => x.replace(/^\s*[-*]\s+/, '').trim());
        if (!items.length) return '今天还没记东西';
        return items.length + ' 条：' + items.slice(0, 2).map((s) => s.slice(0, 14)).join(' · ');
      }
      if (r.key === 'l1') {
        const n = lines.filter((x) => /^\s*[-*]\s+/.test(x)).length;
        return n ? n + ' 条规矩' : '还没写规矩';
      }
      if (r.key === 'l2') {
        const secs = lines.filter((x) => /^##\s+/.test(x)).map((x) => x.replace(/^##\s+/, '').trim());
        const facts = lines.filter((x) => /^\s*[-*]\s+/.test(x)).length;
        if (!secs.length) return '还没有条目';
        return facts + ' 条 · ' + secs.slice(0, 2).join(' / ');
      }
      const heads = lines.filter((x) => /^#{2,3}\s+/.test(x)).map((x) => x.replace(/^#{2,3}\s+/, '').trim());
      const facts = lines.filter((x) => /^\s*[-*]\s+/.test(x)).length;
      if (!heads.length) return '还没有归档';
      return facts + ' 条 · 最近：' + heads.slice(-1)[0].slice(0, 18);
    }

    function Panel(props) {
      const [rows, setRows] = React.useState([]);
      const [active, setActive] = React.useState('l1');
      const [note, setNote] = React.useState('读取中…');
      const [tips, setTips] = React.useState({ buffer: null, dreamDays: null });

      React.useEffect(() => {
        let alive = true;
        const sid = pickSessionId(props);
        runtime.probe.sessionId = sid;
        try {
          runtime.probe.propsKeys = Object.keys(props || {});
        } catch (e) {
          runtime.probe.propsKeys = ['unreadable'];
        }

        const wf = runtime.remote && runtime.remote.workspaceFiles;
        if (!wf || !sid) {
          setNote(!wf ? '客户端未拿到 workspaceFiles 通道' : '没有会话 id，无法定位工作区');
          setRows(LAYERS.map((l) => ({ ...l, bytes: null, text: '', missing: true })));
          return () => { alive = false; };
        }

        Promise.all([
          Promise.all(LAYERS.map((l) => readOne(wf, sid, l.file).then((r) => Object.assign({}, l, r)))),
          readOne(wf, sid, 'memory/temp_new_memory.log'),
          readOne(wf, sid, 'memory/.last-dream'),
        ])
          .then(([layerRows, buf, dream]) => {
            if (!alive) return;
            setRows(layerRows);
            setNote('');
            const bufLines = (buf.text || '').split(/\r?\n/).filter((x) => x.trim()).length;
            const last = (dream.text || '').trim();
            setTips({ buffer: buf.missing ? null : bufLines, dreamDays: last ? daysSince(last) : null });
          })
          .catch((e) => {
            if (alive) setNote(String(e && e.message ? e.message : e));
          });

        return () => { alive = false; };
      }, []);

      const cur = rows.find((r) => r.key === active) || rows[0];
      const l1 = rows.find((r) => r.key === 'l1');
      const l1Over = !!(l1 && typeof l1.bytes === 'number' && l1.bytes > L1_LIMIT);
      const dreamDue = tips.dreamDays !== null && tips.dreamDays >= DREAM_EVERY_DAYS;
      const bufFull = tips.buffer !== null && tips.buffer >= BUFFER_LIMIT;

      const shell = {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0,
        fontSize: 13, color: 'var(--dsw-alias-label-primary)',
      };

      const cards = {
        display: 'grid', gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
        gap: 10, padding: '14px 18px 0',
      };

      const cardBase = {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '9px 11px',
        cursor: 'pointer', background: 'var(--dsw-alias-bg-layer-1)',
        display: 'flex', flexDirection: 'column', gap: 2,
      };

      const bodyBox = {
        flex: 'auto', minHeight: 0, overflow: 'auto', margin: '12px 18px 18px',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10,
        background: 'var(--dsw-alias-bg-layer-1)', padding: '12px 14px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12,
        lineHeight: 1.65, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      };

      // ── 顶行：缓冲/做梦的提示，超阈值才红 ──
      const tipsBits = [];
      if (tips.buffer !== null) {
        tipsBits.push(
          h('span', { key: 'buf', style: { color: bufFull ? 'var(--dsw-alias-state-error-primary)' : undefined } },
            '缓冲 ' + tips.buffer + ' / ' + BUFFER_LIMIT + ' 条'),
        );
      }
      if (tips.dreamDays !== null) {
        tipsBits.push(
          h('span', { key: 'dream', style: { color: dreamDue ? 'var(--dsw-alias-state-error-primary)' : undefined } },
            tips.dreamDays === 0 ? '今天做过梦' : '上次做梦 ' + tips.dreamDays + ' 天前'),
        );
      }
      const tipsRow = tipsBits.length
        ? h('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: 10, padding: '10px 18px 0',
              fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)',
            },
          },
            tipsBits[0],
            h('span', { style: { opacity: 0.4 } }, '·'),
            tipsBits[1],
            (bufFull || dreamDue) &&
              h('span', {
                style: {
                  marginLeft: 'auto', fontSize: 11, padding: '2px 9px', borderRadius: 999,
                  border: '1px solid var(--dsw-alias-state-error-primary)',
                  color: 'var(--dsw-alias-state-error-primary)',
                },
              }, bufFull ? '缓冲满了，该做梦' : '有 ' + tips.dreamDays + ' 天没整理'),
          )
        : null;

      return h('div', { style: shell },
        tipsRow,
        h('div', { style: cards },
          rows.length === 0
            ? LAYERS.map((l) => h('div', { key: l.key, style: cardBase },
                h('div', { style: { fontWeight: 600 } }, l.name),
                h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 } }, '…')))
            : rows.map((r) => {
                const on = r.key === active;
                const over = r.key === 'l1' && typeof r.bytes === 'number' && r.bytes > L1_LIMIT;
                return h('div', {
                  key: r.key,
                  style: Object.assign({}, cardBase, {
                    borderColor: on ? 'var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))' : undefined,
                  }),
                  onClick: () => setActive(r.key),
                },
                  h('div', { style: { fontWeight: 600 } }, r.name),
                  h('div', {
                    style: {
                      fontSize: 18, fontWeight: 700, marginTop: 2,
                      color: over ? 'var(--dsw-alias-state-error-primary)' : undefined,
                    },
                  }, r.missing ? '未建' : fmtBytes(r.bytes)),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, marginTop: 2 } },
                    r.key === 'l1'
                      ? ('预算 ' + L1_LIMIT + ' B' + (over ? ' · 超了' : ''))
                      : r.hint),
                  h('div', {
                    style: {
                      color: 'var(--dsw-alias-label-tertiary)', fontSize: 10.5, marginTop: 3,
                      lineHeight: 1.45, minHeight: 15,
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    },
                  }, digest(r)),
                );
              }),
        ),
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '8px 18px 0',
            color: 'var(--dsw-alias-label-secondary)', fontSize: 11.5,
          },
        },
          note || (cur ? (cur.file + (cur.bytes != null ? ' · ' + fmtBytes(cur.bytes) : '')) : ''),
          runtime.probe.error
            ? h('span', { style: { marginLeft: 'auto', color: 'var(--dsw-alias-state-error-primary)', fontSize: 10.5 } },
                '诊断: ' + runtime.probe.error)
            : null,
        ),
        h('div', { style: bodyBox },
          cur
            ? (cur.missing ? '这一层还没建。用 memory_init 建骨架。' : (cur.text || '(空)'))
            : '…',
        ),
        h('div', { style: { padding: '0 18px 12px', color: 'var(--dsw-alias-label-tertiary)', fontSize: 11 } },
          '这是只读视图。要改内容：对我说「记一条…」或「做下梦」，也可以输入 /memory。',
        ),
      );
    }

    return {
      name: 'dsh-mem5',
      // remote 必须声明在模块级 inject 里：DSH 的 service 访问器在未声明时会抛
      // "cannot get property ... without inject"，声明后 ctx.remote 才可用。
      inject: ['slots', 'remote', 'remote.workspaceFiles'],
      apply(ctx) {
        // remote.workspaceFiles 是客户端唯一可用的只读文件通道
        try {
          runtime.remote = ctx.remote;
          if (!runtime.remote || !runtime.remote.workspaceFiles) {
            runtime.probe.error = 'remote 已注入但 workspaceFiles 不可用';
          }
        } catch (e) {
          runtime.probe.error = 'inject remote failed: ' + (e && e.message ? e.message : e);
        }

        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register(
            {
              name: 'conversation.view',
              id: 'memory-layers',
              order: 25,
              label: () => '记忆',
            },
            Panel,
          ),
        );
      },
    };
  },
});
