import fs from 'node:fs';

function patch(file, pairs) {
  let src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  let n = 0;
  for (const [from, to] of pairs) {
    const i = src.indexOf(from);
    if (i < 0) throw new Error(file + ' anchor not found: ' + from.slice(0, 70));
    if (src.indexOf(from, i + 1) >= 0) throw new Error(file + ' anchor not unique: ' + from.slice(0, 70));
    src = src.slice(0, i) + to + src.slice(i + from.length);
    n += 1;
  }
  fs.writeFileSync(file, src, 'utf8');
  console.log(file, 'patched', n);
}

patch('index.js', [
  [
    `import { workspaceForSession, listDrafts, appendWorkspace } from './lib/workspaces.js';`,
    `import { workspaceForSession, listDrafts, appendWorkspace, readWorkspaces } from './lib/workspaces.js';`
  ],
  [
    `    case 'workspace.summarize': {
      return summarizeWorkspace(ctx, store, turnState, args, settings);
    }`,
    `    case 'workspace.summarize': {
      return summarizeWorkspace(ctx, store, turnState, args, settings);
    }
    case 'workspace.save': {
      return saveWorkspace(store, args);
    }`
  ],
  // 摘要口径：写"这件事是什么"，不写"这段对话在干嘛"
  [
    `const SUMMARY_PROMPT = [
  '你在帮一个看板插件整理"\u8fd9\u6bb5\u5bf9\u8bdd\u6b63\u5728\u505a\u4ec0\u4e48"\u3002',
  '输出一段中文，150 字以内，用人话把这几件事讲清楚：做什么、为什么、谁来做、什么时候、在哪、怎么做。',
  '不要列字段名，不要小标题，不要 markdown，只输出这一段话。'
].join('\\n');`,
    `const SUMMARY_PROMPT = [
  '你在给一个看板插件写工作区摘要。',
  '写成一段摘要：直接说这件事是什么、做到哪一步、下一步要做什么。',
  '不要出现「这段对话」「用户要求」「助手」「本轮」这类旁白视角，不要描述对话本身。',
  '不要列字段名，不要小标题，不要 markdown，只输出这一段。120 字以内。'
].join('\\n');`
  ],
  [
    `export function closeWorkspace(ctx, store, turnState, args, settings) {`,
    `/** 人手改草稿：标题 + 摘要，两个地方（草稿箱、中心卡）都走这里。 */
export function saveWorkspace(store, args) {
  const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
  const id = typeof args.id === 'string' ? args.id : '';
  let workspace = id ? readWorkspaces(store.dataDir).find(item => item.id === id) : null;
  if (!workspace && sessionId) workspace = workspaceForSession(store.dataDir, sessionId);
  if (!workspace) throw new BoardError('NO_WORKSPACE', '没有这个工作区');

  const title = typeof args.title === 'string' && args.title.trim()
    ? args.title.trim().slice(0, 120)
    : workspace.title;
  const summary = typeof args.summary === 'string'
    ? args.summary.trim()
    : (workspace.summary || '');
  const now = new Date().toISOString();
  const docId = workspace.docId || '';
  if (docId) writeDocFile(store.dataDir, docId, ('# ' + title + '\\n\\n> 草稿 · ' + now + '\\n\\n' + summary + '\\n'));
  if (docId) {
    appendDocIndex(store.dataDir, {
      v: 1, id: docId, title,
      sessionId: (Array.isArray(workspace.sessions) && workspace.sessions[0]) || sessionId,
      time: now, bytes: summary.length, state: 'draft', note: '工作区草稿'
    });
  }
  appendWorkspace(store.dataDir, { ...workspace, title, summary, docId, updatedAt: now, rev: (workspace.rev || 1) + 1 });
  return { ok: true, id: workspace.id, title, summary, docId, updatedAt: now };
}

export function closeWorkspace(ctx, store, turnState, args, settings) {`
  ]
]);

patch('client.js', [
  // 草稿箱：能就地编辑标题和摘要
  [
    `      const [drafts, setDrafts] = useState([]);
      const [draftTick, setDraftTick] = useState(0);`,
    `      const [drafts, setDrafts] = useState([]);
      const [draftTick, setDraftTick] = useState(0);
      const [draftEdit, setDraftEdit] = useState(null);
      const [savingDraft, setSavingDraft] = useState(false);`
  ],
  [
    `      const load = useCallback(async () => {`,
    `      const saveDraft = useCallback(() => {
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

      const load = useCallback(async () => {`
  ],
  [
    `            : drafts.map(draft => h('div', {
              key: draft.id,
              className: 'sk-draft-row',
              onClick: () => {
                if (!draft.docId) return;
                setView('docs');
                setDocTick(v => v + 1);
                setTimeout(() => openDoc(draft.docId), 60);
              }
            },
              h('div', { className: 'sk-draft-t' }, draft.title || draft.id),
              h('div', { className: 'sk-draft-s' }, (draft.summary || '').slice(0, 120)),
              h('div', { className: 'sk-draft-m' },
                (draft.updatedAt ? new Date(draft.updatedAt).toLocaleString() : '') + ' · ' + draft.id)
            ))`,
    `            : drafts.map(draft => (draftEdit && draftEdit.id === draft.id)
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
              ))`
  ],
  // 草稿编辑态的样式
  [
    `      .sk-draft-row:hover { border-color: var(--dsw-alias-border-l2,#c9ccd3); }`,
    `      .sk-draft-row:hover { border-color: var(--dsw-alias-border-l2,#c9ccd3); }
      .sk-draft-row.editing { cursor:default; display:flex; flex-direction:column; gap:7px; }
      .sk-draft-in { font:inherit; font-weight:600; padding:6px 8px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:6px; }
      .sk-draft-ta { font:inherit; font-size:12.5px; line-height:1.5; min-height:74px; padding:6px 8px; border:1px solid var(--dsw-alias-border-l1,#e6e7eb); border-radius:6px; resize:vertical; }
      .sk-draft-acts { display:flex; gap:6px; }`
  ]
]);
