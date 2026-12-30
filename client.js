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

    function Panel(props) {
      const sessionId = props && props.sessionId ? props.sessionId : '';
      const workspaceId = props && props.workspaceId ? props.workspaceId : '';
      const pulse = props && Number.isFinite(props.pulse) ? props.pulse : 0;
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
      const [laneOpen, setLaneOpen] = useState(() => new Set());
      const [queueOpen, setQueueOpen] = useState(false);
      const [doneOpen, setDoneOpen] = useState(false);
      const [relinkTo, setRelinkTo] = useState('');
      const fileRef = useRef(null);
      const toastTimer = useRef(null);

      const say = useCallback(msg => {
        setToast(msg);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 2600);
      }, []);

      const load = useCallback(async () => {
        try {
          const r = await api('board', workspaceId ? { workspaceId } : { sessionId });
          setData(r);
          setError('');
        } catch (e) { setError(e.message); }
      }, [sessionId, workspaceId]);

      // pulse：服务端推的台账变更——原地刷数据，不重挂组件（滚动/展开态都保住）
      useEffect(() => { load(); }, [load, pulse]);

      // 轮询：后台管线（回扫、收纳、发卡）有动作时板自己跟上
      useEffect(() => {
        const timer = setInterval(load, 15000);
        return () => clearInterval(timer);
      }, [load]);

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
      const laneDefs = data && Array.isArray(data.lanes) ? data.lanes : [];
      const stats = data && data.stats ? data.stats : { doneToday: 0, doneLane: 0, doneTotal: 0 };
      const queue = data && Array.isArray(data.queue) ? data.queue : [];
      const doneRecent = data && Array.isArray(data.doneRecent) ? data.doneRecent : [];

      const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return items;
        return items.filter(i =>
          (i.title + ' ' + (i.scope || '') + ' ' + i.id + ' ' + (i.body || '')).toLowerCase().includes(q));
      }, [items, query]);

      const lanes = useMemo(() => {
        const byLane = new Map();
        for (const item of visible) {
          if (!byLane.has(item.lane)) byLane.set(item.lane, []);
          byLane.get(item.lane).push(item);
        }
        return laneDefs.map(def => ({ ...def, items: byLane.get(def.id) || [] }));
      }, [visible, laneDefs]);

      const openDetail = useCallback(async id => {
        setBodyEditing(false);
        try { setDetail(await api('get', { id })); }
        catch (e) { setError(e.message); }
      }, []);

      const update = useCallback((id, rev, patch) => run(
        () => api('update', { id, expectedRev: rev, patch }),
        '已保存'
      ), [run]);

      const setStatus = useCallback((item, status) => {
        if (item.status === status) return;
        update(item.id, item.rev, { status });
      }, [update]);

      const toggleRack = useCallback(laneId => setRackOpen(prev => {
        const next = new Set(prev);
        if (next.has(laneId)) next.delete(laneId); else next.add(laneId);
        return next;
      }), []);

      const cardView = (item, draggable) => h('div', {
        key: item.id, className: 'sk-card', draggable: draggable !== false,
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
        const stats = FLOW_COLS.map(s => {
          const n = lane.items.filter(i => i.status === s).length;
          return n ? statusLabel(s) + ' ' + n : '';
        }).filter(Boolean).join(' · ');
        // 沾边车间：收起态只露标题和计数，点开看对面的板（只读，料是那边的）
        if (lane.kind === 'related') {
          const shown = laneOpen.has(lane.id);
          return h('div', { key: lane.id, className: 'sk-lane related' },
            h('div', { className: 'sk-lane-head', style: { cursor: 'pointer' },
              onClick: () => setLaneOpen(prev => {
                const next = new Set(prev);
                if (next.has(lane.id)) next.delete(lane.id); else next.add(lane.id);
                return next;
              }) },
              h('span', null, shown ? '▾ ' : '▸ '),
              h('span', { className: 'sk-lane-name' }, '沾边 · ' + lane.title),
              h('span', { className: 'sk-lane-stats' }, stats || '看对面的板')
            ),
            shown ? h('div', { className: 'sk-board' },
              FLOW_COLS.map(s => {
                const list = lane.items.filter(i => i.status === s);
                return h('div', { key: s, className: 'sk-col' },
                  h('div', { className: 'sk-col-head' }, statusLabel(s), h('span', { style: { marginLeft: 'auto' } }, String(list.length))),
                  h('div', { className: 'sk-col-body' }, list.map(item => cardView(item, false)))
                );
              })
            ) : null
          );
        }
        return h('div', { key: lane.id || 'orphan', className: 'sk-lane' },
          h('div', { className: 'sk-lane-head' },
            h('span', { className: 'sk-lane-name' }, lane.title),
            h('span', { className: 'sk-lane-stats' }, stats)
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
                  if (item.lane !== lane.id) { say('卡只在自己这道里流转'); return; }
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
          '今日成 ', h('b', null, String(stats.doneToday)), ' · 本道 ', h('b', null, String(stats.doneLane)), ' · 全区 ', h('b', null, String(stats.doneTotal))),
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

      const scopeOptions = useMemo(() => {
        const set = new Set();
        for (const i of items) if (i.scope) set.add(i.scope);
        return [...set].sort();
      }, [items]);

      const openCard = id => api('get', { id }).then(d => setDetail(d)).catch(e => setError(e.message));
      const drawer = detail ? h('div', { className: 'sk-drawer' },
        h('div', { className: 'sk-drawer-head' },
          h('span', { style: { fontWeight: 600, flex: 1 } }, detail.item.title),
          h('button', { className: 'sk-btn', onClick: () => setDetail(null) }, '关闭')
        ),
        h('div', { className: 'sk-drawer-body' },
          // 当下：卡面 = 会散签名产物，只读——写它也活不过下次签名
          h('div', { className: 'sk-field' },
            h('label', null, '当下'),
            h('div', { className: 'sk-body-text' },
              (STATUSES.find(s => s.id === detail.item.status) || {}).label || detail.item.status,
              detail.item.scope ? ' · ' + detail.item.scope : ''),
            detail.item.body ? h('div', { className: 'sk-body-text' }, detail.item.body) : null,
            detail.item.source && detail.item.source.meetingId
              ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)' } },
                '出自会「' + (detail.item.source.topic || detail.item.source.meetingId) + '」')
              : null),
          // 卡链：同一篇故事的全章——当前卡亮在自己的指针位上
          detail.chain && detail.chain.length ? h('div', { className: 'sk-field' },
            h('label', null, '卡链'),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5 } },
              detail.chain.map((c, i) => h('a', {
                key: i,
                style: {
                  cursor: 'pointer',
                  fontWeight: c.current ? 650 : 400,
                  color: c.current
                    ? 'var(--dsw-alias-accent,#d97706)'
                    : (c.archived ? 'var(--dsw-alias-label-tertiary,#9ca3af)' : 'inherit')
                },
                onClick: () => openCard(c.id)
              }, (c.current ? '▸ ' : '  ') + c.title + '（' + statusLabel(c.status) + '）')))
          ) : null,
          // 插链手术：孤儿并进链、错链摘针——本卡指到目标前驱，原后继自动让位
          h('div', { className: 'sk-field' },
            h('label', null, '链指针'),
            h('div', { style: { display: 'flex', gap: 6, fontSize: 12.5 } },
              h('select', {
                style: { flex: 1, fontSize: 12, padding: '3px 4px' },
                value: relinkTo,
                onChange: e => setRelinkTo(e.target.value)
              },
                h('option', { value: '' }, '（不指任何人 = 摘链/独立成链）'),
                lanes.flatMap(l => l.items)
                  .filter(c => c.id !== detail.item.id)
                  .map(c => h('option', { key: c.id, value: c.id },
                    statusLabel(c.status) + ' · ' + c.title + '（' + c.id + '）'))),
              h('button', {
                className: 'sk-btn',
                onClick: () => api('relink', { id: detail.item.id, prevCard: relinkTo.trim() || null })
                  .then(r => {
                    if (r && r.ok === false) { setError(r.error || '接链失败'); return; }
                    setRelinkTo('');
                    return api('get', { id: detail.item.id }).then(d => { setDetail(d); return load(); });
                  })
                  .catch(e => setError(e.message))
              }, '接'))) ,
          // 鉴命中：出生时撞上的先例原文（搁+戒贴）——料摆着，判断在人
          detail.item.precedents && detail.item.precedents.length
            ? h('div', { className: 'sk-field' },
                h('label', null, '鉴'),
                detail.item.precedents.map((p, i) => h('div', {
                  key: i, className: 'sk-body-text',
                  style: { borderLeft: '3px solid var(--dsw-alias-accent,#d97706)', paddingLeft: 8, marginBottom: 6 }
                }, h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary,#6b7280)' } },
                    '[' + p.kind + ' ' + p.score + '] '), p.text)))
            : null,
          // 会散待签案情：人看得见判官在判什么
          detail.pendingJudge ? h('div', { className: 'sk-field' },
            h('label', null, '会散案情（待签名）'),
            h('div', { className: 'sk-body-text', style: { fontSize: 12.5 } },
              '会「' + (detail.pendingJudge.topic || '') + '」'
              + (detail.pendingJudge.prevCardName
                ? ' · 撞中前卡「' + detail.pendingJudge.prevCardName + '」' : ''),
            ),
          ) : null,
          // 人手动作：挪状态（含完结回盒）——改卡面的名/体/归属不在这，那是流水的活
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('select', {
              className: 'sk-sel', value: detail.item.status,
              onChange: e => setStatus(detail.item, e.target.value)
            }, STATUSES.map(s => h('option', { key: s.id, value: s.id },
              s.id === 'done' ? '已完成（回盒出板）' : s.label))),
            !(detail.item.source && detail.item.source.ref)
              ? h('select', {
                className: 'sk-sel', value: detail.item.kind,
                onChange: e => update(detail.item.id, detail.item.rev, { kind: e.target.value })
              }, KINDS.map(k => h('option', { key: k.id, value: k.id }, k.label)))
              : null),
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
          !(detail.item.source && detail.item.source.ref)
            ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l1,#e6e7eb)' } },
              h('button', { className: 'sk-btn danger', onClick: () => setDel(detail.item) }, '删除这条'))
            : null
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
          !data ? h('div', { className: 'sk-empty' }, '读取中…')
            : lanes.length === 0 ? h('div', { className: 'sk-empty' }, '板上还没有活卡。聊起来，事目长出稿卡自然发出来。')
              : lanes.map(laneView),
          queue.length ? h('div', { className: 'sk-rack' },
            h('div', { className: 'sk-rack-bar', onClick: () => setQueueOpen(v => !v) },
              h('span', null, queueOpen ? '▾' : '▸'),
              h('span', null, '排队 ' + queue.length + '（工单按与在办事项的相关度排序，工位空了自动补进来）')
            ),
            queueOpen ? h('div', { className: 'sk-rack-list' },
              queue.slice(0, 30).map(item => h('div', {
                key: item.ref, className: 'sk-rack-card'
              },
                h('div', null, item.title),
                h('div', { className: 'm' }, (item.status || '') + ' · ' + item.ref)
              ))
            ) : null
          ) : null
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
      .skw-empty { padding:20px 12px; text-align:center; color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; line-height:1.6; white-space:pre-line; }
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

    function loadWorkspace(sessionId, workspaceId) {
      if (!sessionId && !workspaceId) { wsPatch({ loading: false, error: '还没有打开的会话', data: null }); return; }
      wsPatch({ loading: true, error: '' });
      api('workspace', workspaceId ? { workspaceId } : { sessionId })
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

    /** 一轮结束时挂在动作行上面的工作区——就是这块车间的看板。 */
    function TurnWorkspaceTail(props) {
      const sessionId = props && props.sessionId ? props.sessionId : '';
      const seq = props && Number.isFinite(props.seq) ? props.seq : NaN;
      const pulse = props && Number.isFinite(props.pulse) ? props.pulse : 0;
      const workspaceId = props && props.workspaceId ? props.workspaceId : '';
      const wsList = props && Array.isArray(props.wsList) ? props.wsList : null;
      const onPickWorkspace = props && typeof props.onPickWorkspace === 'function' ? props.onPickWorkspace : null;
      const key = workspaceId || sessionId;   // 手动钉的车间优先于会话归属
      const store = useWsStore();
      const isLatest = useLatestTurn(sessionId, seq);

      const [refreshing, setRefreshing] = useState(false);
      const [consolidating, setConsolidating] = useState(false);
      const noteTimer = useRef(null);

      const data = store.data;

      useEffect(() => {
        if (!key) return;
        if (wsStore.key !== key) {
          wsPatch({ key, sessionId, data: null, loadedAt: 0, error: '' });
          loadWorkspace(sessionId, workspaceId);
          return;
        }
        if (!wsStore.data && !wsStore.loading) loadWorkspace(sessionId, workspaceId);
      }, [key]);

      // 台账变更推送（pulse）：工作区数据原地刷新
      useEffect(() => {
        if (key && wsStore.key === key) loadWorkspace(sessionId, workspaceId);
      }, [pulse]);

      // 回扫/收纳在后台跑，轮询让进度和发卡自己浮上来
      useEffect(() => {
        if (!store.open || !key) return;
        const timer = setInterval(() => loadWorkspace(sessionId, workspaceId), 15000);
        return () => clearInterval(timer);
      }, [key, store.open]);

      const toggle = useCallback(() => {
        const next = !wsStore.open;
        wsPatch({ open: next });
        saveOpenPref(next);
        if (next && (!wsStore.data || Date.now() - wsStore.loadedAt > 20000)) loadWorkspace(sessionId, workspaceId);
      }, [key]);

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
            flashNote((result && result.note) || '收纳完', 6000);
          })
          .catch(error => flashNote('收纳没成：' + ((error && error.message) || ''), 8000))
          .finally(() => setConsolidating(false));
      }, [sessionId, consolidating, flashNote]);

      const refreshFocus = useCallback(() => {
        if (!sessionId) return;
        setRefreshing(true);
        api('workspace.summarize', { sessionId })
          .then(() => {
            flashNote('回扫开始了：没收过的轮次一轮一轮补，板上见', 8000);
            loadWorkspace(sessionId, workspaceId);
          })
          .catch(error => flashNote('刷新失败：' + ((error && error.message) || ''), 8000))
          .finally(() => setRefreshing(false));
      }, [sessionId, flashNote]);

      if (!isLatest) return null;
      if (!store.open && !data) return null;

      return h('div', { className: 'skw-tail' },
        h('style', null, WS_CSS),
        h('div', { className: 'skw-box' },
          h('div', { className: 'skw-box-bar' },
            h('span', { className: 'skw-label' }, '工作区 · '),
            // 显示名源头化：proj 显项目目录真名，sess 显会话名——只读，不编辑；
            // 宿主递了车间名单+换车间回调就是切换器，没有就退成只读文本
            wsList && onPickWorkspace
              ? h('select', {
                className: 'skw-label', value: data && data.workspace ? data.workspace.id : '',
                style: { fontWeight: 600, font: 'inherit', color: 'inherit', background: 'transparent', border: '0', outline: 'none', maxWidth: '240px', cursor: 'pointer' },
                onChange: e => onPickWorkspace(e.target.value)
              },
                h('option', { value: '' }, '跟随会话'),
                wsList.map(ws => h('option', { key: ws.id, value: ws.id }, ws.name || ws.title || ws.id)))
              : h('span', { className: 'skw-label', style: { fontWeight: 600 } },
                data && data.workspace && (data.workspace.name || data.workspace.title) || '（未命名）'),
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
            data && data.sweep ? h('span', { className: 'skw-hint' },
              '回扫 ' + data.sweep.done + '/' + data.sweep.total) : null,
            data && data.pack && !data.sweep ? h('span', { className: 'skw-hint' },
              data.pack.stage) : null,
            h('span', { className: 'skw-grow' }),
            store.note ? h('span', { className: 'skw-hint', style: { color: 'var(--dsw-alias-state-warn-primary,#b45309)' } }, store.note) : null,
            h('button', {
              type: 'button',
              className: 'skw-switch' + (store.open ? ' on' : ''),
              onClick: toggle,
              title: store.open ? '关：收起看板' : '开：展开看板',
              'aria-label': store.open ? '关' : '开'
            }, h('span', { className: 'knob' }))
          ),
          store.open ? h('div', { className: 'skw-body' }, h(Panel, { sessionId, workspaceId, pulse })) : null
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
