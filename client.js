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
      { id: 'backlog', label: '待规划' },
      { id: 'todo', label: '待办' },
      { id: 'in_progress', label: '进行中' },
      { id: 'in_review', label: '待验收' },
      { id: 'done', label: '已完成' },
      { id: 'blocked', label: '受阻' }
    ];
    const SCOPES = ['看板插件', '存储', '表单', '导入', '编排', '记忆'];
    const kindLabel = id => (KINDS.find(k => k.id === id) || { label: id }).label;
    const statusLabel = id => (STATUSES.find(s => s.id === id) || { label: id }).label;

    /** 列表只显示正文第一行（结论）；全文靠悬浮/详情。 */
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

    async function api(method, args) {      const res = await fetch('/saibo-kanban/api', {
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
      .sk-tabs { display:flex; gap:2px; padding:3px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:9px; background:var(--dsw-alias-bg-layer-2,#fbfbfc); }
      .sk-tab { border:0; background:transparent; color:var(--dsw-alias-label-secondary,#6b7280); padding:5px 12px; border-radius:7px; font:inherit; font-weight:550; cursor:pointer; }
      .sk-tab.on { background:var(--dsw-alias-bg-layer-1,#fff); color:var(--dsw-alias-label-primary,#17181a); box-shadow:0 1px 2px rgba(16,24,40,.08); }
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
      .sk-panel { background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:10px; overflow:hidden; }
      .sk-row { display:flex; align-items:center; gap:8px; padding:6px 10px; border-top:1px solid var(--dsw-alias-border-l1,#f0f1f4); }
      .sk-row:first-child { border-top:0; }
      .sk-row:hover { background:var(--dsw-alias-bg-layer-2,#fbfbfc); }
      .sk-id { font-family:ui-monospace,Consolas,monospace; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); width:86px; flex:none; }
      .sk-name { flex:0 0 260px; max-width:260px; cursor:text; border-radius:5px; padding:2px 4px; margin:-2px -4px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .sk-content { flex:1 1 auto; min-width:0; font-size:12.5px; color:var(--dsw-alias-label-secondary,#6b7280); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; padding:2px 4px; }
      .sk-caret { border:0; background:transparent; color:inherit; font-size:10px; cursor:pointer; padding:0 1px; opacity:.5; }
      .sk-caret:hover { opacity:1; }
      .sk-caret.on { opacity:1; color:var(--dsw-alias-brand-primary,#2563eb); }
      .sk-hcell { display:flex; align-items:center; gap:2px; }
      .sk-hcell .sk-sel { min-width:0; flex:1 1 auto; }
      .sk-sort { user-select:none; }
      .sk-sort:hover { color:var(--dsw-alias-label-primary,#17181a); }
      .sk-sort.on { color:var(--dsw-alias-brand-primary,#2563eb); }
      .sk-time { width:92px; flex:none; text-align:right; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-th .sk-time { cursor:pointer; }
      .sk-group { display:flex; align-items:center; gap:8px; padding:7px 10px; background:var(--dsw-alias-bg-layer-2,#f7f8fa); border-top:1px solid var(--dsw-alias-border-l1,#e6e7eb); font-weight:600; font-size:12.5px; color:var(--dsw-alias-label-secondary,#6b7280); cursor:pointer; user-select:none; }
      .sk-group:hover { background:var(--dsw-alias-bg-layer-1,#f0f1f4); }
      .sk-group-toggle { width:20px; height:20px; flex:none; display:inline-flex; align-items:center; justify-content:center; border:0; background:transparent; color:inherit; font-size:11px; line-height:1; cursor:pointer; border-radius:4px; padding:0; }
      .sk-group-toggle:hover { background:var(--dsw-alias-bg-base,#fff); color:var(--dsw-alias-label-primary,#17181a); }
      .sk-group-name { font-weight:650; color:var(--dsw-alias-label-primary,#17181a); }
      .sk-group-stats { color:var(--dsw-alias-label-secondary,#6b7280); font-weight:500; font-size:11.5px; }
      .sk-group-mid { flex:1; }
      .sk-group-n { font-weight:500; }
      .sk-body-text { white-space:pre-wrap; max-height:240px; overflow:auto; background:var(--dsw-alias-bg-layer-2,#f7f8fa); border:1px dashed var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; padding:7px 10px; font-size:12.5px; line-height:1.55; cursor:pointer; }
      .sk-card-body { margin-top:4px; font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; line-height:1.5; }
      .sk-name:hover { background:var(--dsw-alias-bg-layer-2,#f3f4f6); }
      .sk-name input { width:100%; border:1px solid var(--dsw-alias-brand-primary,#2563eb); border-radius:5px; padding:2px 4px; background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; font:inherit; outline:none; }
      .sk-sel { border:1px solid transparent; background:transparent; color:inherit; font:inherit; font-size:12px; border-radius:6px; padding:3px 4px; cursor:pointer; max-width:110px; }
      .sk-sel:hover { border-color:var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); }
      .sk-rev { width:48px; flex:none; text-align:right; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-num { width:36px; flex:none; text-align:right; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-th { background:var(--dsw-alias-bg-layer-2,#f7f8fa); font-size:11.5px; font-weight:600; color:var(--dsw-alias-label-secondary,#6b7280); position:sticky; top:0; z-index:1; }
      .sk-filter { background:var(--dsw-alias-bg-layer-2,#fbfbfc); border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); padding:4px 12px; gap:8px; }
      .sk-col-k { width:84px; flex:none; }
      .sk-col-s { width:100px; flex:none; }
      .sk-col-sc { width:140px; flex:none; }
      .sk-detail-btn { white-space:nowrap; min-width:52px; padding:4px 8px; font-size:12px; }
      .sk-row.arch { opacity:.6; }
      .sk-badge { margin-left:6px; font-size:10.5px; color:var(--dsw-alias-label-secondary,#6b7280); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:999px; padding:0 6px; vertical-align:1px; }
      .sk-board { display:grid; grid-template-columns:repeat(6,minmax(160px,1fr)); gap:10px; align-items:start; }
      .sk-col { background:var(--dsw-alias-bg-layer-2,#f3f4f6); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:10px; min-height:110px; }
      .sk-col-head { display:flex; align-items:center; gap:6px; padding:9px 11px; font-weight:600; font-size:12.5px; color:var(--dsw-alias-label-secondary,#6b7280); border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .sk-col-body { padding:7px; display:flex; flex-direction:column; gap:7px; min-height:70px; }
      .sk-col.over { outline:2px dashed var(--dsw-alias-brand-primary,#2563eb); outline-offset:-3px; }
      .sk-card { background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:9px; padding:8px 10px; cursor:grab; position:relative; }
      .sk-card .t { font-weight:550; line-height:1.4; font-size:13px; }
      .sk-card .m { margin-top:5px; display:flex; gap:6px; color:var(--dsw-alias-label-secondary,#6b7280); font-size:11.5px; }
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
      .sk-dialog { width:min(520px,92%); background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:12px; box-shadow:0 18px 48px rgba(16,24,40,.22); padding:16px; display:flex; flex-direction:column; gap:10px; }
      .sk-dialog h3 { margin:0; font-size:15px; }
      .sk-dialog .hint { color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; line-height:1.6; }
      .sk-dialog .row { display:flex; gap:8px; justify-content:flex-end; }
      .sk-dialog input[type=file] { font:inherit; font-size:12.5px; }
      .sk-kv { display:flex; gap:12px; flex-wrap:wrap; font-size:12.5px; }
      .sk-kv b { font-weight:650; }
    `;

    function Panel() {
      const [items, setItems] = useState([]);
      const [view, setView] = useState('table');
      const [fStatus, setFStatus] = useState('');
      const [fKind, setFKind] = useState('');
      const [fScope, setFScope] = useState('');
      const [visibleCount, setVisibleCount] = useState(100);
      const sentinelRef = useRef(null);
      const [query, setQuery] = useState('');
      const [error, setError] = useState('');
      const [detail, setDetail] = useState(null);
      const [bodyEditing, setBodyEditing] = useState(false);
      const [editing, setEditing] = useState(null);
      const [draft, setDraft] = useState('');
      const [sort, setSort] = useState({ key: 'time', dir: 'desc' });
      const [groupBy, setGroupBy] = useState('scope');
      const [expanded, setExpanded] = useState(() => new Set());
      const [overCol, setOverCol] = useState(null);
      const [toast, setToast] = useState('');
      const [busy, setBusy] = useState(false);
      const [imp, setImp] = useState(null);
      const [impBusy, setImpBusy] = useState(false);
      const [impError, setImpError] = useState('');
      const [del, setDel] = useState(null);
      const fileRef = useRef(null);
      const toastTimer = useRef(null);

      const say = useCallback(msg => {
        setToast(msg);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 2600);
      }, []);

      const load = useCallback(async () => {
        try {
          const r = await api('list');
          setItems(r.items);
          setError('');
        } catch (e) { setError(e.message); }
      }, []);

      useEffect(() => { load(); }, [load]);

      const run = useCallback(async (fn, ok) => {
        setBusy(true);
        try { await fn(); await load(); if (ok) say(ok); }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
      }, [load, say]);

      const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return items.filter(i => {
          if (fStatus && i.status !== fStatus) return false;
          if (fKind && i.kind !== fKind) return false;
          if (fScope && (i.scope || '') !== fScope) return false;
          if (!q) return true;
          return (i.title + ' ' + (i.scope || '') + ' ' + i.id).toLowerCase().includes(q);
        });
      }, [items, query, fStatus, fKind, fScope]);

      const scopeOptions = useMemo(() => {
        const set = new Set();
        for (const i of items) if (i.scope) set.add(i.scope);
        return [...set].sort();
      }, [items]);

      useEffect(() => { setVisibleCount(100); }, [query, fStatus, fKind, fScope, view]);

      useEffect(() => {
        if (view !== 'table') return undefined;
        const el = sentinelRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') return undefined;
        const io = new IntersectionObserver(entries => {
          if (entries.some(e => e.isIntersecting)) {
            setVisibleCount(c => Math.min(c + 100, visible.length));
          }
        });
        io.observe(el);
        return () => io.disconnect();
      }, [view, visible.length, visibleCount]);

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
        run(() => api('create', {
          title: t,
          scope: fScope || '',
          status: fStatus || 'backlog'
        }), '已新建');
      }, [run, fScope, fStatus]);

      const setStatus = useCallback((item, status) => {
        if (item.status === status) return;
        update(item.id, item.rev, { status });
      }, [update]);

      const commitTitle = useCallback((item) => {
        const v = draft.trim();
        setEditing(null);
        if (v && v !== item.title) update(item.id, item.rev, { title: v });
      }, [draft, update]);

      const head = h('div', { className: 'sk-head' },
        h('span', { className: 'sk-title' }, '看板'),
        h('div', { className: 'sk-tabs' },
          ['inbox', 'board', 'table'].map(v => h('button', {
            key: v, className: 'sk-tab' + (view === v ? ' on' : ''),
            onClick: () => setView(v)
          }, v === 'inbox' ? '收件箱' : v === 'board' ? '看板' : '表格'))
        ),
        h('input', {
          className: 'sk-search', placeholder: '搜索标题 / 编号 / 范围',
          value: query, onChange: e => setQuery(e.target.value)
        }),
        h('button', { className: 'sk-btn', onClick: () => fileRef.current && fileRef.current.click() }, '导入 xlsx'),
        h('input', {
          ref: fileRef, type: 'file', accept: '.xlsx', style: { display: 'none' },
          onChange: async e => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (!file) return;
            setImpBusy(true); setImpError('');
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
          placeholder: '快加一条（回车新建）',
          onKeyDown: e => { if (e.key === 'Enter') { create(e.currentTarget.value); e.currentTarget.value = ''; } }
        })
      );

      const sortValue = (item, key) => {
        switch (key) {
          case 'title': return item.title || '';
          case 'kind': return kindLabel(item.kind);
          case 'status': return statusLabel(item.status);
          case 'scope': return item.scope || '';
          case 'time': return item.at || item.updatedAt || '';
          case 'rev': return item.rev;
          default: return item.updatedAt || '';
        }
      };
      const sorted = useMemo(() => {
        const dirMul = sort.dir === 'asc' ? 1 : -1;
        return visible.slice().sort((a, b) => {
          const va = sortValue(a, sort.key);
          const vb = sortValue(b, sort.key);
          if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dirMul;
          return String(va).localeCompare(String(vb), 'zh-Hans-CN') * dirMul;
        });
      }, [visible, sort]);
      const groups = useMemo(() => {
        if (!groupBy) return [{ key: '', items: sorted }];
        const label = item => (groupBy === 'scope' ? (item.scope || '未定范围')
          : groupBy === 'status' ? statusLabel(item.status)
            : kindLabel(item.kind));
        const map = new Map();
        for (const item of sorted) {
          const key = label(item);
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(item);
        }
        return [...map.entries()].map(([key, items]) => ({ key, items }));
      }, [sorted, groupBy]);
      const statusStats = items => STATUSES
        .map(status => {
          const count = items.filter(item => item.status === status.id).length;
          return count ? status.label + ' ' + count : '';
        })
        .filter(Boolean)
        .join(' · ');
      const toggleGroup = key => setExpanded(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
      });
      const caret = key => h('button', {
        type: 'button',
        className: 'sk-caret' + (sort.key === key ? ' on' : ''),
        title: '按这一列排序',
        onClick: event => {
          if (event && event.stopPropagation) event.stopPropagation();
          setSort(current => ({ key, dir: current.key === key && current.dir === 'asc' ? 'desc' : 'asc' }));
        }
      }, sort.key === key ? (sort.dir === 'asc' ? '▲' : '▼') : '⇅');

      let content = null;
      if (view === 'table') {
        const rows = [];
        for (const group of groups) {
          if (groupBy) rows.push({ group });
          if (groupBy && !expanded.has(group.key)) continue;
          for (const item of group.items) rows.push({ item });
        }
        const shownRows = [];
        let itemCount = 0;
        for (const row of rows) {
          if (row.item) {
            if (itemCount >= visibleCount) break;
            itemCount += 1;
          }
          shownRows.push(row);
        }
        content = h('div', null,
          h('div', { className: 'sk-quick' },
            h('span', { className: 'sk-k' }, '＋'),
            h('input', {
              placeholder: '快加一条（回车新建）',
              onKeyDown: e => { if (e.key === 'Enter') { create(e.currentTarget.value); e.currentTarget.value = ''; } }
            }),
            h('select', {
              className: 'sk-sel',
              title: '分组',
              value: groupBy,
              onChange: e => setGroupBy(e.target.value)
            },
            h('option', { value: '' }, '不分组'),
            h('option', { value: 'scope' }, '按范围'),
            h('option', { value: 'status' }, '按状态'),
            h('option', { value: 'kind' }, '按类型')),
            h('span', { style: { color: 'var(--dsw-alias-label-secondary,#6b7280)', fontSize: 12, whiteSpace: 'nowrap' } },
              '共 ' + visible.length + ' 条' + (itemCount > 0 && visible.length > itemCount ? ' · 已显示 ' + itemCount : ''))
          ),
          h('div', { className: 'sk-panel' },
            h('div', { className: 'sk-row sk-th' },
              h('span', { className: 'sk-num' }, '#'),
              h('span', {
                className: 'sk-name sk-sort' + (sort.key === 'title' ? ' on' : ''),
                style: { cursor: 'pointer' },
                onClick: () => setSort(s => ({ key: 'title', dir: s.key === 'title' && s.dir === 'asc' ? 'desc' : 'asc' }))
              }, '标题' + (sort.key === 'title' ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')),
              h('span', { className: 'sk-content', style: { cursor: 'default' } }, '内容'),
              h('span', { className: 'sk-col-k sk-hcell' },
                caret('kind'),
                h('select', {
                  className: 'sk-sel', value: fKind,
                  onChange: e => setFKind(e.target.value)
                }, h('option', { value: '' }, '类型'), KINDS.map(k => h('option', { key: k.id, value: k.id }, k.label)))),
              h('span', { className: 'sk-col-s sk-hcell' },
                caret('status'),
                h('select', {
                  className: 'sk-sel', value: fStatus,
                  onChange: e => setFStatus(e.target.value)
                }, h('option', { value: '' }, '状态'), STATUSES.map(s => h('option', { key: s.id, value: s.id }, s.label)))),
              h('span', { className: 'sk-col-sc sk-hcell' },
                caret('scope'),
                h('select', {
                  className: 'sk-sel', value: fScope,
                  onChange: e => setFScope(e.target.value)
                }, h('option', { value: '' }, '范围'), scopeOptions.map(s => h('option', { key: s, value: s }, s)))),
              h('span', { className: 'sk-time sk-sort' + (sort.key === 'time' ? ' on' : ''), onClick: () => setSort(s => ({ key: 'time', dir: s.key === 'time' && s.dir === 'asc' ? 'desc' : 'asc' })) },
                '时间' + (sort.key === 'time' ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')),
              h('span', { className: 'sk-rev sk-sort' + (sort.key === 'rev' ? ' on' : ''), onClick: () => setSort(s => ({ key: 'rev', dir: s.key === 'rev' && s.dir === 'asc' ? 'desc' : 'asc' })) },
                '修订' + (sort.key === 'rev' ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')),
              h('span', { style: { width: 112 } }, '')
            ),
            visible.length === 0 ? h('div', { className: 'sk-empty' }, '没有匹配的条目。跟 agent 说“记一条…”，或在上面的输入框快加。') :
            shownRows.map((row, index) => row.group
              ? h('div', {
                key: 'g:' + row.group.key,
                className: 'sk-group',
                role: 'button',
                tabIndex: 0,
                onClick: () => toggleGroup(row.group.key),
                onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGroup(row.group.key); } }
              },
              h('button', {
                type: 'button',
                className: 'sk-group-toggle',
                title: expanded.has(row.group.key) ? '折叠' : '展开',
                onClick: e => { e.stopPropagation(); toggleGroup(row.group.key); }
              }, expanded.has(row.group.key) ? '▾' : '▸'),
              h('span', { className: 'sk-group-name' }, row.group.key || '未分组'),
              h('span', { className: 'sk-group-mid' }),
              h('span', { className: 'sk-group-stats' }, statusStats(row.group.items)),
              h('span', { className: 'sk-group-n' }, row.group.items.length + ' 条'))
              : h('div', { key: row.item.id, className: 'sk-row' },
                h('span', { className: 'sk-num' }, String(index + 1)),
                h('div', {
                  className: 'sk-name',
                  onClick: () => { setEditing(row.item.id); setDraft(row.item.title); }
                }, editing === row.item.id ? h('input', {
                  autoFocus: true, value: draft,
                  onChange: e => setDraft(e.target.value),
                  onBlur: () => commitTitle(row.item),
                  onKeyDown: e => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') setEditing(null);
                  }
                }) : row.item.title),
                h('div', {
                  className: 'sk-content',
                  title: row.item.body || '',
                  onClick: () => openDetail(row.item.id)
                }, row.item.body ? displayContent(row.item.body) : '—'),
                h('select', {
                  className: 'sk-sel sk-col-k', value: row.item.kind,
                  onChange: e => update(row.item.id, row.item.rev, { kind: e.target.value })
                }, KINDS.map(k => h('option', { key: k.id, value: k.id }, k.label))),
                h('select', {
                  className: 'sk-sel sk-col-s', value: row.item.status,
                  onChange: e => setStatus(row.item, e.target.value)
                }, STATUSES.map(s => h('option', { key: s.id, value: s.id }, s.label))),
                h('select', {
                  className: 'sk-sel sk-col-sc', value: row.item.scope || '',
                  onChange: e => update(row.item.id, row.item.rev, { scope: e.target.value })
                }, h('option', { value: '' }, '未定'), scopeOptions.map(s => h('option', { key: s, value: s }, s))),
                h('span', { className: 'sk-time', title: (row.item.at || row.item.updatedAt || '') }, (row.item.at || row.item.updatedAt || '').slice(0, 10)),
                h('span', { className: 'sk-rev' }, 'r' + row.item.rev),
                h('div', { style: { display: 'flex', gap: 4, flex: '0 0 auto' } },
                  h('button', { className: 'sk-btn sk-detail-btn', onClick: () => openDetail(row.item.id) }, '详情'),
                  h('button', {
                    className: 'sk-btn sk-detail-btn danger',
                    title: '物理删除（只在条目本身搞错了时用，删了不能恢复）',
                    onClick: () => setDel(row.item)
                  }, '删')
                )
              )),
            h('div', { ref: sentinelRef, style: { height: 1 } }),
            visible.length > itemCount && itemCount > 0 ? h('div', { style: { padding: 10 } },
              h('button', { className: 'sk-btn', onClick: () => setVisibleCount(c => c + 100) },
                '加载更多（' + itemCount + ' / ' + visible.length + '）')) : null
          )
        );
      } else if (view === 'board') {
        content = h('div', null,
          quick,
          h('div', { className: 'sk-board' },
            STATUSES.map(s => {
              const list = visible.filter(i => i.status === s.id);
              return h('div', {
                key: s.id,
                className: 'sk-col' + (overCol === s.id ? ' over' : ''),
                onDragOver: e => { e.preventDefault(); setOverCol(s.id); },
                onDragLeave: () => setOverCol(c => c === s.id ? null : c),
                onDrop: e => {
                  e.preventDefault();
                  const id = e.dataTransfer.getData('text/plain');
                  const item = items.find(i => i.id === id);
                  setOverCol(null);
                  if (item) setStatus(item, s.id);
                }
              },
              h('div', { className: 'sk-col-head' }, s.label, h('span', { style: { marginLeft: 'auto' } }, String(list.length))),
              h('div', { className: 'sk-col-body' },
                list.map(item => h('div', {
                  key: item.id, className: 'sk-card', draggable: true,
                  onDragStart: e => e.dataTransfer.setData('text/plain', item.id),
                  onDoubleClick: () => openDetail(item.id)
                },
                h('div', { className: 't' }, item.title),
                item.body ? h('div', { className: 'sk-card-body', title: item.body }, displayContent(item.body)) : null,
                h('div', { className: 'm' },
                  h('span', null, kindLabel(item.kind)),
                  h('span', null, item.scope || '未定范围'),
                  h('span', { style: { marginLeft: 'auto' } }, 'r' + item.rev)
                )))
              ));
            })
          )
        );
      } else {
        const recent = visible.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 30);
        content = h('div', null,
          quick,
          h('div', { className: 'sk-panel' },
            recent.length === 0 ? h('div', { className: 'sk-empty' }, '还没有条目。') :
            recent.map(item => h('div', { key: item.id, className: 'sk-row' },
              h('span', { style: { flex: 1, fontWeight: 550 } }, item.title),
              h('span', { style: { color: 'var(--dsw-alias-label-secondary,#6b7280)', fontSize: 12 } },
                statusLabel(item.status) + ' · ' + kindLabel(item.kind) + (item.scope ? ' · ' + item.scope : '')),
              h('span', { className: 'sk-rev' }, 'r' + item.rev),
              h('button', { className: 'sk-btn', onClick: () => openDetail(item.id) }, '查看')
            ))
          )
        );
      }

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
                placeholder: '第一行结论；需要时再补「为什么」「以后」',
                onBlur: e => {
                  const value = e.target.value.trim();
                  if (value !== (detail.item.body || '')) update(detail.item.id, detail.item.rev, { body: value });
                }
              })
              : h('div', {
                className: 'sk-body-text',
                onClick: () => setBodyEditing(true)
              }, detail.item.body || '（空，点一下写点东西）')),
          h('div', { className: 'sk-field', style: { maxWidth: 200 } },
            h('label', null, '时间（留空 = 用最后更新时间）'),
            h('input', {
              type: 'date',
              key: detail.item.id + ':' + detail.item.rev + ':at',
              defaultValue: (detail.item.at || '').slice(0, 10),
              onChange: e => {
                const value = e.target.value;
                update(detail.item.id, detail.item.rev, { at: value });
              }
            })),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('select', {
              className: 'sk-sel', value: detail.item.status,
              onChange: e => setStatus(detail.item, e.target.value)
            }, STATUSES.map(s => h('option', { key: s.id, value: s.id }, s.label))),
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
            h('button', { className: 'sk-btn', onClick: () => { setImp(null); setImpError(''); } }, '取消'),
            imp.summary ? h('button', {
              className: 'sk-btn primary',
              onClick: async () => {
                setImpBusy(true); setImpError('');
                try {
                  const r = await api('import.apply', { data: imp.data });
                  setImp(null); await load();
                  say('已导入 ' + r.imported + ' 条，跳过重复 ' + r.skipped + ' 条');
                } catch (err) { setImpError(err.message); }
                finally { setImpBusy(false); }
              }
            }, impBusy ? '导入中…' : '确认导入') : null
          )
        )
      ) : null;

      return h('div', { className: 'sk', style: { position: 'relative' } },
        h('style', null, CSS),
        head,
        h('div', { className: 'sk-body' }, error ? h('div', { className: 'sk-empty', style: { color: 'var(--dsw-alias-state-error-primary,#dc2626)' } }, error) : content),
        importDialog,
        deleteDialog,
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
      .skd-panel { position:fixed; top:var(--dsh-frame-top-clearance,0px); right:0; bottom:0; width:400px; display:flex; flex-direction:column; background:var(--dsw-alias-bg-layer-1,#fff); border-left:1px solid var(--dsw-alias-border-l1,#e6e7eb); box-shadow:-16px 0 40px rgba(16,24,40,.14); pointer-events:auto; z-index:56; transform:translateX(100%); transition:transform .22s cubic-bezier(.4,0,.2,1); color:var(--dsw-alias-label-primary,#17181a); font-size:13px; }
      .skd-panel.open { transform:none; }
      .skd-panel * { box-sizing:border-box; }

      .skd-handle { position:absolute; left:-19px; top:50%; margin-top:-36px; width:19px; height:72px; padding:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-right:0; border-radius:9px 0 0 9px; background:var(--dsw-alias-bg-layer-1,#fff); color:var(--dsw-alias-label-secondary,#6b7280); box-shadow:-4px 0 12px rgba(16,24,40,.10); cursor:pointer; font:inherit; font-size:11px; line-height:1; }
      .skd-handle:hover { color:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); }
      .skd-handle .ch { font-size:13px; opacity:.9; }
      .skd-badge { min-width:15px; height:15px; padding:0 4px; border-radius:8px; background:var(--dsw-alias-brand-primary,#2563eb); color:#fff; font-size:10px; font-weight:700; display:flex; align-items:center; justify-content:center; }

      .skd-grip { position:absolute; left:-2px; top:0; bottom:0; width:5px; cursor:col-resize; z-index:3; }
      .skd-grip:hover { background:rgba(37,99,235,.35); }

      .skd-top { flex:none; display:flex; align-items:center; gap:8px; padding:9px 10px 9px 12px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .skd-topic { font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:48%; }
      .skd-meta { font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); flex:none; }
      .skd-grow { flex:1; }
      .skd-seg { display:inline-flex; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; overflow:hidden; }
      .skd-seg button { border:0; background:transparent; color:var(--dsw-alias-label-secondary,#6b7280); font:inherit; font-size:11.5px; padding:2px 9px; cursor:pointer; }
      .skd-seg button + button { border-left:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .skd-seg button.on { background:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skd-icon { border:0; background:transparent; color:var(--dsw-alias-label-secondary,#6b7280); cursor:pointer; font:inherit; font-size:13px; line-height:1; width:24px; height:24px; border-radius:6px; display:inline-flex; align-items:center; justify-content:center; flex:none; }
      .skd-icon:hover { background:var(--dsw-alias-bg-layer-2,#f3f4f6); color:var(--dsw-alias-label-primary,#17181a); }

      .skd-body { flex:1; min-height:0; position:relative; display:flex; flex-direction:column; }
      .skd-canvas { flex:1; min-height:280px; position:relative; }
      .skd-canvas svg { position:absolute; inset:0; width:100%; height:100%; overflow:visible; }

      .skd-self { position:absolute; display:flex; flex-direction:column; justify-content:center; gap:2px; padding:0 10px; background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-brand-primary,#2563eb); border-radius:12px; box-shadow:0 6px 20px rgba(37,99,235,.16); }
      .skd-self-top { display:flex; align-items:center; gap:6px; width:100%; }
      .skd-self-title { font-weight:650; font-size:12.5px; line-height:1.3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .skd-self-sub { margin-left:21px; font-size:10.5px; color:var(--dsw-alias-label-secondary,#6b7280); }

      .skd-node { position:absolute; display:flex; align-items:flex-start; gap:6px; padding:5px 13px 5px 7px; background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l2,#d4d8e0); border-radius:9px; box-shadow:0 1px 3px rgba(16,24,40,.05); cursor:pointer; transition:border-color .15s, box-shadow .15s; }
      .skd-node:hover { border-color:var(--dsw-alias-brand-primary,#2563eb); box-shadow:0 4px 14px rgba(16,24,40,.12); }
      .skd-node.sel { border-color:var(--dsw-alias-brand-primary,#2563eb); box-shadow:0 0 0 3px rgba(37,99,235,.15), 0 6px 18px rgba(37,99,235,.16); }
      .skd-node .tx { overflow:hidden; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; line-height:1.28; }
      .skd-kb { width:15px; height:15px; border-radius:4px; flex:none; display:inline-flex; align-items:center; justify-content:center; font-size:9px; font-weight:700; color:#fff; margin-top:1px; }
      .skd-dot { position:absolute; top:5px; right:5px; width:6px; height:6px; border-radius:50%; }
      .skd-more { position:absolute; left:50%; bottom:6px; transform:translateX(-50%); font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); }

      .skd-sheet { flex:none; border-top:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); padding:10px 12px 11px; box-shadow:0 -8px 22px rgba(16,24,40,.05); max-height:48%; overflow:auto; }
      .skd-sheet .k { font-size:10.5px; color:var(--dsw-alias-label-secondary,#6b7280); letter-spacing:.3px; }
      .skd-sheet h3 { margin:4px 0 6px; font-size:13.5px; line-height:1.4; }
      .skd-pills { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px; }
      .skd-pill { display:inline-flex; align-items:center; gap:5px; padding:1px 7px; border-radius:999px; background:var(--dsw-alias-bg-layer-2,#f2f4f8); color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; }
      .skd-pill .d { width:6px; height:6px; border-radius:50%; }
      .skd-sheet p { margin:0 0 8px; font-size:12.5px; line-height:1.6; }
      .skd-acts { display:flex; gap:7px; flex-wrap:wrap; }
      .skd-b { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; border-radius:7px; padding:4px 11px; font:inherit; font-size:12px; cursor:pointer; }
      .skd-b:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); }
      .skd-b.primary { background:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skd-b.danger { color:var(--dsw-alias-state-error-primary,#dc2626); }
      .skd-edit { display:flex; flex-direction:column; gap:6px; }
      .skd-edit input, .skd-edit select, .skd-edit textarea { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; padding:5px 8px; background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; font:inherit; font-size:12.5px; outline:none; width:100%; }
      .skd-edit textarea { min-height:70px; resize:vertical; }

      .skd-list { flex:1; min-height:0; overflow:auto; padding:6px 10px 14px; }
      .skd-sect { display:flex; align-items:baseline; gap:8px; margin:10px 0 5px; padding-bottom:4px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); font-size:11.5px; font-weight:650; color:var(--dsw-alias-label-secondary,#6b7280); }
      .skd-sect:first-child { margin-top:0; }
      .skd-sect-x { margin-left:auto; font-weight:500; }
      .skd-row { padding:6px 8px; border-radius:8px; cursor:pointer; }
      .skd-row:hover { background:var(--dsw-alias-bg-layer-2,#f5f7fb); }
      .skd-row.sel { background:rgba(37,99,235,.07); }
      .skd-row-t { display:flex; align-items:baseline; gap:7px; font-weight:600; font-size:12.5px; }
      .skd-row-s { color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; margin-top:2px; }
      .skd-empty { padding:26px 16px; text-align:center; color:var(--dsw-alias-label-secondary,#6b7280); font-size:12.5px; line-height:1.6; white-space:pre-line; }
      .skd-terms { color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; border-bottom:1px dashed var(--dsw-alias-border-l1,#e6e7eb); padding-bottom:6px; margin-bottom:4px; }
    `;

    /** 图上的六个坑位：按权重依次坐进去，角度避开中心卡的左右两侧，免得卡片压到中心。 */
    const SLOTS = [
      { deg: 150, r: 145 },
      { deg: 30, r: 145 },
      { deg: 90, r: 152 },
      { deg: 270, r: 152 },
      { deg: 205, r: 160 },
      { deg: 335, r: 160 }
    ];
    const DESIGN_W = 408;
    const DESIGN_H = 440;
    const MAX_NODES = 6;
    const DRAWER_MIN = 320;
    const DRAWER_MAX = 760;
    const DRAWER_DEFAULT = 400;

    const KIND_CHAR = { task: '任', decision: '决', pitfall: '坑', design: '设' };
    const KIND_COLOR = { task: '#94a3b8', decision: '#7c3aed', pitfall: '#f97316', design: '#0ea5e9' };
    const STATUS_COLOR = {
      backlog: '#9aa1ad', todo: '#9aa1ad', in_progress: '#2563eb',
      in_review: '#7c3aed', done: '#16a34a', blocked: '#dc2626'
    };
    const nodeSize = index => ({
      w: Math.round(132 - index * 7.2),
      h: Math.round(52 - index * 2.8)
    });
    const nodeFont = index => (index < 3 ? 11.5 : index < 5 ? 10.5 : 10);

    const clampDrawer = px => Math.min(DRAWER_MAX, Math.max(DRAWER_MIN, Math.round(px)));

    function readStored() {
      try {
        const raw = window.localStorage.getItem('saibo.workspace');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch { return null; }
    }

    const stored = readStored() || {};
    const drawerStore = {
      open: stored.open === true,
      width: clampDrawer(Number.isFinite(stored.width) ? stored.width : DRAWER_DEFAULT),
      view: 'graph',
      sessionId: '',
      loading: false,
      error: '',
      data: null,
      loadedAt: 0
    };
    const drawerListeners = new Set();

    /** 兜底：输入框锚点没挂上时，问一下右栏当前在哪个会话。 */
    let sessionFallback = () => '';

    function drawerPatch(patch) {
      Object.assign(drawerStore, patch);
      for (const listener of Array.from(drawerListeners)) listener();
    }

    function persistDrawer() {
      try {
        window.localStorage.setItem('saibo.workspace', JSON.stringify({
          open: drawerStore.open,
          width: drawerStore.width
        }));
      } catch { /* 存不下就算了 */ }
    }

    function useDrawerStore() {
      const [, bump] = useState(0);
      useEffect(() => {
        const listener = () => bump(value => value + 1);
        drawerListeners.add(listener);
        return () => { drawerListeners.delete(listener); };
      }, []);
      return drawerStore;
    }

    function loadWorkspace(sessionId) {
      const sid = sessionId || sessionFallback();
      if (!sid) { drawerPatch({ loading: false, error: '还没有打开的会话', data: null }); return; }
      drawerPatch({ loading: true, error: '' });
      api('workspace', { sessionId: sid })
        .then(result => drawerPatch({ loading: false, data: result, error: '', loadedAt: Date.now() }))
        .catch(error => drawerPatch({
          loading: false,
          data: null,
          error: error && error.message ? error.message : '检索失败'
        }));
    }

    /** 挂在输入框下面，只为拿到当前会话 id；不渲染任何东西。 */
    function SessionAnchor(props) {
      const sessionId = props && props.sessionId ? props.sessionId : '';
      useEffect(() => {
        if (!sessionId || drawerStore.sessionId === sessionId) return;
        drawerPatch({ sessionId, data: null, loadedAt: 0, error: '' });
        if (drawerStore.open) loadWorkspace(sessionId);
      }, [sessionId]);
      return null;
    }

    /** 右侧抽屉：左边一条竖向拉手，推一下收进去，再拉一下出来。 */
    function WorkspaceDrawer() {
      const store = useDrawerStore();
      const [selected, setSelected] = useState(null);
      const [editing, setEditing] = useState(null);
      const [saving, setSaving] = useState(false);
      const [size, setSize] = useState({ w: DRAWER_DEFAULT - 2, h: DESIGN_H });
      const canvasRef = useRef(null);
      const data = store.data;
      const nodes = (data && Array.isArray(data.nodes)) ? data.nodes : [];
      const changes = (data && Array.isArray(data.changes)) ? data.changes : [];

      // 打开时补一次数据；超过 20 秒的旧数据也重取
      useEffect(() => {
        if (!store.open) return;
        const stale = !store.data || Date.now() - store.loadedAt > 20000;
        if (stale) loadWorkspace(drawerStore.sessionId);
      }, [store.open, store.sessionId]);

      useEffect(() => {
        if (store.open) return;
        setSelected(null);
        setEditing(null);
      }, [store.open]);

      useEffect(() => {
        if (!store.open || store.view !== 'graph') return undefined;
        const el = canvasRef.current;
        if (!el) return undefined;
        const measure = () => {
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) return;
          setSize(prev => (Math.abs(prev.w - rect.width) < 2 && Math.abs(prev.h - rect.height) < 2)
            ? prev
            : { w: Math.round(rect.width), h: Math.round(rect.height) });
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
      }, [store.open, store.view, store.width, data]);

      const toggle = useCallback(() => {
        const next = !drawerStore.open;
        drawerPatch({ open: next });
        persistDrawer();
        if (next && (!drawerStore.data || Date.now() - drawerStore.loadedAt > 20000)) {
          loadWorkspace(drawerStore.sessionId);
        }
      }, []);

      const startResize = useCallback(event => {
        if (event.preventDefault) event.preventDefault();
        const startX = event.clientX;
        const startW = drawerStore.width;
        const onMove = moveEvent => {
          drawerPatch({ width: clampDrawer(startW + (startX - moveEvent.clientX)) });
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          persistDrawer();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      }, []);

      const patchNode = useCallback((id, patch) => {
        const base = drawerStore.data;
        if (!base) return;
        drawerPatch({
          data: {
            ...base,
            nodes: (base.nodes || []).map(node => node.id === id ? { ...node, ...patch } : node),
            changes: (base.changes || []).map(change => change.id === id ? { ...change, ...patch } : change)
          }
        });
      }, []);

      const dropNode = useCallback(id => {
        const base = drawerStore.data;
        if (!base) return;
        drawerPatch({
          data: {
            ...base,
            nodes: (base.nodes || []).filter(node => node.id !== id),
            changes: (base.changes || []).filter(change => change.id !== id)
          }
        });
        setSelected(null);
      }, []);

      const saveEdit = useCallback(() => {
        if (!editing || saving) return;
        setSaving(true);
        api('update', {
          id: editing.id,
          expectedRev: editing.rev,
          patch: { title: editing.title, status: editing.status, body: editing.body }
        }).then(result => {
          const item = result.item;
          patchNode(item.id, {
            title: item.title,
            status: item.status,
            statusLabel: statusLabel(item.status),
            rev: item.rev,
            body: item.body,
            changed: true
          });
          setEditing(null);
        }).catch(() => {}).finally(() => setSaving(false));
      }, [editing, saving, patchNode]);

      const rollback = useCallback(node => {
        if (!node || !node.previousRev) return;
        api('rollback', { id: node.id, rev: node.previousRev }).then(result => {
          const item = result.item;
          patchNode(item.id, {
            title: item.title,
            status: item.status,
            statusLabel: statusLabel(item.status),
            rev: item.rev,
            body: item.body
          });
        }).catch(() => {});
      }, [patchNode]);

      const removeNode = useCallback(node => {
        if (!node || !node.id) return;
        api('delete', { id: node.id }).then(() => dropNode(node.id)).catch(() => {});
      }, [dropNode]);

      const focus = nodes.find(node => node.id === selected) || null;

      const graph = () => {
        const shown = nodes.slice(0, MAX_NODES);
        const restCount = nodes.length - shown.length;
        const scale = Math.max(0.62, Math.min(1.35, Math.min(size.w / DESIGN_W, size.h / DESIGN_H)));
        const cx = size.w / 2;
        const cy = size.h / 2;
        const selfW = Math.min(190, Math.max(140, size.w * 0.42));
        const selfH = 58;
        const placed = shown.map((node, index) => {
          const slot = SLOTS[Math.min(index, SLOTS.length - 1)];
          const rad = (slot.deg * Math.PI) / 180;
          const dim = nodeSize(index);
          return {
            node, index, w: dim.w, h: dim.h,
            x: cx + slot.r * scale * Math.cos(rad),
            y: cy - slot.r * scale * Math.sin(rad)
          };
        });
        return h('div', { className: 'skd-canvas', ref: canvasRef },
          h('svg', null, placed.map(box => h('line', {
            key: 'l' + box.node.id,
            x1: cx, y1: cy, x2: box.x, y2: box.y,
            stroke: box.node.changed ? '#2563eb' : '#cbd3e0',
            strokeWidth: (0.8 + box.node.w * 1.4).toFixed(2),
            strokeOpacity: (0.3 + box.node.w * 0.6).toFixed(2)
          }))),
          h('div', {
            className: 'skd-self',
            style: { left: cx - selfW / 2, top: cy - selfH / 2, width: selfW, height: selfH }
          },
            h('div', { className: 'skd-self-top' },
              h('span', { className: 'skd-kb', style: { background: '#2563eb' } }, '话'),
              h('span', { className: 'skd-self-title', title: (data && data.topic) || '' }, (data && data.topic) || '本会话')
            ),
            h('div', { className: 'skd-self-sub' }, nodes.length + ' 条相关 · 本会话')
          ),
          placed.map(box => h('div', {
            key: box.node.id,
            className: 'skd-node' + (selected === box.node.id ? ' sel' : ''),
            style: {
              left: box.x - box.w / 2, top: box.y - box.h / 2,
              width: box.w, height: box.h,
              borderRadius: box.index < 3 ? 10 : 8
            },
            title: box.node.title,
            onClick: () => setSelected(box.node.id === selected ? null : box.node.id)
          },
            h('span', { className: 'skd-kb', style: { background: KIND_COLOR[box.node.kind] || '#94a3b8' } }, KIND_CHAR[box.node.kind] || '卡'),
            h('span', { className: 'tx', style: { fontSize: nodeFont(box.index) } }, box.node.title),
            h('span', { className: 'skd-dot', style: { background: STATUS_COLOR[box.node.status] || '#9aa1ad' } })
          )),
          restCount > 0 ? h('div', { className: 'skd-more' }, '＋ ' + restCount + ' 条在列表里') : null
        );
      };

      const row = node => h('div', {
        key: node.id,
        className: 'skd-row' + (selected === node.id ? ' sel' : ''),
        onClick: () => setSelected(node.id === selected ? null : node.id)
      },
        h('div', { className: 'skd-row-t' },
          h('span', null, KIND_CHAR[node.kind] || '卡'),
          h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, node.title)
        ),
        h('div', { className: 'skd-row-s' },
          node.statusLabel + ' · ' + (node.scope || '未定范围')
          + (node.changed ? ' · 本轮改动' : '')
          + (node.reason && !node.changed ? ' · ' + node.reason : '')
        )
      );

      const list = () => h('div', { className: 'skd-list' },
        h('div', { className: 'skd-sect' }, h('span', null, '本轮改动'), h('span', { className: 'skd-sect-x' }, changes.length ? changes.length + ' 条' : '无')),
        changes.length === 0
          ? h('div', { className: 'skd-empty' }, '本轮没改看板。')
          : changes.map(row),
        h('div', { className: 'skd-sect' }, h('span', null, '相关条目'), h('span', { className: 'skd-sect-x' }, nodes.length ? nodes.length + ' 条' : null)),
        h('div', { className: 'skd-terms' },
          '话题：' + (((data && data.terms) && data.terms.length) ? data.terms.join(' · ') : '（没有命中词）')),
        nodes.length === 0
          ? h('div', { className: 'skd-empty' }, '看板上还没有和这段对话相关的条目。\n让我把结论记一条，下次这里就有东西。')
          : nodes.map(row)
      );

      const sheet = () => {
        if (!focus) return null;
        if (editing && editing.id === focus.id) {
          return h('div', { className: 'skd-sheet' },
            h('div', { className: 'k' }, '编辑 · ' + editing.id),
            h('div', { className: 'skd-edit' },
              h('input', {
                value: editing.title,
                placeholder: '标题',
                onChange: e => setEditing({ ...editing, title: e.target.value })
              }),
              h('select', {
                value: editing.status,
                onChange: e => setEditing({ ...editing, status: e.target.value })
              }, STATUSES.map(s => h('option', { key: s.id, value: s.id }, s.label))),
              h('textarea', {
                value: editing.body,
                placeholder: '正文：第一行是结论',
                onChange: e => setEditing({ ...editing, body: e.target.value })
              }),
              h('div', { className: 'skd-acts' },
                h('button', { className: 'skd-b primary', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存'),
                h('button', { className: 'skd-b', onClick: () => setEditing(null) }, '取消')
              )
            )
          );
        }
        return h('div', { className: 'skd-sheet' },
          h('div', { className: 'k' }, '卡片 · ' + focus.id),
          h('h3', null, focus.title),
          h('div', { className: 'skd-pills' },
            h('span', { className: 'skd-pill' },
              h('span', { className: 'd', style: { background: STATUS_COLOR[focus.status] || '#9aa1ad' } }),
              focus.statusLabel
            ),
            h('span', { className: 'skd-pill' }, kindLabel(focus.kind)),
            h('span', { className: 'skd-pill' }, focus.scope || '未定范围'),
            h('span', { className: 'skd-pill' }, 'r' + focus.rev),
            focus.changed ? h('span', { className: 'skd-pill' }, '本轮改动') : null
          ),
          h('p', null, focus.body ? displayContent(focus.body) : '（没有正文）'),
          focus.historyLine ? h('p', { style: { fontSize: 11.5, opacity: .8 } }, focus.historyLine) : null,
          h('div', { className: 'skd-acts' },
            h('button', {
              className: 'skd-b primary',
              onClick: () => setEditing({
                id: focus.id, rev: focus.rev, title: focus.title, status: focus.status, body: focus.body || ''
              })
            }, '编辑'),
            focus.changed && focus.previousRev
              ? h('button', { className: 'skd-b', onClick: () => rollback(focus) }, '回滚')
              : null,
            focus.changed && focus.created
              ? h('button', { className: 'skd-b danger', onClick: () => removeNode(focus) }, '删除')
              : null,
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'skd-b', onClick: () => setSelected(null) }, '收起')
          )
        );
      };

      return h('div', { style: { pointerEvents: 'none' } },
        h('style', null, WS_CSS),
        h('div', { className: 'skd-panel' + (store.open ? ' open' : ''), style: { width: store.width } },
          h('div', { className: 'skd-grip', onMouseDown: startResize, title: '拖动调整宽度' }),
          h('button', {
            className: 'skd-handle',
            onClick: toggle,
            title: store.open ? '收起工作区' : '展开工作区'
          },
            nodes.length ? h('span', { className: 'skd-badge' }, String(nodes.length)) : null,
            h('span', { className: 'ch' }, store.open ? '›' : '‹')
          ),
          h('div', { className: 'skd-top' },
            h('span', { className: 'skd-topic', title: (data && data.topic) || '' },
              store.loading ? '读取中…' : ((data && data.topic) || '本会话')),
            h('span', { className: 'skd-meta' }, nodes.length ? nodes.length + ' 条' : ''),
            h('span', { className: 'skd-grow' }),
            h('div', { className: 'skd-seg' },
              h('button', { className: store.view === 'graph' ? 'on' : '', onClick: () => drawerPatch({ view: 'graph' }) }, '图'),
              h('button', { className: store.view === 'list' ? 'on' : '', onClick: () => drawerPatch({ view: 'list' }) }, '列')
            ),
            h('button', {
              className: 'skd-icon',
              title: '重新检索',
              onClick: () => loadWorkspace(drawerStore.sessionId)
            }, '⟳')
          ),
          store.error
            ? h('div', { className: 'skd-empty' }, store.error)
            : !store.open
              ? null
              : !data
                ? h('div', { className: 'skd-empty' }, '读取中…')
                : h('div', { className: 'skd-body' },
                  store.view === 'graph' ? graph() : list()
                ),
          sheet()
        )
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'saibo-kanban',
          order: -10,
          label: '看板'
        }, Panel));

        // 只为拿会话 id，不渲染
        try {
          ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'saibo-kanban-session',
            order: 90
          }, SessionAnchor));
        } catch (error) {
          console.warn('saibo-kanban: 挂会话锚点失败', error);
        }

        const rightApi = ctx.get('sidebarRight');
        if (rightApi && rightApi.mounted) {
          sessionFallback = () => {
            try { return rightApi.mounted.getSnapshot() || ''; } catch { return ''; }
          };
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'saibo-workspace-drawer',
          order: 41,
          label: '工作区'
        }, WorkspaceDrawer));
      }
    };
  }
});
