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
      .sk-drafts { display:flex; flex-direction:column; gap:8px; max-width:720px; }
      .sk-draft-row { padding:10px 12px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:9px; background:var(--dsw-alias-bg-layer-1,#fff); cursor:pointer; }
      .sk-draft-row:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); }
      .sk-draft-row.editing { cursor:default; display:flex; flex-direction:column; gap:7px; }
      .sk-draft-in { font:inherit; font-weight:600; padding:6px 8px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:6px; }
      .sk-draft-ta { font:inherit; font-size:12.5px; line-height:1.5; min-height:74px; padding:6px 8px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:6px; resize:vertical; }
      .sk-draft-acts { display:flex; gap:6px; }
      .sk-draft-t { font-size:13px; font-weight:600; }
      .sk-draft-s { margin-top:2px; font-size:12px; color:var(--dsw-alias-label-secondary,#6b7280); overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; }
      .sk-draft-m { margin-top:4px; font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-draft-empty { padding:28px 8px; color:var(--dsw-alias-label-secondary,#6b7280); font-size:12.5px; line-height:1.8; }
      .sk-draft-tip { font-size:12px; line-height:1.7; color:var(--dsw-alias-label-secondary,#6b7280); margin-bottom:10px; }
      .sk-draft-empty-t { font-size:13.5px; font-weight:600; color:var(--dsw-alias-label-primary,#17181a); margin-bottom:4px; }
      .sk-docs { display:flex; gap:14px; height:calc(100vh - 220px); min-height:320px; }
      .sk-doclist { width:280px; flex:none; overflow:auto; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:10px; background:var(--dsw-alias-bg-layer-1,#fff); padding:6px; }
      .sk-docrow { padding:8px 10px; border-radius:8px; cursor:pointer; }
      .sk-docrow:hover { background:var(--dsw-alias-bg-layer-2,#f5f7fb); }
      .sk-docrow.on { background:rgba(37,99,235,.09); }
      .sk-doc-t { font-size:13px; font-weight:600; line-height:1.4; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; }
      .sk-doc-m { margin-top:3px; font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-docmain { flex:1; min-width:0; display:flex; flex-direction:column; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:10px; background:var(--dsw-alias-bg-layer-1,#fff); overflow:hidden; }
      .sk-docbar { display:flex; align-items:center; gap:8px; padding:8px 10px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .sk-docid { font-family:ui-monospace,Consolas,monospace; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-docstate { font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); }
      .sk-docedit { flex:1; min-height:0; width:100%; border:0; outline:none; resize:none; padding:12px 14px; font:400 13px/1.7 ui-monospace,Consolas,"Microsoft YaHei",monospace; background:transparent; color:inherit; }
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
      const [docs, setDocs] = useState([]);
      const [docSel, setDocSel] = useState('');
      const [docBody, setDocBody] = useState('');
      const [docDirty, setDocDirty] = useState(false);
      const [docBusy, setDocBusy] = useState(false);
      const [docTick, setDocTick] = useState(0);
      const [drafts, setDrafts] = useState([]);
      const [draftTick, setDraftTick] = useState(0);
      const [draftEdit, setDraftEdit] = useState(null);
      const [savingDraft, setSavingDraft] = useState(false);
      const fileRef = useRef(null);
      const toastTimer = useRef(null);

      const say = useCallback(msg => {
        setToast(msg);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 2600);
      }, []);

      // 草稿箱：工作区台账里 state=draft 的那几条，中心卡就是它
      useEffect(() => {
        if (view !== 'drafts') return undefined;
        let alive = true;
        api('drafts.list')
          .then(result => { if (alive) setDrafts(result.drafts || []); })
          .catch(() => { if (alive) setDrafts([]); });
        return () => { alive = false; };
      }, [view, draftTick]);

      useEffect(() => {
        if (view !== 'docs') return undefined;
        let alive = true;
        api('docs.list')
          .then(result => { if (alive) setDocs((result.docs || []).filter(doc => (doc.state || 'shelved') !== 'draft')); })
          .catch(() => { if (alive) setDocs([]); });
        return () => { alive = false; };
      }, [view, docTick]);

      const openDoc = useCallback(id => {
        api('docs.get', { id })
          .then(doc => {
            setDocSel(id);
            setDocBody(doc.body || '');
            setDocDirty(false);
          })
          .catch(error => say(error.message));
      }, [say]);

      const saveDoc = useCallback(() => {
        if (!docSel || docBusy) return;
        setDocBusy(true);
        api('docs.save', { id: docSel, body: docBody })
          .then(() => { setDocDirty(false); setDocTick(v => v + 1); say('已保存'); })
          .catch(error => say(error.message))
          .finally(() => setDocBusy(false));
      }, [docSel, docBody, docBusy, say]);

      const saveDraft = useCallback(() => {
        if (!draftEdit || savingDraft) return;
        setSavingDraft(true);
        api('workspace.save', { id: draftEdit.id, title: draftEdit.title, summary: draftEdit.summary })
          .then(() => { setSavingDraft(false); setDraftEdit(null); setDraftTick(v => v + 1); say('已保存'); })
          .catch(error => { setSavingDraft(false); say(error.message); });
      }, [draftEdit, savingDraft, say]);

      const openDraftDoc = useCallback(docId => {
        if (!docId) return;
        setView('docs');
        setDocTick(v => v + 1);
        setTimeout(() => openDoc(docId), 60);
      }, [openDoc]);

      const load = useCallback(async () => {
        try {
          const r = await api('list');
          setItems(r.items);
          setError('');
        } catch (e) { setError(e.message); }
      }, []);

      useEffect(() => { if (view !== 'docs') load(); }, [view, load]);

      // 切回窗口时刷一次：工作区那边刚写完的记录能立刻看到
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
          ['drafts', 'docs', 'board', 'table'].map(v => h('button', {
            key: v, className: 'sk-tab' + (view === v ? ' on' : ''),
            onClick: () => setView(v)
          }, v === 'drafts' ? '草稿箱' : v === 'docs' ? '搁置' : v === 'board' ? '看板' : '表格'))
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
      if (view === 'drafts') {
        content = h('div', { className: 'sk-drafts' },
          drafts.length === 0
            ? h('div', { className: 'sk-draft-empty' },
              h('div', { className: 'sk-draft-tip' }, '工作区右上角的 ⟳ 会按这轮对话重新总结一张中心卡。'),
              h('div', { className: 'sk-draft-empty-t' }, '还没有工作区'),
              h('div', null, '告诉我要做什么，这段对话就会变成一个工作区——中间的卡片就是它。'))
            : drafts.map(draft => (draftEdit && draftEdit.id === draft.id)
              ? h('div', { key: draft.id, className: 'sk-draft-row editing' },
                h('input', {
                  className: 'sk-draft-in',
                  value: draftEdit.title,
                  placeholder: '标题',
                  onChange: e => setDraftEdit({ ...draftEdit, title: e.target.value })
                }),
                h('textarea', {
                  className: 'sk-draft-ta',
                  value: draftEdit.summary,
                  placeholder: '摘要：这件事是什么、做到哪一步',
                  onChange: e => setDraftEdit({ ...draftEdit, summary: e.target.value })
                }),
                h('div', { className: 'sk-draft-acts' },
                  h('button', {
                    className: 'sk-btn primary',
                    disabled: savingDraft,
                    onClick: saveDraft
                  }, savingDraft ? '保存中…' : '保存'),
                  h('button', { className: 'sk-btn', onClick: () => setDraftEdit(null) }, '取消'),
                  draft.docId
                    ? h('button', { className: 'sk-btn', onClick: () => openDraftDoc(draft.docId) }, '打开文档')
                    : null
                )
              )
              : h('div', {
                key: draft.id,
                className: 'sk-draft-row',
                onClick: () => setDraftEdit({ id: draft.id, title: draft.title || '', summary: draft.summary || '' })
              },
                h('div', { className: 'sk-draft-t' }, draft.title || draft.id),
                h('div', { className: 'sk-draft-s' }, (draft.summary || '').slice(0, 120)),
                h('div', { className: 'sk-draft-m' },
                  (draft.updatedAt ? new Date(draft.updatedAt).toLocaleString() : '') + ' · ' + draft.id)
              ))
        );
      } else if (view === 'docs') {
        content = h('div', { className: 'sk-docs' },
          h('div', { className: 'sk-doclist' },
            docs.length === 0
              ? h('div', { className: 'sk-empty' }, '还没有文档。\n在每轮回复末尾的工作区里点「搁置」，这段就会存成一篇 md。')
              : docs.map(doc => h('div', {
                key: doc.id,
                className: 'sk-docrow' + (docSel === doc.id ? ' on' : ''),
                onClick: () => openDoc(doc.id)
              },
                h('div', { className: 'sk-doc-t' }, doc.title || doc.id),
                h('div', { className: 'sk-doc-m' },
                  (doc.time ? new Date(doc.time).toLocaleString() : '') + ' · ' + (doc.bytes || 0) + ' 字节')
              ))
          ),
          h('div', { className: 'sk-docmain' },
            docSel
              ? h('div', { className: 'sk-docbar' },
                h('span', { className: 'sk-docid' }, docSel),
                h('span', { className: 'sk-docstate' }, docDirty ? '未保存' : '已保存'),
                h('span', { style: { flex: 1 } }),
                h('button', {
                  className: 'sk-btn primary',
                  disabled: docBusy || !docDirty,
                  onClick: saveDoc
                }, docBusy ? '保存中…' : '保存')
              )
              : null,
            docSel
              ? h('textarea', {
                className: 'sk-docedit',
                value: docBody,
                spellCheck: false,
                onChange: event => { setDocBody(event.target.value); setDocDirty(true); }
              })
              : h('div', { className: 'sk-empty' }, '左边选一篇')
          )
        );
      } else if (view === 'table') {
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
      .skw-seg { display:inline-flex; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; overflow:hidden; }
      .skw-seg button { border:0; background:transparent; color:var(--dsw-alias-label-secondary,#6b7280); font:inherit; font-size:11px; padding:1px 8px; cursor:pointer; }
      .skw-seg button + button { border-left:1px solid var(--dsw-alias-border-l1,#e6e7eb); }
      .skw-seg button.on { background:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skw-icon { border:0; background:transparent; color:var(--dsw-alias-label-secondary,#6b7280); cursor:pointer; font:inherit; font-size:12px; line-height:1; width:22px; height:22px; border-radius:6px; display:inline-flex; align-items:center; justify-content:center; flex:none; }
      .skw-icon:hover { background:var(--dsw-alias-bg-layer-2,#f3f4f6); color:var(--dsw-alias-label-primary,#17181a); }

      .skw-body { position:relative; display:flex; flex-direction:column; }
      .skw-canvas { position:relative; height:420px; }
.skw-canvas-wrap { display:flex; flex-direction:column; gap:6px; }
.skw-zoom { display:flex; align-items:center; gap:10px; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); padding:0 4px; }
.skw-zoom.warn { color:var(--dsw-alias-warning-primary,#b45309); }
.skw-zoom.full { color:var(--dsw-alias-danger-primary,#b91c1c); font-weight:600; }
.skw-bar { flex:1; height:6px; border-radius:999px; background:var(--dsw-alias-bg-layer-2,#eef0f4); overflow:hidden; }
.skw-bar-fill { height:100%; border-radius:999px; background:var(--dsw-alias-brand-primary,#2563eb); transition:width .2s ease; }
.skw-zoom.warn .skw-bar-fill { background:var(--dsw-alias-warning-primary,#f59e0b); }
.skw-zoom.full .skw-bar-fill { background:var(--dsw-alias-danger-primary,#dc2626); }
      .skw-canvas svg { position:absolute; inset:0; width:100%; height:100%; overflow:visible; }

      .skw-self { position:absolute; display:flex; flex-direction:column; justify-content:center; gap:2px; padding:0 11px; background:linear-gradient(180deg,#fff,#f7f9ff); border:1px solid var(--dsw-alias-brand-primary,#2563eb); border-radius:12px; box-shadow:0 8px 24px rgba(37,99,235,.18); }
      .skw-self-top { display:flex; align-items:center; gap:6px; width:100%; }
      .skw-self-title { font-weight:650; font-size:12.5px; line-height:1.3; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; }
      .skw-self.focus { justify-content:center; padding-top:0; gap:2px; }
      .skw-tip { position:absolute; z-index:6; background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l2,#d4d8e0); border-radius:10px; box-shadow:0 10px 26px rgba(16,24,40,.16); padding:9px 11px; pointer-events:none; }
      .skw-tip-t { font-size:12.5px; font-weight:650; line-height:1.35; }
      .skw-tip-b { margin-top:4px; font-size:11.5px; line-height:1.5; color:var(--dsw-alias-label-secondary,#4b5563); max-height:132px; overflow:hidden; white-space:pre-wrap; }
      .skw-tip-b.empty { color:var(--dsw-alias-label-tertiary,#9aa1ad); }
      .skw-tip-m { margin-top:6px; font-size:10.5px; color:var(--dsw-alias-label-tertiary,#9aa1ad); }

      .skw-node { position:absolute; display:flex; align-items:flex-start; gap:6px; padding:5px 13px 5px 7px; background:var(--dsw-alias-bg-layer-1,#fff); border:1px solid var(--dsw-alias-border-l2,#d4d8e0); border-radius:9px; box-shadow:0 1px 3px rgba(16,24,40,.05); cursor:pointer; transition:border-color .15s, box-shadow .15s; }
      .skw-node:hover { border-color:var(--dsw-alias-brand-primary,#2563eb); box-shadow:0 4px 14px rgba(16,24,40,.12); }
      .skw-node.sel { border-color:var(--dsw-alias-brand-primary,#2563eb); box-shadow:0 0 0 3px rgba(37,99,235,.15), 0 6px 18px rgba(37,99,235,.16); }
      .skw-node .tx { overflow:hidden; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; line-height:1.28; }
      .skw-kb { width:15px; height:15px; border-radius:4px; flex:none; display:inline-flex; align-items:center; justify-content:center; font-size:9px; font-weight:700; color:#fff; margin-top:1px; }
      .skw-dot { position:absolute; top:5px; right:5px; width:6px; height:6px; border-radius:50%; }
      .skw-more { position:absolute; left:50%; bottom:4px; transform:translateX(-50%); font-size:11px; color:var(--dsw-alias-label-secondary,#6b7280); }

      .skw-sheet { border-top:1px solid var(--dsw-alias-border-l1,#e6e7eb); padding:9px 12px 10px; max-height:260px; overflow:auto; }
      .skw-sheet .k { font-size:10.5px; color:var(--dsw-alias-label-secondary,#6b7280); letter-spacing:.3px; }
      .skw-sheet h3 { margin:4px 0 6px; font-size:13px; line-height:1.4; }
      .skw-pills { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px; }
      .skw-pill { display:inline-flex; align-items:center; gap:5px; padding:1px 7px; border-radius:999px; background:var(--dsw-alias-bg-layer-2,#f2f4f8); color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; }
      .skw-pill .d { width:6px; height:6px; border-radius:50%; }
      .skw-sheet p { margin:0 0 8px; font-size:12.5px; line-height:1.6; }
      .skw-acts { display:flex; gap:7px; flex-wrap:wrap; }
      .skw-b { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; border-radius:7px; padding:3px 10px; font:inherit; font-size:12px; cursor:pointer; }
      .skw-b:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); }
      .skw-b.primary { background:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skw-b.danger { color:var(--dsw-alias-state-error-primary,#dc2626); }
      .skw-edit { display:flex; flex-direction:column; gap:6px; }
      .skw-edit input, .skw-edit select, .skw-edit textarea { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:7px; padding:5px 8px; background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; font:inherit; font-size:12.5px; outline:none; width:100%; }
      .skw-edit textarea { min-height:66px; resize:vertical; }

      .skw-list { padding:6px 10px 12px; max-height:420px; overflow:auto; }
      .skw-sect { display:flex; align-items:baseline; gap:8px; margin:8px 0 4px; padding-bottom:4px; border-bottom:1px solid var(--dsw-alias-border-l1,#e6e7eb); font-size:11px; font-weight:650; color:var(--dsw-alias-label-secondary,#6b7280); }
.skw-draft { margin-bottom:6px; }
.skw-draft-row { padding:6px 8px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:8px; margin-bottom:5px; background:var(--dsw-alias-bg-layer-1,#fff); }
.skw-draft-t { font-size:12px; font-weight:600; line-height:1.4; display:flex; gap:6px; }
.skw-draft-n { color:var(--dsw-alias-label-tertiary,#9aa1ad); font-weight:500; }
.skw-draft-s { margin-top:3px; font-size:11.5px; line-height:1.5; color:var(--dsw-alias-label-secondary,#4b5563); }
.skw-draft-m { margin-top:4px; font-size:10.5px; color:var(--dsw-alias-label-tertiary,#9aa1ad); }
      .skw-sect:first-child { margin-top:0; }
      .skw-sect-x { margin-left:auto; font-weight:500; }
      .skw-row { padding:5px 8px; border-radius:7px; cursor:pointer; }
      .skw-row:hover { background:var(--dsw-alias-bg-layer-2,#f5f7fb); }
      .skw-row.sel { background:rgba(37,99,235,.07); }
      .skw-row-t { display:flex; align-items:baseline; gap:7px; font-weight:600; font-size:12.5px; }
      .skw-row-s { color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; margin-top:2px; }
      .skw-empty { padding:20px 12px; text-align:center; color:var(--dsw-alias-label-secondary,#6b7280); font-size:12px; line-height:1.6; white-space:pre-line; }
      .skw-terms { color:var(--dsw-alias-label-secondary,#6b7280); font-size:11px; border-bottom:1px dashed var(--dsw-alias-border-l1,#e6e7eb); padding-bottom:5px; margin-bottom:4px; }

      .skw-actions { position:absolute; right:10px; bottom:10px; display:flex; align-items:center; gap:6px; z-index:3; }
      .skw-act { border:1px solid var(--dsw-alias-border-l1,#e6e7eb); background:var(--dsw-alias-bg-layer-1,#fff); color:inherit; border-radius:8px; padding:4px 12px; font:inherit; font-size:12px; cursor:pointer; box-shadow:0 2px 8px rgba(16,24,40,.08); }
      .skw-act:hover { border-color:var(--dsw-alias-border-l2,#c9ccd3); }
      .skw-act.primary { background:var(--dsw-alias-brand-primary,#2563eb); border-color:var(--dsw-alias-brand-primary,#2563eb); color:#fff; }
      .skw-act:disabled { opacity:.6; cursor:default; }
      .skw-menu { position:absolute; right:0; bottom:34px; display:flex; flex-direction:column; min-width:118px; background:var(--dsw-alias-bg-overlay,#fff); border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:9px; box-shadow:0 10px 26px rgba(16,24,40,.16); overflow:hidden; }
      .skw-menu button { border:0; background:transparent; color:inherit; font:inherit; font-size:12px; text-align:left; padding:7px 12px; cursor:pointer; white-space:nowrap; }
      .skw-menu button:hover { background:var(--dsw-alias-bg-layer-2,#f3f4f6); }
      .skw-done { position:absolute; right:10px; bottom:10px; font-size:11.5px; color:var(--dsw-alias-label-secondary,#6b7280); }
    `;

    const KIND_CHAR = { task: '任', decision: '决', pitfall: '坑', design: '设' };
    const KIND_COLOR = { task: '#94a3b8', decision: '#7c3aed', pitfall: '#f97316', design: '#0ea5e9' };
    const STATUS_COLOR = {
      backlog: '#9aa1ad', todo: '#9aa1ad', in_progress: '#2563eb',
      in_review: '#7c3aed', done: '#16a34a', blocked: '#dc2626'
    };

    /** 卡片大小跟着权重走：越像越显眼。 */
    const nodeCard = w => {
      const weight = Number.isFinite(w) ? w : 0.5;
      return {
        w: Math.round(88 + 58 * weight),
        h: Math.round(34 + 24 * weight)
      };
    };
    const nodeFont = w => (w > 0.72 ? 11 : w > 0.45 ? 10.5 : 10);

    /**
     * 两个坐标算位置：角度按名次均分，半径跟「不像」成正比（越强越靠里），
     * 然后解矩形重叠。不用固定坑位，所以 12 条也能画满。
     */
    function placeNodes(items, W, H, centerBox) {
      const cx = W / 2;
      const cy = H / 2;
      const n = items.length;
      if (n === 0) return items;

      const counts = n <= 4 ? [n] : n <= 8 ? [4, n - 4] : [4, 4, n - 8];
      const bands = [[], [], []];
      let at = 0;
      counts.forEach((count, band) => {
        for (let i = 0; i < count && at < n; i += 1, at += 1) bands[band].push(items[at]);
      });

      const maxW = Math.max(...items.map(it => it.w));
      const maxH = Math.max(...items.map(it => it.h));
      const rx = Math.max(60, W / 2 - maxW / 2 - 8);
      const ry = Math.max(50, H / 2 - maxH / 2 - 6);
      const t = [0.6, 0.85, 1.0];

      bands.forEach((band, bi) => {
        const count = band.length;
        if (count === 0) return;
        const phase = -Math.PI / 2 + bi * 0.42;
        band.forEach((it, i) => {
          const angle = phase + (i * 2 * Math.PI) / count;
          it.x = cx + t[bi] * rx * Math.cos(angle);
          it.y = cy + t[bi] * ry * Math.sin(angle);
        });
      });

      const clamp = () => {
        for (const it of items) {
          it.x = Math.min(W - it.w / 2 - 4, Math.max(it.w / 2 + 4, it.x));
          it.y = Math.min(H - it.h / 2 - 4, Math.max(it.h / 2 + 4, it.y));
        }
      };

      const pushOut = (a, b) => {
        const overlapX = (a.w + b.w) / 2 + 8 - Math.abs(b.x - a.x);
        const overlapY = (a.h + b.h) / 2 + 8 - Math.abs(b.y - a.y);
        if (overlapX <= 0 || overlapY <= 0) return;
        if (overlapX < overlapY) {
          const dir = b.x >= a.x ? 1 : -1;
          const push = (overlapX / 2) * dir;
          a.x -= push; b.x += push;
        } else {
          const dir = b.y >= a.y ? 1 : -1;
          const push = (overlapY / 2) * dir;
          a.y -= push; b.y += push;
        }
      };

      for (let step = 0; step < 140; step += 1) {
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) pushOut(items[i], items[j]);
        }
        if (centerBox) {
          for (const it of items) {
            const dx = it.x - cx;
            const dy = it.y - cy;
            const needX = (it.w + centerBox.w) / 2 + 12;
            const needY = (it.h + centerBox.h) / 2 + 12;
            if (Math.abs(dx) < needX && Math.abs(dy) < needY) {
              if (needX - Math.abs(dx) < needY - Math.abs(dy)) it.x = cx + Math.sign(dx || 1) * needX;
              else it.y = cy + Math.sign(dy || 1) * needY;
            }
          }
        }
        clamp();
      }
      return items;
    }

    /** 开关只控制显不显示，不决定要不要进上下文；默认开，关过一次就记住。 */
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
      view: 'graph',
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

    /** 中间放「正在做的事」：进行中的优先，其次本轮刚改的，再次最相关的那张。 */
    function pickCenter(nodes) {
      if (!nodes.length) return null;
      const sorted = nodes.slice().sort((a, b) => b.w - a.w);
      return sorted.find(node => node.status === 'in_progress')
        || sorted.find(node => node.changed)
        || sorted[0]
        || null;
    }

    function hhmm(iso) {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const p = v => String(v).padStart(2, '0');
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    /** 一轮结束时挂在动作行上面的工作区。 */
    function TurnWorkspaceTail(props) {
      const sessionId = props && props.sessionId ? props.sessionId : '';
      const seq = props && Number.isFinite(props.seq) ? props.seq : NaN;
      const store = useWsStore();
      const isLatest = useLatestTurn(sessionId, seq);

      const [selected, setSelected] = useState(null);
      const [editing, setEditing] = useState(null);
      const [saving, setSaving] = useState(false);
      const [closing, setClosing] = useState(false);
      const [closed, setClosed] = useState(null);
      const [refreshing, setRefreshing] = useState(false);
      const [focusEdit, setFocusEdit] = useState(null);
      const [hover, setHover] = useState(null);
      const [savingFocus, setSavingFocus] = useState(false);
      const noteTimer = useRef(null);
      const [size, setSize] = useState({ w: 640, h: 420 });
      const canvasRef = useRef(null);

      const data = store.data;
      // 圈：贴士全部上圈（总量由进度条压住），分值只决定谁靠里。
      const allTips = (data && Array.isArray(data.allTips)) ? data.allTips : [];
      const nodes = allTips.length ? allTips : ((data && Array.isArray(data.nodes)) ? data.nodes : []);
      const tipStats = (data && data.tipStats) ? data.tipStats : { total: nodes.length, tokens: 0, budget: 6000, ratio: 0 };
      const changes = (data && Array.isArray(data.changes)) ? data.changes : [];

      useEffect(() => {
        if (!sessionId) return;
        // 换了会话就立刻取一次；只改 sessionId 不取会让首轮一直空着，等到下一轮才出现
        if (wsStore.sessionId !== sessionId) {
          wsPatch({ sessionId, data: null, loadedAt: 0, error: '' });
          loadWorkspace(sessionId);
          return;
        }
        if (!wsStore.data && !wsStore.loading) loadWorkspace(sessionId);
      }, [sessionId]);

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
      }, [store.open, store.view, data]);

      const toggle = useCallback(() => {
        const next = !wsStore.open;
        wsPatch({ open: next });
        if (next && (!wsStore.data || Date.now() - wsStore.loadedAt > 20000)) loadWorkspace(sessionId);
      }, [sessionId]);

      const patchNode = useCallback((id, patch) => {
        const base = wsStore.data;
        if (!base) return;
        wsPatch({
          data: {
            ...base,
            nodes: (base.nodes || []).map(node => node.id === id ? { ...node, ...patch } : node),
            changes: (base.changes || []).map(change => change.id === id ? { ...change, ...patch } : change)
          }
        });
      }, []);

      const dropNode = useCallback(id => {
        const base = wsStore.data;
        if (!base) return;
        wsPatch({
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

      const [consolidating, setConsolidating] = useState(false);
      const [openEvent, setOpenEvent] = useState(null);
      const runConsolidate = useCallback(() => {
        if (!sessionId || consolidating) return;
        setConsolidating(true);
        api('workspace.consolidate', { sessionId })
          .then(result => {
            const draft = result && result.draft;
            const n = draft && Array.isArray(draft.entries) ? draft.entries.length : 0;
            const packs = result && Array.isArray(result.packs) ? result.packs.length : 0;
            wsPatch({
              note: '收纳 ' + packs + ' 包 → ' + ((result && result.events) || 0) + ' 件事 / '
                + ((result && result.turns) || 0) + ' 个拐点 / ' + n + ' 条草案；销毁贴士 '
                + ((result && result.removed) || 0) + ' 条'
            });
            loadWorkspace(sessionId);
            if (noteTimer.current) clearTimeout(noteTimer.current);
            noteTimer.current = setTimeout(() => wsPatch({ note: '' }), 8000);
          })
          .catch(error => wsPatch({ error: error.message }))
          .finally(() => setConsolidating(false));
      }, [sessionId, consolidating]);

      const refreshFocus = useCallback(() => {
        if (!sessionId) return;
        setRefreshing(true);
        api('workspace.summarize', { sessionId })
          .then(result => {
            const slices = (result && result.slices) || 0;
            const changed = (result && result.changed) || 0;
            let head;
            if (result && result.card === 'model') {
              head = slices
                ? '重新定锚 ' + slices + ' 片' + (changed ? '，改了 ' + changed + ' 次' : '，没变')
                : '重新定锚';
            } else if (result && result.card === 'cache') {
              head = slices ? '锚没变' : '沿用上次的锚（还没攒满 ' + 10 + ' 条用户消息）';
            } else {
              head = '没拿到锚：' + ((result && result.reason) || '未知原因');
            }
            const okNote = !!(result && (result.card === 'model' || result.card === 'cache'));
            const pack = result && result.consolidated;
            const packText = pack && Array.isArray(pack.packs) && pack.packs.length
              ? ' · 收纳 ' + pack.packs.length + ' 包 → ' + (pack.events || 0) + ' 件事'
                + ' / ' + (pack.entries || 0) + ' 条草案'
              : (pack && pack.error ? ' · 收纳没成：' + pack.error : '');
            const note = head + packText + ' · ' + hhmm(new Date().toISOString());
            wsPatch({ note });
            loadWorkspace(sessionId);
            if (noteTimer.current) clearTimeout(noteTimer.current);
            noteTimer.current = setTimeout(() => wsPatch({ note: '' }), okNote ? 5000 : 15000);
          })
          .catch(error => wsPatch({ error: error.message }))
          .finally(() => setRefreshing(false));
      }, [sessionId]);


      const saveFocus = useCallback(() => {
        if (!focusEdit || savingFocus) return;
        setSavingFocus(true);
        api('workspace.save', { sessionId, what: focusEdit.what, content: focusEdit.content })
          .then(() => { setSavingFocus(false); setFocusEdit(null); loadWorkspace(sessionId); wsPatch({ note: '中心卡已保存' }); })
          .catch(error => { setSavingFocus(false); wsPatch({ note: error.message }); });
      }, [focusEdit, savingFocus, sessionId]);

      const finishWorkspace = useCallback(mode => {
        if (closing || closed) return;
        setClosing(true);
        api('workspace.close', { sessionId, mode })
          .then(result => setClosed(result))
          .catch(() => {})
          .finally(() => setClosing(false));
      }, [sessionId, closing, closed]);

      if (!isLatest) return null;
      if (store.error && !data) return null;
      if (!store.open && nodes.length === 0) return null;

      const focus = nodes.find(node => node.id === selected) || null;

      const graph = () => {
        const wsFocus = data && data.focus ? data.focus : null;
        const center = wsFocus
          ? {
            id: wsFocus.id,
            title: wsFocus.what || '未命名工作区',
            what: wsFocus.what || '',
            content: wsFocus.content || '',
            statusLabel: '草稿',
            status: 'draft',
            isFocus: true,
            updatedAt: wsFocus.updatedAt || ''
          }
          : pickCenter(nodes);
        const others = center ? nodes.filter(node => node.id !== center.id) : nodes;
        const sorted = others.slice().sort((a, b) => b.w - a.w);
        const isFocus = !!(center && center.isFocus);
        const centerW = isFocus
          ? Math.min(260, Math.max(170, size.w * 0.3))
          : Math.min(230, Math.max(150, size.w * 0.26));
        const centerH = isFocus ? 52 : 62;
        const items = sorted.map(node => {
          const dim = nodeCard(node.w);
          return { node, w: dim.w, h: dim.h, x: 0, y: 0 };
        });
        placeNodes(items, size.w, size.h, center ? { w: centerW, h: centerH } : null);
        const cx = size.w / 2;
        const cy = size.h / 2;

        const pct = Math.min(100, Math.round((tipStats.ratio || 0) * 100));
        const full = tipStats.tokens >= (tipStats.budget || 6000);
        const warn = pct >= 80;
        return h('div', { className: 'skw-canvas-wrap' },
          h('div', { className: 'skw-zoom' + (full ? ' full' : warn ? ' warn' : '') },
            h('span', null, '收纳进度 ' + tipStats.tokens + '/' + tipStats.budget + ' token · ' + tipStats.total + ' 条'),
            h('div', { className: 'skw-bar' }, h('div', { className: 'skw-bar-fill', style: { width: pct + '%' } })),
            h('span', null, full ? '满了，该收纳了' : warn ? pct + '%' : pct + '%')
          ),
          h('div', { className: 'skw-canvas', ref: canvasRef },
          h('svg', null, center ? items.map(it => h('line', {
            key: 'l' + it.node.id,
            x1: cx, y1: cy, x2: it.x, y2: it.y,
            stroke: it.node.changed ? '#2563eb' : '#cbd3e0',
            strokeWidth: (0.7 + it.node.w * 1.3).toFixed(2),
            strokeOpacity: (0.25 + it.node.w * 0.55).toFixed(2)
          })) : null),
          center ? h('div', {
            className: 'skw-self',
            style: { left: cx - centerW / 2, top: cy - centerH / 2, width: centerW, height: centerH },
            onClick: () => {
              if (isFocus) {
                setFocusEdit({ what: center.what, content: center.content });
                return;
              }
              setSelected(center.id === selected ? null : center.id);
            },
            onMouseEnter: () => setHover({
              key: 'self',
              title: center.what || center.title,
              body: center.content,
              meta: isFocus
                ? '工作区草稿' + (center.updatedAt ? ' · 更新于 ' + hhmm(center.updatedAt) : '')
                : (center.status === 'in_progress' ? '正在做' : center.changed ? '刚改的' : '最相关') + ' · ' + center.statusLabel,
              x: cx, y: cy, w: centerW, h: centerH
            }),
            onMouseLeave: () => setHover(null)
          },
            h('div', { className: 'skw-self-top' },
              h('span', { className: 'skw-kb', style: { background: '#2563eb' } }, isFocus ? '草' : '做'),
              h('span', { className: 'skw-self-title' }, center.title)
            )
          ) : null,
          items.map(it => h('div', {
            key: it.node.id,
            className: 'skw-node' + (selected === it.node.id ? ' sel' : ''),
            style: {
              left: it.x - it.w / 2, top: it.y - it.h / 2,
              width: it.w, height: it.h,
              borderRadius: it.node.w > 0.72 ? 10 : 8
            },
            onClick: () => setSelected(it.node.id === selected ? null : it.node.id),
            onMouseEnter: () => setHover({
              key: it.node.id,
              title: it.node.title,
              body: it.node.body || '',
              meta: it.node.statusLabel + (it.node.scope ? ' · ' + it.node.scope : '') + (it.node.changed ? ' · 本轮改动' : ''),
              x: it.x, y: it.y, w: it.w, h: it.h
            }),
            onMouseLeave: () => setHover(null)
          },
            h('span', { className: 'skw-kb', style: { background: KIND_COLOR[it.node.kind] || '#94a3b8' } }, KIND_CHAR[it.node.kind] || '卡'),
            h('span', { className: 'tx', style: { fontSize: nodeFont(it.node.w) } }, it.node.title),
            h('span', { className: 'skw-dot', style: { background: STATUS_COLOR[it.node.status] || '#9aa1ad' } })
          )),
          hover ? (() => {
            const tipW = Math.min(300, Math.max(220, size.w * 0.42));
            const left = Math.max(8, Math.min(size.w - tipW - 8, hover.x - tipW / 2));
            const above = hover.y - hover.h / 2 > 150;
            const style = above
              ? { left, width: tipW, top: hover.y - hover.h / 2 - 8, transform: 'translateY(-100%)' }
              : { left, width: tipW, top: hover.y + hover.h / 2 + 8 };
            const body = String(hover.body || '').trim();
            return h('div', { className: 'skw-tip', style },
              h('div', { className: 'skw-tip-t' }, hover.title),
              body
                ? h('div', { className: 'skw-tip-b' }, body.slice(0, 400))
                : h('div', { className: 'skw-tip-b empty' }, '（没有正文）'),
              hover.meta ? h('div', { className: 'skw-tip-m' }, hover.meta) : null
            );
          })() : null
        )
        );
      };

      const row = node => h('div', {
        key: node.id,
        className: 'skw-row' + (selected === node.id ? ' sel' : ''),
        onClick: () => setSelected(node.id === selected ? null : node.id)
      },
        h('div', { className: 'skw-row-t' },
          h('span', null, KIND_CHAR[node.kind] || '卡'),
          h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, node.title)
        ),
        h('div', { className: 'skw-row-s' },
          node.statusLabel + ' · ' + (node.scope || '未定范围')
          + (node.changed ? ' · 本轮改动' : '')
          + (node.reason && !node.changed ? ' · ' + node.reason : '')
        )
      );

      const list = () => h('div', { className: 'skw-list' },
        (() => {
          const draft = data && data.consolidation ? data.consolidation : null;
          if (!draft || !Array.isArray(draft.entries) || !draft.entries.length) return null;
          return h('div', { className: 'skw-draft' },
            h('div', { className: 'skw-sect' },
              h('span', null, '待确认的看板草案'),
              h('span', { className: 'skw-sect-x' }, draft.entries.length + ' 条 · 还没入看板库')
            ),
            draft.entries.map((entry, index) => h('div', { key: 'cd' + index, className: 'skw-draft-row' },
              h('div', { className: 'skw-draft-t' }, h('span', { className: 'skw-draft-n' }, String(index + 1) + '.'), entry.title),
              entry.summary ? h('div', { className: 'skw-draft-s' }, entry.summary) : null,
              h('div', { className: 'skw-draft-m' }, '状态：' + (entry.status || 'todo'))
            ))
          );
        })(),
        (() => {
          const events = data && Array.isArray(data.events) ? data.events : [];
          if (!events.length) return null;
          const turnTotal = events.reduce((n, event) => n + ((event.turns || []).length), 0);
          const epoch = Number(data && data.epoch) || 1;
          return h('div', { className: 'skw-draft' },
            h('div', { className: 'skw-sect' },
              h('span', null, '事件'),
              h('span', { className: 'skw-sect-x' },
                events.length + ' 件 · ' + turnTotal + ' 个拐点' + (epoch > 1 ? ' · 第 ' + epoch + ' 代' : ''))
            ),
            events.map(event => {
              const open = openEvent === event.id;
              const turns = event.turns || [];
              return h('div', { key: 'ev' + event.id, className: 'skw-draft-row' },
                h('div', {
                  className: 'skw-draft-t',
                  style: { cursor: 'pointer' },
                  onClick: () => setOpenEvent(open ? null : event.id)
                },
                  h('span', { className: 'skw-draft-n' }, open ? '▾' : '▸'),
                  event.title
                ),
                h('div', { className: 'skw-draft-m' }, turns.length + ' 个拐点'),
                open && event.summary ? h('div', { className: 'skw-draft-s' }, event.summary) : null,
                open ? turns.map((turn, index) => h('div', {
                  key: 't' + index,
                  className: 'skw-draft-s',
                  style: { opacity: 0.85, marginTop: 4 }
                }, (turn.when ? turn.when + ' · ' : '') + turn.text)) : null
              );
            })
          );
        })(),
        h('div', { className: 'skw-sect' }, h('span', null, '本轮改动'), h('span', { className: 'skw-sect-x' }, changes.length ? changes.length + ' 条' : '无')),
        changes.length === 0
          ? h('div', { className: 'skw-empty' }, '本轮没改看板。')
          : changes.map(row),
        h('div', { className: 'skw-sect' }, h('span', null, '相关条目'), h('span', { className: 'skw-sect-x' }, nodes.length ? nodes.length + ' 条' : null)),
        h('div', { className: 'skw-terms' },
          '话题：' + (((data && data.topic) && data.topic) ? data.topic : '（没有命中词）')),
        nodes.length === 0
          ? h('div', { className: 'skw-empty' }, '看板上还没有和这段对话相关的条目。')
          : nodes.map(row)
      );

      const sheet = () => {
        if (focusEdit) {
          return h('div', { className: 'skw-sheet' },
            h('div', { className: 'k' }, '编辑中心卡 · 北极星'),
            h('div', { className: 'skw-edit' },
              h('input', {
                value: focusEdit.what,
                placeholder: '标题：一句话',
                onChange: e => setFocusEdit({ ...focusEdit, what: e.target.value })
              }),
              h('textarea', {
                value: focusEdit.content,
                placeholder: '内容：一段话',
                onChange: e => setFocusEdit({ ...focusEdit, content: e.target.value })
              }),
              h('div', { className: 'skw-acts' },
                h('button', { className: 'skw-b primary', disabled: savingFocus, onClick: saveFocus }, savingFocus ? '保存中…' : '保存'),
                h('button', { className: 'skw-b', onClick: () => setFocusEdit(null) }, '取消')
              )
            )
          );
        }
        if (!focus) return null;
        if (editing && editing.id === focus.id) {
          return h('div', { className: 'skw-sheet' },
            h('div', { className: 'k' }, '编辑 · ' + editing.id),
            h('div', { className: 'skw-edit' },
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
              h('div', { className: 'skw-acts' },
                h('button', { className: 'skw-b primary', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存'),
                h('button', { className: 'skw-b', onClick: () => setEditing(null) }, '取消')
              )
            )
          );
        }
        return h('div', { className: 'skw-sheet' },
          h('div', { className: 'k' }, '卡片 · ' + focus.id),
          h('h3', null, focus.title),
          h('div', { className: 'skw-pills' },
            h('span', { className: 'skw-pill' },
              h('span', { className: 'd', style: { background: STATUS_COLOR[focus.status] || '#9aa1ad' } }),
              focus.statusLabel
            ),
            h('span', { className: 'skw-pill' }, kindLabel(focus.kind)),
            h('span', { className: 'skw-pill' }, focus.scope || '未定范围'),
            h('span', { className: 'skw-pill' }, 'r' + focus.rev),
            focus.changed ? h('span', { className: 'skw-pill' }, '本轮改动') : null
          ),
          h('p', null, focus.body ? displayContent(focus.body) : '（没有正文）'),
          focus.historyLine ? h('p', { style: { fontSize: 11.5, opacity: .8 } }, focus.historyLine) : null,
          h('div', { className: 'skw-acts' },
            h('button', {
              className: 'skw-b primary',
              onClick: () => setEditing({
                id: focus.id, rev: focus.rev, title: focus.title, status: focus.status, body: focus.body || ''
              })
            }, '编辑'),
            focus.changed && focus.previousRev
              ? h('button', { className: 'skw-b', onClick: () => rollback(focus) }, '回滚')
              : null,
            focus.changed && focus.created
              ? h('button', { className: 'skw-b danger', onClick: () => removeNode(focus) }, '删除')
              : null,
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'skw-b', onClick: () => setSelected(null) }, '收起')
          )
        );
      };

      return h('div', { className: 'skw-tail' },
        h('style', null, WS_CSS),
        h('div', { className: 'skw-box' },
          h('div', { className: 'skw-box-bar' },
            h('span', { className: 'skw-label' }, '工作区'),
            h('div', { className: 'skw-seg' },
              h('button', { className: store.view === 'graph' ? 'on' : '', onClick: () => wsPatch({ view: 'graph' }) }, '图'),
              h('button', { className: store.view === 'list' ? 'on' : '', onClick: () => wsPatch({ view: 'list' }) }, '列')
            ),
            h('button', {
              className: 'skw-icon',
              disabled: refreshing,
              title: refreshing ? '模型整理中（先逐条梳理，再写卡，最后把积压的贴士全部收纳）…' : '刷新：补收历史贴士、把积压的贴士全部收成事件，再重算中心卡',
              onClick: () => refreshFocus()
            }, refreshing ? '…' : '⟳'),
            h('button', {
              className: 'skw-icon',
              disabled: consolidating,
              title: consolidating ? '正在把攒下的贴士收成事件…' : '收纳：不到 5000 也收，有多少收多少（收完这一包的贴士就销毁，内容进事件和草案）',
              onClick: () => runConsolidate()
            }, consolidating ? '…' : '⎘'),
            h('span', { className: 'skw-grow' }),
            store.note ? h('span', { className: 'skw-hint', style: { color: 'var(--dsw-alias-state-warn-primary,#b45309)' } }, store.note) : null,
            changes.length ? h('span', { className: 'skw-hint' }, '本轮改了 ' + changes.length) : null,
            h('button', {
              type: 'button',
              className: 'skw-switch' + (store.open ? ' on' : ''),
              onClick: toggle,
              title: store.open ? '关：收起工作区' : '开：展开工作区',
              'aria-label': store.open ? '关' : '开'
            }, h('span', { className: 'knob' }))
          ),
          !store.open ? null : (store.error
            ? h('div', { className: 'skw-empty' }, store.error)
            : !data
              ? h('div', { className: 'skw-empty' }, '读取中…')
              : h('div', { className: 'skw-body' }, store.view === 'graph' ? graph() : list())),
          !store.open ? null : sheet(),
          !store.open ? null : (closed
            ? h('div', { className: 'skw-done' },
              closed.mode === 'shelve'
                ? '已搁置 · ' + ((closed.doc && closed.doc.id) || '') + '（看板 · 文档）'
                : (closed.mode === 'todo' ? '已转待办 · ' : '已完结 · ')
                  + ((closed.item && closed.item.id) || '')
                  + (closed.mode === 'todo' ? '（看板 · 待办）' : '（看板 · 已完成）'))
            : h('div', { className: 'skw-actions' },
              h('button', {
                type: 'button',
                className: 'skw-act',
                disabled: closing,
                title: '收成一篇文档，进「文档」列表',
                onClick: () => finishWorkspace('shelve')
              }, '搁置'),
              h('button', {
                type: 'button',
                className: 'skw-act',
                disabled: closing,
                title: '收成一条待办记录：设计定了，还没动手',
                onClick: () => finishWorkspace('todo')
              }, '待办'),
              h('button', {
                type: 'button',
                className: 'skw-act primary',
                disabled: closing,
                title: '收成一条已完成的看板记录',
                onClick: () => finishWorkspace('done')
              }, closing ? '处理中…' : '完结')
            ))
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

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'saibo-workspace-tail',
          order: 30
        }, TurnWorkspaceTail));
      }
    };
  }
});
