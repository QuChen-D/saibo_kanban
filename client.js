window.__ModuleLoader__.load({
  id: 'saibo-kanban',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useMemo, useCallback, useRef } = React;

    const KINDS = [
      { id: 'task', label: '任务' },
      { id: 'decision', label: '决策' },
      { id: 'pitfall', label: '踩坑' },
      { id: 'design', label: '设计' }
    ];
    const STATUSES = [
      { id: 'backlog', label: '搁置' },
      { id: 'todo', label: '待办' },
      { id: 'in_progress', label: '进行中' },
      { id: 'in_review', label: '待验收' },
      { id: 'done', label: '已完成' },
      { id: 'blocked', label: '受阻' }
    ];
    /** 流转区只有活卡：backlog 在搁架、done 回盒，都不占列。 */
    const FLOW_COLS = ['todo', 'in_progress', 'in_review', 'blocked'];
    const kindLabel = id => (KINDS.find(k => k.id === id) || { label: id }).label;
    const statusLabel = id => (STATUSES.find(s => s.id === id) || { label: id }).label;
    const MS_DOT = {
      '在推进': '#2563eb', '待动手': '#64748b', '搁置': '#9aa1ad',
      '卡住': '#dc2626', '完结': '#16a34a'
    };

    /** 列表只显示正文第一行（结论）；全文靠详情。 */
    function displayContent(body) {
      if (!body) return '—';
      const lines = String(body).split('\n').map(s => s.trim()).filter(Boolean);
      return lines[0] || '—';
    }

    function toBase64(buf) {
      const bytes = new Uint8Array(buf);
      let s = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(s);
    }

    function hhmm(iso) {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const p = v => String(v).padStart(2, '0');
      return p(d.getHours()) + ':' + p(d.getMinutes());
    }

    function dayStamp(iso) {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const p = v => String(v).padStart(2, '0');
      return d.getMonth() + 1 + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    async function api(method, args) {
      const res = await fetch('/saibo-kanban/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, args: args || {} })
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '请求失败');
      return data.result;
    }

    const CSS = `
      .sk { display:flex; flex-direction:column; height:100%; min-height:0; background:var(--dsw-alias-bg-base,#f6f7f9); color:var(--dsw-alias-label-primary,#17181a); font-size:13.5px; }
      .sk * { box-sizing:border-box; }
      .sk-head { display:flex; align-items:center; gap:12px; padding:12px 18px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); flex:none; }
      .sk-title { font-weight:650; font-size:15px; }
      .sk-search { margin-left:auto; width:min(280px,30vw); padding:6px 10px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:8px; background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; font:inherit; outline:none; }
      .sk-search:focus { border-color:var(--dsw-alias-brand-primary,#2563eb); }
      .sk-btn { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; border-radius:7px; padding:5px 11px; font:inherit; font-size:12.5px; font-weight:550; cursor:pointer; }
      .sk-btn:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); }
      .sk-btn.primary { background:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .sk-btn.danger { color:var(--dsw-alias-state-error-primary,#dc2626); }
      .sk-body { flex:1; min-height:0; overflow:auto; padding:14px 18px 40px; }
      .sk-quick { display:flex; gap:8px; align-items:center; margin-bottom:12px; background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:10px; padding:8px 12px; }
      .sk-quick input { flex:1; border:0; outline:none; background:transparent; color:inherit; font:inherit; padding:4px; }
      .sk-quick .sk-k { color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; }
      .sk-counter { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); border-radius:999px; padding:4px 12px; font-size:12px; font-weight:550; color:var(--dsw-alias-label-secondary,#6b7280); cursor:pointer; }
      .sk-counter:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); color:var(--dsw-alias-label-primary,#17181a); }
      .sk-counter b { color:var(--dsw-alias-brand-primary,#2563eb); }
      .sk-lane { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:12px; background:var(--dsw-alias-bg-layer-1,#fff); margin-bottom:14px; overflow:hidden; }
      .sk-lane-head { display:flex; align-items:center; gap:10px; padding:9px 14px; background:var(--dsw-alias-bg-layer-2,#f7f8fa); border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .sk-lane-name { font-weight:650; font-size:13px; }
      .sk-lane-stats { font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-rack { border-bottom:1px dashed var(--dsw-alias-border-l1,#e6e7eb); }
      .sk-rack-bar { display:flex; align-items:center; gap:8px; padding:6px 14px; font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280); cursor:pointer; user-select:none; }
      .sk-rack-bar:hover { background:var(--dsw-alias-bg-layer-2,#fbfbfc); }
      .sk-rack-list { padding:4px 14px 10px; display:flex; flex-wrap:wrap; gap:6px; }
      .sk-rack-card { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:8px; padding:5px 9px; font-size:12px; background:var(--dsw-alias-bg-layer-2,#fafbfc); color:var(--dsw-alias-label-secondary,#4b5563); cursor:pointer; max-width:280px; }
      .sk-rack-card:hover { border-color:var(--dsw-alias-brand-primary,#2563eb); }
      .sk-rack-card .m { font-size:10.5px; color:var(--dsw-alias-label-tertiary,#9aa1ad); margin-top:2px; }
      .sk-board { display:grid; grid-template-columns:repeat(4,minmax(160px,1fr)); gap:10px; align-items:start; padding:10px 12px 12px; }
      .sk-col { background:var(--dsw-alias-bg-layer-2,#f3f4f6); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:10px; min-height:90px; }
      .sk-col-head { display:flex; align-items:center; gap:6px; padding:8px 11px; font-weight:600; font-size:12.5px; color:var(--dsw-alias-label-secondary,#6b7280); border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .sk-col-body { padding:7px; display:flex; flex-direction:column; gap:7px; min-height:56px; }
      .sk-col.over { outline:2px dashed var(--dsw-alias-brand-primary,#2563eb); outline-offset:-3px; }
      .sk-card { background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:9px; padding:8px 10px; cursor:grab; position:relative; }
      .sk-card .t { font-weight:550; line-height:1.4; font-size:13px; }
      .sk-card .m { margin-top:5px; display:flex; gap:6px; color:var(--dsw-alias-label-secondary,#6b7280); font-size:11.5px; flex-wrap:wrap; }
      .sk-card-body { margin-top:4px; font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; line-height:1.5; }
      .sk-tag { font-size:10.5px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:999px; padding:0 6px; color:var(--dsw-alias-label-tertiary,#9aa1ad); }
      .sk-drawer { position:absolute; top:0; right:0; bottom:0; width:min(460px,92%); background:var(--dsw-alias-bg-layer-1,#fff); border-left:1px solid var(--dsw-alias-border-l1,#e6e7eb); box-shadow:-8px 0 24px rgba(16,24,40,.08); display:flex; flex-direction:column; z-index:5; }
      .sk-drawer-head { display:flex; align-items:center; gap:8px; padding:12px 14px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .sk-drawer-body { flex:1; overflow:auto; padding:14px; display:flex; flex-direction:column; gap:12px; }
      .sk-field { display:flex; flex-direction:column; gap:4px; }
      .sk-field label { font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-field input, .sk-field select, .sk-field textarea { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; padding:6px 8px; background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; font:inherit; outline:none; width:100%; }
      .sk-field textarea { min-height:90px; resize:vertical; }
      .sk-hist { border-top:1px solid var(--dsw-alias-border-l1,#e6e7eb); padding-top:8px; }
      .sk-hist h4 { margin:0 0 6px; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); font-weight:600; }
      .sk-h { display:flex; gap:8px; align-items:baseline; padding:6px 0; border-bottom:1px dashed var(--dsw-alias-border-l1,#f0f1f4); font-size:12px; }
      .sk-h .by { font-weight:600; }
      .sk-h .chg { color:var(--dsw-alias-label-secondary,#6b7280); flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sk-toast { position:absolute; left:50%; bottom:18px; transform:translateX(-50%); background:var(--dsw-alias-label-primary,#17181a); color:var(--dsw-alias-bg-base,#fff); padding:8px 14px; border-radius:9px; font-size:12.5px; z-index:9; }
      .sk-empty { padding:40px; text-align:center; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-modal { position:absolute; inset:0; background:rgba(15,18,25,.35); display:flex; align-items:center; justify-content:center; z-index:8; }
      .sk-dialog { width:min(520px,92%); background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:12px; box-shadow:0 18px 48px rgba(16,24,40,.22); padding:16px; display:flex; flex-direction:column; gap:10px; max-height:80%; overflow:auto; }
      .sk-dialog h3 { margin:0; font-size:15px; }
      .sk-dialog .hint { color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; line-height:1.6; }
      .sk-dialog .row { display:flex; gap:8px; justify-content:flex-end; }
      .sk-kv { display:flex; gap:12px; flex-wrap:wrap; font-size:12.5px; }
      .sk-kv b { font-weight:650; }
      .sk-sel { border:1px solid transparent; background:transparent; color:inherit; font:inherit; font-size:12px; border-radius:6px; padding:3px 4px; cursor:pointer; max-width:110px; }
      .sk-sel:hover { border-color:var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); }
      .sk-body-text { white-space:pre-wrap; max-height:240px; overflow:auto; background:var(--dsw-alias-bg-layer-2,#f7f8fa); border:1px dashed var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; padding:7px 10px; font-size:12.5px; line-height:1.55; cursor:pointer; }
      .sk-done-row { display:flex; gap:10px; align-items:baseline; padding:7px 4px; border-bottom:1px dashed var(--dsw-alias-border-l1,#f0f1f4); font-size:12.5px; }
      .sk-done-row .t { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:550; }
      .sk-done-row .m { font-size:11px; color:var(--dsw-alias-label-tertiary,#9aa1ad); flex:none; }
    `;

    function Panel() {
      const [data, setData] = useState(null);
      const [query, setQuery] = useState('');
      const [error, setError] = useState('');
      const [detail, setDetail] = useState(null);
      const [bodyEditing, setBodyEditing] = useState(false);
      const [overCol, setOverCol] = useState(null);
      const [toast, setToast] = useState('');
      const [busy, setBusy] = useState(false);
      const [imp, setImp] = useState(null);
      const [impBusy, setImpBusy] = useState(false);
      const [del, setDel] = useState(null);
      const [rackOpen, setRackOpen] = useState(() => new Set());
      const [doneOpen, setDoneOpen] = useState(false);
      const fileRef = useRef(null);
      const toastTimer = useRef(null);

      const say = useCallback(msg => {
        setToast(msg);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 2600);
      }, []);

      const load = useCallback(async () => {
        try {
          const r = await api('board');
          setData(r);
          setError('');
        } catch (e) { setError(e.message); }
      }, []);

      useEffect(() => { load(); }, [load]);

      useEffect(() => {
        const onFocus = () => { load(); };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
      }, [load]);

      const run = useCallback(async (fn, ok) => {
        setBusy(true);
        try { await fn(); await load(); if (ok) say(ok); }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
      }, [load, say]);

      const items = data && Array.isArray(data.items) ? data.items : [];
      const workspaces = data && Array.isArray(data.workspaces) ? data.workspaces : [];
      const stats = data && data.stats ? data.stats : { doneToday: 0, doneTotal: 0 };
      const doneRecent = data && Array.isArray(data.doneRecent) ? data.doneRecent : [];

      const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return items;
        return items.filter(i =>
          (i.title + ' ' + (i.scope || '') + ' ' + i.id + ' ' + (i.body || '')).toLowerCase().includes(q));
      }, [items, query]);

      const lanes = useMemo(() => {
        const wsIds = new Set(workspaces.map(w => w.id));
        const byLane = new Map();
        for (const item of visible) {
          const lane = item.lane && wsIds.has(item.lane) ? item.lane : '';
          if (!byLane.has(lane)) byLane.set(lane, []);
          byLane.get(lane).push(item);
        }
        const out = [];
        for (const ws of workspaces) {
          const list = byLane.get(ws.id);
          if (list && list.length) out.push({ id: ws.id, title: ws.title, items: list });
          byLane.delete(ws.id);
        }
        const orphan = [...byLane.values()].flat();
        if (orphan.length) out.push({ id: '', title: '未挂工作区', items: orphan });
        return out;
      }, [visible, workspaces]);

      const openDetail = useCallback(async id => {
        setBodyEditing(false);
        try { setDetail(await api('get', { id })); }
        catch (e) { setError(e.message); }
      }, []);

      const update = useCallback((id, rev, patch) => run(
        () => api('update', { id, expectedRev: rev, patch }),
        '已保存'
      ), [run]);

      const create = useCallback(title => {
        const t = title.trim();
        if (!t) return;
        run(() => api('create', { title: t, status: 'todo' }), '已新建');
      }, [run]);

      const setStatus = useCallback((item, status) => {
        if (item.status === status) return;
        update(item.id, item.rev, { status });
      }, [update]);

      const toggleRack = useCallback(laneId => setRackOpen(prev => {
        const next = new Set(prev);
        if (next.has(laneId)) next.delete(laneId); else next.add(laneId);
        return next;
      }), []);

      const cardView = item => h('div', {
        key: item.id, className: 'sk-card', draggable: true,
        onDragStart: e => {
          e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, lane: item.lane }));
        },
        onDoubleClick: () => openDetail(item.id),
        onClick: () => openDetail(item.id)
      },
        h('div', { className: 't' }, item.title),
        item.body ? h('div', { className: 'sk-card-body', title: item.body }, displayContent(item.body)) : null,
        h('div', { className: 'm' },
          h('span', null, kindLabel(item.kind)),
          item.scope ? h('span', null, item.scope) : null,
          item.source && item.source.ref && item.source.ref.includes('/')
            ? h('span', { className: 'sk-tag' }, item.source.ref.split('/')[1])
            : null,
          h('span', { style: { marginLeft: 'auto' } }, 'r' + item.rev)
        )
      );

      const laneView = lane => {
        const rack = lane.items.filter(i => i.status === 'backlog');
        const rackShown = rackOpen.has(lane.id);
        return h('div', { key: lane.id || 'orphan', className: 'sk-lane' },
          h('div', { className: 'sk-lane-head' },
            h('span', { className: 'sk-lane-name' }, lane.title),
            h('span', { className: 'sk-lane-stats' },
              FLOW_COLS.map(s => {
                const n = lane.items.filter(i => i.status === s).length;
                return n ? statusLabel(s) + ' ' + n : '';
              }).filter(Boolean).join(' · '))
          ),
          rack.length ? h('div', { className: 'sk-rack' },
            h('div', { className: 'sk-rack-bar', onClick: () => toggleRack(lane.id) },
              h('span', null, rackShown ? '▾' : '▸'),
              h('span', null, '搁架 ' + rack.length + '（低紧急度，先记不催）')
            ),
            rackShown ? h('div', { className: 'sk-rack-list' },
              rack.map(item => h('div', {
                key: item.id, className: 'sk-rack-card',
                onClick: () => openDetail(item.id)
              },
                h('div', null, item.title),
                h('div', { className: 'm' }, '拖进流转区 = 排产；双击看详情')
              ))
            ) : null
          ) : null,
          h('div', { className: 'sk-board' },
            FLOW_COLS.map(s => {
              const list = lane.items.filter(i => i.status === s);
              const colKey = lane.id + ':' + s;
              return h('div', {
                key: s,
                className: 'sk-col' + (overCol === colKey ? ' over' : ''),
                onDragOver: e => { e.preventDefault(); setOverCol(colKey); },
                onDragLeave: () => setOverCol(c => c === colKey ? null : c),
                onDrop: e => {
                  e.preventDefault();
                  setOverCol(null);
                  let payload = null;
                  try { payload = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { /* 外部拖入 */ }
                  const item = items.find(i => i.id === (payload && payload.id));
                  if (!item) return;
                  if (item.lane !== lane.id) { say('卡只在自己这条道里流转'); return; }
                  setStatus(item, s);
                }
              },
                h('div', { className: 'sk-col-head' }, statusLabel(s), h('span', { style: { marginLeft: 'auto' } }, String(list.length))),
                h('div', { className: 'sk-col-body' }, list.map(cardView))
              );
            })
          )
        );
      };

      const head = h('div', { className: 'sk-head' },
        h('span', { className: 'sk-title' }, '看板'),
        h('button', {
          className: 'sk-counter',
          title: '完结的卡回盒不占列；点看最近回盒的',
          onClick: () => setDoneOpen(v => !v)
        },
          '今日成 ', h('b', null, String(stats.doneToday)), ' · 累计 ', h('b', null, String(stats.doneTotal))),
        h('input', {
          className: 'sk-search', placeholder: '搜索标题 / 正文 / 编号',
          value: query, onChange: e => setQuery(e.target.value)
        }),
        h('button', { className: 'sk-btn', onClick: () => fileRef.current && fileRef.current.click() }, '导入 xlsx'),
        h('input', {
          ref: fileRef, type: 'file', accept: '.xlsx', style: { display: 'none' },
          onChange: async e => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (!file) return;
            setImpBusy(true);
            try {
              const buf = await file.arrayBuffer();
              const data = toBase64(buf);
              const r = await api('import.preview', { data });
              setImp({ name: file.name, data, summary: r.summary });
            } catch (err) {
              setImp({ name: file.name, data: null, summary: null, error: err.message });
            } finally { setImpBusy(false); }
          }
        })
      );

      const quick = h('div', { className: 'sk-quick' },
        h('span', { className: 'sk-k' }, '＋'),
        h('input', {
          placeholder: '快加一条（回车进待办）',
          onKeyDown: e => { if (e.key === 'Enter') { create(e.currentTarget.value); e.currentTarget.value = ''; } }
        })
      );

      const scopeOptions = useMemo(() => {
        const set = new Set();
        for (const i of items) if (i.scope) set.add(i.scope);
        return [...set].sort();
      }, [items]);

      const drawer = detail ? h('div', { className: 'sk-drawer' },
        h('div', { className: 'sk-drawer-head' },
          h('span', { style: { fontWeight: 600, flex: 1 } }, '条目详情'),
          h('button', { className: 'sk-btn', onClick: () => setDetail(null) }, '关闭')
        ),
        h('div', { className: 'sk-drawer-body' },
          h('div', { className: 'sk-field' }, h('label', null, '标题'),
            h('input', {
              key: detail.item.id + ':' + detail.item.rev,
              defaultValue: detail.item.title,
              onBlur: e => {
                const v = e.target.value.trim();
                if (v && v !== detail.item.title) update(detail.item.id, detail.item.rev, { title: v });
              }
            })),
          h('div', { className: 'sk-field' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('label', { style: { flex: 1 } }, '内容'),
              h('button', {
                className: 'sk-btn',
                onClick: () => setBodyEditing(value => !value)
              }, bodyEditing ? '完成' : '编辑正文')),
            bodyEditing
              ? h('textarea', {
                key: detail.item.id + ':' + detail.item.rev + ':body',
                rows: 4,
                defaultValue: detail.item.body || '',
                onBlur: e => {
                  const value = e.target.value.trim();
                  if (value !== (detail.item.body || '')) update(detail.item.id, detail.item.rev, { body: value });
                }
              })
              : h('div', {
                className: 'sk-body-text',
                onClick: () => setBodyEditing(true)
              }, detail.item.body || '（空，点一下写点东西）')),
          detail.item.source && detail.item.source.ref ? h('div', { className: 'sk-field' },
            h('label', null, '挂在事目上'),
            h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#6b7280)' } }, detail.item.source.ref)
          ) : null,
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('select', {
              className: 'sk-sel', value: detail.item.status,
              onChange: e => setStatus(detail.item, e.target.value)
            }, STATUSES.map(s => h('option', { key: s.id, value: s.id },
              s.id === 'done' ? '已完成（回盒出板）' : s.label))),
            h('select', {
              className: 'sk-sel', value: detail.item.kind,
              onChange: e => update(detail.item.id, detail.item.rev, { kind: e.target.value })
            }, KINDS.map(k => h('option', { key: k.id, value: k.id }, k.label))),
            h('select', {
              className: 'sk-sel', value: detail.item.scope || '',
              onChange: e => update(detail.item.id, detail.item.rev, { scope: e.target.value })
            }, h('option', { value: '' }, '未定'), scopeOptions.map(s => h('option', { key: s, value: s }, s)))
          ),
          h('div', { className: 'sk-hist' },
            h('h4', null, '修订历史（点“回滚”回到那一版）'),
            detail.history.slice().reverse().map(ev => h('div', { key: ev.rev, className: 'sk-h' },
              h('span', { className: 'by' }, ev.by === 'human' ? '人' : 'AI'),
              h('span', null, 'r' + ev.rev),
              h('span', { className: 'chg' }, summarize(ev)),
              h('button', {
                className: 'sk-btn',
                onClick: () => api('rollback', { id: detail.item.id, rev: ev.rev })
                  .then(() => api('get', { id: detail.item.id }))
                  .then(d => { setDetail(d); return load(); })
                  .then(() => say('已回滚到 r' + ev.rev))
                  .catch(e => setError(e.message))
              }, '回滚')
            ))
          ),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l1,#e6e7eb)' } },
            h('button', { className: 'sk-btn danger', onClick: () => setDel(detail.item) }, '删除这条'))
        )
      ) : null;

      const deleteDialog = del ? h('div', { className: 'sk-modal' },
        h('div', { className: 'sk-dialog' },
          h('h3', null, '删除这条？'),
          h('div', { className: 'sk-kv' }, h('span', null, del.title)),
          h('div', { className: 'hint' }, '物理删除：这条的所有修订会从 records.jsonl 里一起删掉，不能恢复。只在这条本身搞错了（写错、重复）时用；只是不用了，请改状态或用取代。'),
          h('div', { className: 'row' },
            h('button', { className: 'sk-btn', onClick: () => setDel(null) }, '取消'),
            h('button', {
              className: 'sk-btn danger',
              disabled: busy,
              onClick: async () => {
                const target = del;
                setDel(null);
                if (detail && detail.item.id === target.id) setDetail(null);
                await run(() => api('delete', { id: target.id }), '已删除「' + target.title + '」');
              }
            }, '删除')
          )
        )
      ) : null;

      const doneDialog = doneOpen ? h('div', { className: 'sk-modal', onClick: () => setDoneOpen(false) },
        h('div', { className: 'sk-dialog', onClick: e => e.stopPropagation() },
          h('h3', null, '回盒的卡（最近 20 张）'),
          h('div', { className: 'hint' }, '完结即回盒，不占板面；档案全在卡链和事稿里，这事再活新卡接回原链。'),
          doneRecent.length === 0
            ? h('div', { className: 'hint' }, '还没有回盒的卡。')
            : doneRecent.map(item => h('div', { key: item.id, className: 'sk-done-row' },
              h('span', { className: 't' }, item.title),
              h('span', { className: 'm' }, (item.scope || '') + ' · ' + dayStamp(item.updatedAt))
            )),
          h('div', { className: 'row' },
            h('button', { className: 'sk-btn', onClick: () => setDoneOpen(false) }, '关闭'))
        )
      ) : null;

      const importDialog = imp ? h('div', { className: 'sk-modal' },
        h('div', { className: 'sk-dialog' },
          h('h3', null, '导入 ' + (imp.name || 'xlsx')),
          imp.error ? h('div', { className: 'hint', style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, imp.error) : null,
          imp.summary ? h('div', { className: 'sk-kv' },
            h('span', null, '主表 ', h('b', null, String(imp.summary.main)), ' 条'),
            h('span', null, '滚动项 ', h('b', null, String(imp.summary.rolling)), ' 条（活跃）'),
            h('span', null, '节点说明 ', h('b', null, String(imp.summary.notes)), ' 条')
          ) : h('div', { className: 'hint' }, impBusy ? '解析中…' : ''),
          imp.summary ? h('div', { className: 'hint' },
            Object.entries(imp.summary.byStatus || {}).map(([k, v]) => k + ' ' + v).join(' · ')) : null,
          h('div', { className: 'row' },
            h('button', { className: 'sk-btn', onClick: () => setImp(null) }, '取消'),
            imp.summary ? h('button', {
              className: 'sk-btn primary',
              onClick: async () => {
                setImpBusy(true);
                try {
                  const r = await api('import.apply', { data: imp.data });
                  setImp(null); await load();
                  say('已导入 ' + r.imported + ' 条，跳过重复 ' + r.skipped + ' 条');
                } catch (err) { setError(err.message); }
                finally { setImpBusy(false); }
              }
            }, impBusy ? '导入中…' : '确认导入') : null
          )
        )
      ) : null;

      return h('div', { className: 'sk', style: { position: 'relative' } },
        h('style', null, CSS),
        head,
        h('div', { className: 'sk-body' },
          error ? h('div', { className: 'sk-empty', style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, error) : null,
          quick,
          !data ? h('div', { className: 'sk-empty' }, '读取中…')
            : lanes.length === 0 ? h('div', { className: 'sk-empty' }, '板上还没有活卡。聊起来，事目长出稿卡自然发出来；或在上面快加。')
              : lanes.map(laneView)
        ),
        importDialog,
        deleteDialog,
        doneDialog,
        drawer,
        toast ? h('div', { className: 'sk-toast' }, toast) : null
      );
    }

    function summarize(ev) {
      if (!ev.changes) return '';
      return Object.keys(ev.changes).map(k => {
        const c = ev.changes[k];
        return k + ': ' + String(c.from || '∅') + ' → ' + String(c.to || '∅');
      }).join('；');
    }

    const WS_CSS = `
      .skw-tail { margin:10px 0 2px; font-size:12.5px; }
      .skw-label { font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .skw-grow { flex:1; }
      .skw-switch { width:32px; height:18px; flex:none; padding:0; border-radius:9px; border:1px solid var(--dsw-alias-border-l2,#d4d8e0); background:var(--dsw-alias-bg-layer-2,#eef0f4); cursor:pointer; position:relative; transition:background .15s, border-color .15s; }
      .skw-switch .knob { position:absolute; top:2px; left:2px; width:12px; height:12px; border-radius:50%; background:#fff; box-shadow:0 1px 3px rgba(16,24,40,.28); transition:left .15s; }
      .skw-switch.on { background:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); }
      .skw-switch.on .knob { left:16px; }
      .skw-box { position:relative; margin-top:6px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:11px; background:var(--dsw-alias-bg-layer-1,#fff); overflow:hidden; display:flex; flex-direction:column; }
      .skw-box-bar { display:flex; align-items:center; gap:8px; padding:6px 10px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .skw-hint { font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .skw-icon { border:0; background:transparent; color:var(--dsw-alias-label-secondary,#6b7280); cursor:pointer; font:inherit; font-size:12px; line-height:1; width:22px; height:22px; border-radius:6px; display:inline-flex; align-items:center; justify-content:center; flex:none; }
      .skw-icon:hover { background:var(--dsw-alias-bg-layer-2,#f3f4f6); color:var(--dsw-alias-label-primary,#17181a); }
      .skw-icon.on { background:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skw-body { display:flex; flex-direction:column; max-height:520px; overflow:auto; }
      .skw-pack { padding:7px 12px; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); background:var(--dsw-alias-bg-layer-2,#f7f8fa); border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); line-height:1.6; }
      .skw-pack b { color:var(--dsw-alias-label-primary,#17181a); font-weight:600; }
      .skw-pack .bad { color:var(--dsw-alias-state-error-primary,#dc2626); }
      .skw-matter { border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); padding:10px 12px; }
      .skw-m-head { display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; }
      .skw-m-id { font-family:ui-monospace,Consolas,monospace; font-size:11px; color:var(--dsw-alias-label-tertiary,#9aa1ad); }
      .skw-m-title { font-weight:650; font-size:13px; }
      .skw-pill { display:inline-flex; align-items:center; gap:5px; padding:1px 7px; border-radius:999px; background:var(--dsw-alias-bg-layer-2,#f2f4f8); color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; }
      .skw-pill .d { width:6px; height:6px; border-radius:50%; }
      .skw-m-sum { margin-top:6px; font-size:12.5px; line-height:1.65; color:var(--dsw-alias-label-primary,#17181a); white-space:pre-wrap; }
      .skw-m-task { margin-top:5px; font-size:12px; color:var(--dsw-alias-label-secondary,#4b5563); }
      .skw-m-task b { font-weight:600; color:var(--dsw-alias-brand-primary,#2563eb); }
      .skw-turns { margin-top:6px; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .skw-turns .t-list { margin-top:4px; padding-left:4px; display:flex; flex-direction:column; gap:3px; }
      .skw-turns .t-row { padding-left:8px; border-left:2px solid var(--dsw-alias-border-l2,#d4d8e0); line-height:1.5; }
      .skw-rel { display:inline-flex; align-items:center; gap:4px; font-size:10.5px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:999px; padding:1px 7px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .skw-rel .x { cursor:pointer; color:var(--dsw-alias-label-tertiary,#9aa1ad); }
      .skw-rel .x:hover { color:var(--dsw-alias-state-error-primary,#dc2626); }
      .skw-acts { display:flex; gap:7px; flex-wrap:wrap; margin-top:8px; }
      .skw-b { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; border-radius:7px; padding:3px 10px; font:inherit; font-size:12px; cursor:pointer; }
      .skw-b:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); }
      .skw-b.primary { background:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skw-material { margin-top:8px; border:1px dashed var(--dsw-alias-border-l1,#e6e7eb); border-radius:8px; background:var(--dsw-alias-bg-layer-2,#f7f8fa); padding:8px 10px; max-height:280px; overflow:auto; }
      .skw-material .blk { margin-bottom:8px; font-size:12px; line-height:1.6; white-space:pre-wrap; }
      .skw-material .blk-h { font-family:ui-monospace,Consolas,monospace; font-size:10.5px; color:var(--dsw-alias-label-tertiary,#9aa1ad); margin-bottom:2px; }
      .skw-linkpick { margin-top:8px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:8px; padding:8px 10px; background:var(--dsw-alias-bg-layer-1,#fff); display:flex; flex-direction:column; gap:6px; }
      .skw-linkpick input { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:6px; padding:5px 8px; font:inherit; font-size:12px; outline:none; }
      .skw-cand { display:flex; gap:8px; align-items:baseline; padding:5px 7px; border-radius:6px; cursor:pointer; font-size:12px; }
      .skw-cand:hover { background:var(--dsw-alias-bg-layer-2,#f5f7fb); }
      .skw-cand .ws { color:var(--dsw-alias-label-tertiary,#9aa1ad); font-size:11px; flex:none; }
      .skw-cand .t { font-weight:550; flex:none; }
      .skw-cand .s { color:var(--dsw-alias-label-secondary,#6b7280); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .skw-sect { display:flex; align-items:baseline; gap:8px; margin:10px 12px 0; padding-bottom:4px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); font-size:11px; font-weight:650; color:var(--dsw-alias-label-secondary,#6b7280); }
      .skw-sect-x { margin-left:auto; font-weight:500; }
      .skw-empty { padding:20px 12px; text-align:center; color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; line-height:1.6; white-space:pre-line; }
      .skw-arch { padding:2px 12px 8px; font-size:11.5px; color:var(--dsw-alias-label-tertiary,#9aa1ad); }
    `;

    /** 开关只控制显不显示；默认开，关过一次就记住。 */
    function readOpenPref() {
      try {
        const raw = window.localStorage.getItem('saibo.workspace.open');
        return raw === null ? true : raw === '1';
      } catch { return true; }
    }

    function saveOpenPref(open) {
      try { window.localStorage.setItem('saibo.workspace.open', open ? '1' : '0'); } catch { /* 存不下就算 */ }
    }

    /** 工作区数据所有轮共一份；只有最新一轮负责渲染。 */
    const wsStore = {
      sessionId: '',
      data: null,
      error: '',
      loading: false,
      loadedAt: 0,
      note: '',
      open: true
    };
    const wsListeners = new Set();

    function wsPatch(patch) {
      Object.assign(wsStore, patch);
      for (const listener of Array.from(wsListeners)) listener();
    }

    function useWsStore() {
      const [, bump] = useState(0);
      useEffect(() => {
        const listener = () => bump(value => value + 1);
        wsListeners.add(listener);
        return () => { wsListeners.delete(listener); };
      }, []);
      return wsStore;
    }

    function loadWorkspace(sessionId) {
      if (!sessionId) { wsPatch({ loading: false, error: '还没有打开的会话', data: null }); return; }
      wsPatch({ loading: true, error: '' });
      api('workspace', { sessionId })
        .then(result => wsPatch({ loading: false, data: result, error: '', loadedAt: Date.now() }))
        .catch(error => wsPatch({
          loading: false,
          data: null,
          error: error && error.message ? error.message : '检索失败'
        }));
    }

    /** 每个会话里最大的轮次序号；只有它渲染工作区，翻到旧轮不重复画。 */
    const latestTurn = new Map();
    const turnListeners = new Set();

    function noteTurn(sessionId, seq) {
      if (!sessionId || !Number.isFinite(seq)) return;
      const current = latestTurn.get(sessionId);
      if (current !== undefined && current >= seq) return;
      latestTurn.set(sessionId, seq);
      for (const listener of Array.from(turnListeners)) listener();
    }

    function useLatestTurn(sessionId, seq) {
      const [, bump] = useState(0);
      useEffect(() => {
        const listener = () => bump(value => value + 1);
        turnListeners.add(listener);
        return () => { turnListeners.delete(listener); };
      }, []);
      useEffect(() => { noteTurn(sessionId, seq); }, [sessionId, seq]);
      if (!Number.isFinite(seq)) return true;
      const latest = latestTurn.get(sessionId);
      return latest === undefined || seq >= latest;
    }

    /** 包摘要一句话：监工台最上面那条「机器刚干了什么」。 */
    function packLine(pack) {
      if (!pack) return '';
      const parts = ['最近一包 · ' + (pack.time ? dayStamp(pack.time) : '')];
      if (pack.destroyed) parts.push('收 ' + pack.destroyed + ' 条料');
      if (pack.revised && pack.revised.length) parts.push('改 ' + pack.revised.length + ' 稿');
      if (pack.merged && pack.merged.length) {
        parts.push('并 ' + pack.merged.map(m => m.drop + '→' + m.keep).join('、'));
      }
      if (pack.splits && pack.splits.length) {
        parts.push('拆出 ' + pack.splits.map(s => s.to).join('、'));
      }
      const c = pack.cards || {};
      const cardBits = [
        c.issued ? '发 ' + c.issued : '', c.superseded ? '换 ' + c.superseded : '', c.revised ? '改 ' + c.revised : ''
      ].filter(Boolean).join('/');
      if (cardBits) parts.push('卡 ' + cardBits);
      if (pack.failed && pack.failed.length) parts.push('败 ' + pack.failed.length + ' 目');
      return parts.join(' · ');
    }

    /** 一轮结束时挂在动作行上面的工作区——监工台。 */
    function TurnWorkspaceTail(props) {
      const sessionId = props && props.sessionId ? props.sessionId : '';
      const seq = props && Number.isFinite(props.seq) ? props.seq : NaN;
      const store = useWsStore();
      const isLatest = useLatestTurn(sessionId, seq);

      const [refreshing, setRefreshing] = useState(false);
      const [consolidating, setConsolidating] = useState(false);
      const [turnsOpen, setTurnsOpen] = useState(() => new Set());
      const [material, setMaterial] = useState(null); // {matterId, blocks}
      const [materialBusy, setMaterialBusy] = useState('');
      const [linkPick, setLinkPick] = useState(null); // {matterId, query, candidates, busy}
      const [archOpen, setArchOpen] = useState(false);
      const [titleEdit, setTitleEdit] = useState(null);
      const [tab, setTab] = useState('board');
      const noteTimer = useRef(null);

      const data = store.data;
      const matters = data && Array.isArray(data.matters) ? data.matters : [];
      const archived = data && Array.isArray(data.archived) ? data.archived : [];
      const tipStats = data && data.tipStats ? data.tipStats : { total: 0, tokens: 0, budget: 6000, ratio: 0 };
      const lastPack = data && data.lastPack ? data.lastPack : null;

      useEffect(() => {
        if (!sessionId) return;
        if (wsStore.sessionId !== sessionId) {
          wsPatch({ sessionId, data: null, loadedAt: 0, error: '' });
          loadWorkspace(sessionId);
          return;
        }
        if (!wsStore.data && !wsStore.loading) loadWorkspace(sessionId);
      }, [sessionId]);

      const toggle = useCallback(() => {
        const next = !wsStore.open;
        wsPatch({ open: next });
        saveOpenPref(next);
        if (next && (!wsStore.data || Date.now() - wsStore.loadedAt > 20000)) loadWorkspace(sessionId);
      }, [sessionId]);

      const flashNote = useCallback((text, ms) => {
        wsPatch({ note: text });
        if (noteTimer.current) clearTimeout(noteTimer.current);
        noteTimer.current = setTimeout(() => wsPatch({ note: '' }), ms || 5000);
      }, []);

      const runConsolidate = useCallback(() => {
        if (!sessionId || consolidating) return;
        setConsolidating(true);
        api('workspace.consolidate', { sessionId })
          .then(result => {
            const c = result && result.cards ? result.cards : {};
            flashNote('收纳完：发 ' + (c.issued || 0) + ' 换 ' + (c.superseded || 0)
              + ' 改 ' + (c.revised || 0) + ' 卡 · 销毁 ' + (result && result.destroyed || 0) + ' 贴士', 6000);
          })
          .catch(error => flashNote('收纳没成：' + ((error && error.message) || ''), 8000))
          .finally(() => {
            setConsolidating(false);
            loadWorkspace(sessionId);
          });
      }, [sessionId, consolidating, flashNote]);

      const refreshFocus = useCallback(() => {
        if (!sessionId) return;
        setRefreshing(true);
        api('workspace.summarize', { sessionId })
          .then(result => {
            const pack = result && result.consolidated;
            const text = pack && pack.pack
              ? '刷新：收了一包（改 ' + ((pack.revised || []).length) + ' 稿）'
              : pack && pack.error
                ? '刷新：' + pack.error
                : '刷新：没有可收的';
            flashNote(text + ' · ' + hhmm(new Date().toISOString()), 5000);
            loadWorkspace(sessionId);
          })
          .catch(error => wsPatch({ error: error.message }))
          .finally(() => setRefreshing(false));
      }, [sessionId, flashNote]);

      const openMaterial = useCallback((matterId) => {
        if (material && material.matterId === matterId) { setMaterial(null); return; }
        setMaterialBusy(matterId);
        api('workspace.material', { sessionId, matterId })
          .then(result => setMaterial({ matterId, blocks: result.blocks || [] }))
          .catch(error => flashNote('查原文失败：' + error.message))
          .finally(() => setMaterialBusy(''));
      }, [sessionId, material, flashNote]);

      const openLinkPick = useCallback((matterId) => {
        if (linkPick && linkPick.matterId === matterId) { setLinkPick(null); return; }
        setLinkPick({ matterId, query: '', candidates: [], busy: false });
      }, [linkPick]);

      const runLinkSearch = useCallback((matterId, query) => {
        const ws = data && data.workspace ? data.workspace.id : '';
        setLinkPick(prev => prev && prev.matterId === matterId ? { ...prev, query, busy: true } : prev);
        api('matters.search', { query, exclude: ws + '/' + matterId })
          .then(result => setLinkPick(prev => prev && prev.matterId === matterId
            ? { ...prev, candidates: result.candidates || [], busy: false } : prev))
          .catch(() => setLinkPick(prev => prev && prev.matterId === matterId
            ? { ...prev, candidates: [], busy: false } : prev));
      }, [data]);

      const doLink = useCallback((matterId, cand) => {
        const ws = data && data.workspace ? data.workspace.id : '';
        api('matters.link', {
          workspaceId: ws, matterId,
          otherWorkspaceId: cand.ws, otherMatterId: cand.matter
        })
          .then(() => { setLinkPick(null); loadWorkspace(sessionId); flashNote('关联已落：' + cand.title); })
          .catch(error => flashNote('关联失败：' + error.message));
      }, [data, sessionId, flashNote]);

      const doUnlink = useCallback((matterId, rel) => {
        const ws = data && data.workspace ? data.workspace.id : '';
        api('matters.unlink', {
          workspaceId: ws, matterId,
          otherWorkspaceId: rel.ws, otherMatterId: rel.matter
        })
          .then(() => { loadWorkspace(sessionId); flashNote('关联已摘'); })
          .catch(error => flashNote('摘关联失败：' + error.message));
      }, [data, sessionId, flashNote]);

      const saveTitle = useCallback(() => {
        if (!titleEdit) return;
        const what = String(titleEdit.value || '').trim();
        setTitleEdit(null);
        if (!what) return;
        api('workspace.save', { sessionId, what })
          .then(() => { loadWorkspace(sessionId); flashNote('标题已改'); })
          .catch(error => flashNote('改标题失败：' + error.message));
      }, [titleEdit, sessionId, flashNote]);

      const toggleTurns = useCallback(matterId => setTurnsOpen(prev => {
        const next = new Set(prev);
        if (next.has(matterId)) next.delete(matterId); else next.add(matterId);
        return next;
      }), []);

      if (!isLatest) return null;
      if (store.error && !data) return null;
      if (!store.open && matters.length === 0 && tipStats.total === 0) return null;

      const matterBlock = m => {
        const ms = m.manuscript;
        const turns = ms && Array.isArray(ms.turns) ? ms.turns : [];
        const showTurns = turnsOpen.has(m.id);
        return h('div', { key: m.id, className: 'skw-matter' },
          h('div', { className: 'skw-m-head' },
            h('span', { className: 'skw-m-id' }, m.id),
            h('span', { className: 'skw-m-title' }, m.title),
            ms && ms.status ? h('span', { className: 'skw-pill' },
              h('span', { className: 'd', style: { background: MS_DOT[ms.status] || '#9aa1ad' } }),
              ms.status) : null,
            m.card ? h('span', { className: 'skw-pill' }, '卡 ' + statusLabel(m.card.status)) : null,
            m.tips ? h('span', { className: 'skw-pill' }, '压 ' + m.tips + ' 贴') : null,
            (m.related || []).map(rel => h('span', {
              key: rel.ws + '/' + rel.matter, className: 'skw-rel',
              title: '关联到「' + rel.wsTitle + '」的 ' + rel.matter + '——借鉴只读，点 ✕ 摘掉'
            },
              '⇄ ' + rel.matter + '@' + rel.wsTitle.slice(0, 8),
              h('span', { className: 'x', onClick: () => doUnlink(m.id, rel) }, '✕')))
          ),
          ms && ms.summary ? h('div', { className: 'skw-m-sum' }, ms.summary) : null,
          ms && ms.task ? h('div', { className: 'skw-m-task' }, h('b', null, '任务 '), ms.task) : null,
          turns.length ? h('div', { className: 'skw-turns' },
            h('span', { style: { cursor: 'pointer' }, onClick: () => toggleTurns(m.id) },
              (showTurns ? '▾ ' : '▸ ') + '拐点 ' + turns.length),
            showTurns ? h('div', { className: 't-list' },
              turns.map((t, i) => h('div', { key: i, className: 't-row' }, t))) : null
          ) : null,
          h('div', { className: 'skw-acts' },
            h('button', {
              className: 'skw-b', disabled: materialBusy === m.id,
              onClick: () => openMaterial(m.id)
            }, materialBusy === m.id ? '抄原文…' : (material && material.matterId === m.id ? '收起原文' : '查原文')),
            h('button', { className: 'skw-b', onClick: () => openLinkPick(m.id) },
              linkPick && linkPick.matterId === m.id ? '收起关联' : '关联到…'),
            ms ? h('span', { className: 'skw-hint', style: { marginLeft: 'auto' } },
              '稿 r' + ms.rev + (ms.time ? ' · ' + dayStamp(ms.time) : '')) : null
          ),
          material && material.matterId === m.id ? h('div', { className: 'skw-material' },
            material.blocks.length === 0
              ? h('div', { className: 'skw-hint' }, '这个目还没有挂接的原文指针。')
              : material.blocks.map((blk, i) => h('div', { key: i, className: 'blk' },
                h('div', { className: 'blk-h' }, 'seq ' + blk.seqLo + '~' + blk.seqHi + ' · ' + blk.sessionId.slice(0, 12)),
                blk.text))) : null,
          linkPick && linkPick.matterId === m.id ? h('div', { className: 'skw-linkpick' },
            h('input', {
              autoFocus: true, placeholder: '搜全区事稿找候选…',
              value: linkPick.query,
              onChange: e => runLinkSearch(m.id, e.target.value)
            }),
            linkPick.busy ? h('div', { className: 'skw-hint' }, '检索中…') : null,
            !linkPick.busy && linkPick.query && linkPick.candidates.length === 0
              ? h('div', { className: 'skw-hint' }, '没搜到沾边的目。') : null,
            linkPick.candidates.map(cand => h('div', {
              key: cand.ws + '/' + cand.matter, className: 'skw-cand',
              onClick: () => doLink(m.id, cand)
            },
              h('span', { className: 'ws' }, cand.wsTitle.slice(0, 10)),
              h('span', { className: 't' }, cand.matter + ' ' + cand.title),
              h('span', { className: 's' }, cand.summary)
            ))
          ) : null
        );
      };

      const pct = Math.min(100, Math.round((tipStats.ratio || 0) * 100));
      const full = tipStats.tokens >= (tipStats.budget || 6000);

      return h('div', { className: 'skw-tail' },
        h('style', null, WS_CSS),
        h('div', { className: 'skw-box' },
          h('div', { className: 'skw-box-bar' },
            h('span', { className: 'skw-label' }, '工作区 · '),
            titleEdit ? h('input', {
              autoFocus: true, value: titleEdit.value,
              style: { font: 'inherit', fontSize: '12px', border: '1px solid var(--dsw-alias-brand-primary,#2563eb)', borderRadius: '5px', padding: '1px 6px', width: '220px', outline: 'none' },
              onChange: e => setTitleEdit({ value: e.target.value }),
              onBlur: saveTitle,
              onKeyDown: e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setTitleEdit(null); }
            }) : h('span', {
              className: 'skw-label',
              style: { cursor: 'text', fontWeight: 600 },
              title: '门面：点一下改这个工作区的名字',
              onClick: () => data && data.workspace ? setTitleEdit({ value: data.workspace.title || '' }) : null
            }, data && data.workspace && data.workspace.title ? data.workspace.title : '（未命名）'),
            h('button', {
              className: 'skw-icon' + (tab === 'board' ? ' on' : ''),
              title: '看板：流转现场',
              onClick: () => setTab('board')
            }, '板'),
            h('button', {
              className: 'skw-icon' + (tab === 'desk' ? ' on' : ''),
              title: '监工台：机器刚干了什么、这话哪来的',
              onClick: () => setTab('desk')
            }, '稿'),
            h('button', {
              className: 'skw-icon',
              disabled: refreshing,
              title: refreshing ? '整理中…' : '刷新：把积压的贴士全部收走（有多少收多少）',
              onClick: () => refreshFocus()
            }, refreshing ? '…' : '⟳'),
            h('button', {
              className: 'skw-icon',
              disabled: consolidating,
              title: consolidating ? '正在收…' : '收纳：把攒下的贴士收进事稿，卡跟着流转',
              onClick: () => runConsolidate()
            }, consolidating ? '…' : '⎘'),
            h('span', { className: 'skw-grow' }),
            store.note ? h('span', { className: 'skw-hint', style: { color: 'var(--dsw-alias-state-warn-primary,#b45309)' } }, store.note) : null,
            h('button', {
              type: 'button',
              className: 'skw-switch' + (store.open ? ' on' : ''),
              onClick: toggle,
              title: store.open ? '关：收起工作区' : '开：展开工作区',
              'aria-label': store.open ? '关' : '开'
            }, h('span', { className: 'knob' }))
          ),
          !store.open ? null : (tab === 'board'
            ? h('div', { className: 'skw-body' }, h(Panel))
            : store.error
            ? h('div', { className: 'skw-empty' }, store.error)
            : !data
              ? h('div', { className: 'skw-empty' }, '读取中…')
              : h('div', { className: 'skw-body' },
                lastPack ? h('div', { className: 'skw-pack' },
                  packLine(lastPack),
                  lastPack.failed && lastPack.failed.length
                    ? h('span', { className: 'bad' }, '（' + lastPack.failed.length + ' 个目没收成，贴士还在，下包重收）')
                    : null
                ) : null,
                tipStats.total ? h('div', { className: 'skw-pack' },
                  '圈里还压着 ' + tipStats.total + ' 条贴士（约 ' + tipStats.tokens + '/' + tipStats.budget + ' token' + (full ? '，满了该收了' : '）')
                ) : null,
                matters.length === 0 && !lastPack
                  ? h('div', { className: 'skw-empty' }, '还没有事目。聊着天，贴士攒起来收纳之后，这里会长出「在办哪几件事、各走到哪」。')
                  : matters.map(matterBlock),
                archived.length ? h('div', null,
                  h('div', { className: 'skw-sect', style: { cursor: 'pointer' }, onClick: () => setArchOpen(v => !v) },
                    h('span', null, (archOpen ? '▾ ' : '▸ ') + '已并的目'),
                    h('span', { className: 'skw-sect-x' }, archived.length + ' 个')),
                  archOpen ? h('div', { className: 'skw-arch' },
                    archived.map(m => h('div', { key: m.id }, m.id + ' ' + m.title + ' → 并入 ' + m.mergedInto))) : null
                ) : null
              ))
        )
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'saibo-workspace-tail',
          order: 30
        }, TurnWorkspaceTail));
      }
    };
  }
});
