/**
 * @local/dsh-user-standards — Client half (v3).
 *
 * Three surfaces:
 * - Settings page, three tabs: 规则 (always-injected) / 记忆 (retrieved on
 *   demand) / 待审核 (candidates the semantic judge filed, with the reason,
 *   the statement it would replace, and editable layer/scope before saving).
 *   The settings page lists candidates from every session.
 * - Turn-tail card: the newest pending candidate for the CURRENT session, so
 *   the user can approve or dismiss it right where the turn ended.
 *
 * Everything reads and writes the same-origin bridge in index.js. No Harness
 * client package is imported and only --dsw-alias-* theme tokens are used, so
 * the UI follows the host theme instead of hardcoding a palette.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-user-standards',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useCallback, useMemo } = React
    const h = React.createElement

    if (typeof document !== 'undefined' && !document.getElementById('dsus-style')) {
      const style = document.createElement('style')
      style.id = 'dsus-style'
      style.textContent = [
        '.dsus-btn{appearance:none;border:1px solid var(--dsw-alias-brand-primary,#4c8bf5);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4c8bf5) 18%,transparent);color:var(--dsw-alias-label-primary,#e6e6e6);padding:6px 14px;border-radius:9px;font-size:12px;line-height:1.2;cursor:pointer;font-family:inherit;transition:background .15s,border-color .15s}',
        '.dsus-btn:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4c8bf5) 30%,transparent)}',
        '.dsus-btn:disabled{opacity:.5;cursor:not-allowed}',
        '.dsus-btn.ghost{border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6)}',
        '.dsus-btn.ghost:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-label-secondary,#9aa0a6) 12%,transparent)}',
        '.dsus-btn.danger{border-color:var(--dsw-alias-state-error-primary,#ff6b6b);color:var(--dsw-alias-state-error-primary,#ff6b6b)}',
        '.dsus-card{background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.04));border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:14px;padding:16px;margin-bottom:16px}',
        '.dsus-field{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));color:var(--dsw-alias-label-primary,#e6e6e6);font-size:13px;font-family:inherit;box-sizing:border-box;resize:vertical;outline:none;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}',
        'textarea.dsus-field{min-height:56px;max-height:220px;overflow-y:auto;resize:vertical}',
        '.dsus-field:focus{border-color:var(--dsw-alias-brand-primary,#4c8bf5)}',
        '.dsus-field.small{width:auto;padding:6px 10px;font-size:12px;border-radius:9px}',
        '.dsus-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 10px;border-radius:999px;font-size:11px;line-height:1.6;background:color-mix(in srgb,var(--dsw-alias-label-secondary,#9aa0a6) 14%,transparent);color:var(--dsw-alias-label-secondary,#9aa0a6);white-space:nowrap}',
        '.dsus-pill.brand{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4c8bf5) 20%,transparent);color:var(--dsw-alias-brand-primary,#4c8bf5)}',
        '.dsus-pill.ok{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#3fb950) 18%,transparent);color:var(--dsw-alias-state-success-primary,#3fb950)}',
        '.dsus-pill.warn{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ff6b6b) 16%,transparent);color:var(--dsw-alias-state-error-primary,#ff6b6b)}',
        '.dsus-pill.muted{background:color-mix(in srgb,var(--dsw-alias-label-tertiary,#86868b) 16%,transparent);color:var(--dsw-alias-label-tertiary,#86868b)}',
        '.dsus-pill.danger{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ff6b6b) 16%,transparent);color:var(--dsw-alias-state-error-primary,#ff6b6b)}',
        '.dsus-tab{padding:6px 16px;border-radius:999px;font-size:12px;cursor:pointer;font-family:inherit;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6);transition:background .15s,border-color .15s}',
        '.dsus-tab:hover{background:color-mix(in srgb,var(--dsw-alias-label-secondary,#9aa0a6) 10%,transparent)}',
        '.dsus-tab.active{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4c8bf5) 18%,transparent);border-color:var(--dsw-alias-brand-primary,#4c8bf5);color:var(--dsw-alias-label-primary,#e6e6e6)}',
        '.dsus-empty{border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.18));border-radius:14px;padding:18px;text-align:center;color:var(--dsw-alias-label-secondary,#9aa0a6);font-size:12px;line-height:1.6;margin-bottom:16px}',
        '.dsus-entry{background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.04));border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:12px;padding:12px 14px;margin-bottom:10px}',
        '.dsus-entry.cand{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4c8bf5) 45%,transparent)}',
        '.dsus-entry-foot{display:flex;align-items:center;gap:12px;margin-top:10px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.08));font-size:11px;flex-wrap:wrap}',
        '.dsus-cmp{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0}',
        '.dsus-cmp>div{padding:9px 11px;border-radius:10px;font-size:12px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}',
        '.dsus-cmp .old{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ff6b6b) 10%,transparent);color:var(--dsw-alias-label-secondary,#9aa0a6)}',
        '.dsus-cmp .new{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#3fb950) 10%,transparent);color:var(--dsw-alias-label-primary,#e6e6e6)}',
        '.dsus-cmp-label{font-size:10px;letter-spacing:.4px;text-transform:uppercase;opacity:.7;margin-bottom:4px;display:block}',
        '.dsus-why{margin:8px 0 0;padding:9px 11px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-label-secondary,#9aa0a6) 9%,transparent);font-size:11px;line-height:1.6;color:var(--dsw-alias-label-secondary,#9aa0a6);overflow-wrap:anywhere}',
        '.dsus-link{appearance:none;border:0;background:transparent;color:var(--dsw-alias-brand-primary,#4c8bf5);font-size:11px;cursor:pointer;font-family:inherit;padding:0}',
        '.dsus-link.muted{color:var(--dsw-alias-label-secondary,#9aa0a6)}',
        '.dsus-link.danger{color:var(--dsw-alias-state-error-primary,#ff6b6b)}',
        '.dsus-field.small{max-width:100%;text-overflow:ellipsis}',
        '.dsus-toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);padding:8px 16px;border-radius:20px;font-size:12px;z-index:9999;max-width:80vw;text-align:center}',
        '.dsus-toast.ok{background:var(--dsw-alias-state-success-primary,#3fb950);color:var(--dsw-alias-bg-base,#0a0e13)}',
        '.dsus-toast.err{background:var(--dsw-alias-state-error-primary,#ff6b6b);color:#fff}',
        '.dsus-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;font-size:12px;color:var(--dsw-alias-label-secondary,#9aa0a6)}',
        '.dsus-checkbox{accent-color:var(--dsw-alias-brand-primary,#4c8bf5);width:15px;height:15px;cursor:pointer}',
        '.dsus-hint{font-size:11px;color:var(--dsw-alias-label-secondary,#9aa0a6);margin:2px 0 6px;line-height:1.55}',
      ].join('\n')
      document.head.appendChild(style)
    }

    const STATE_URL = '/dsh-user-standards/state'
    const UPDATE_URL = '/dsh-user-standards/update'

    const DICTS = {
      zh: {
        nav: '用户习惯与规则',
        title: '用户习惯与规则',
        subtitle: '规则（强约束，始终注入）与记忆（软参考，按需检索）；均可设为全局或仅当前项目。系统会判断哪些内容值得长期保存，先交你审核。',
        loadFailed: '加载失败',
        retry: '重试',
        tabRules: '规则',
        tabMemories: '记忆',
        tabPending: '待审核',
        noRules: '还没有规则。规则会在每次会话中注入；你可以在下方添加，或让 Agent 在会话中保存。',
        noMemories: '还没有记忆。记忆是“记住 X”这类软信息，只有索引进入上下文，完整内容按需查询。',
        noPending: '没有待审核的内容。当你说“记住 X”、纠正我，或一轮实质工作收敛出结论时，系统会把值得长期保存的内容放到这里等你确认。',
        addRuleTitle: '添加规则',
        addMemoryTitle: '添加记忆',
        addPlaceholder: '例如：所有回复使用中文，代码注释用英文',
        add: '添加',
        saving: '保存中…',
        category: '分类',
        categories: { user: '用户偏好', feedback: '纠正与反馈', project: '项目约定', reference: '参考资料' },
        scope: '作用域',
        scopes: { user: '全局（所有项目）', project: '仅当前项目' },
        layer: '存为',
        layers: { rule: '规则（始终注入）', memory: '记忆（按需检索）' },
        edit: '编辑',
        remove: '删除',
        archive: '归档',
        promote: '转存规则',
        split: '拆分',
        splitHint: '用单独一行的 --- 分隔各段。原条目会被归档，各段成为独立条目。',
        splitTooFew: '至少需要两段。',
        splitToast: '已拆分为 %s 条。',
        sources: { manual: '手动', settings: '设置页', agent: 'Agent', command: '命令', 'review-approved': '审核通过', promoted: '转存', split: '拆分' },
        cancel: '取消',
        confirm: '保存修改',
        source: '来源',
        memoryHint: '记忆索引最多注入 %s 条；完整内容由 Agent 用 recall 工具查询。',
        scopeHintSettings: '此处默认添加全局内容（所有项目生效）。项目专属内容建议让 Agent 在会话中保存，以自动绑定当前项目。',
        configTitle: '提醒与默认设置',
        nudgesEnabled: '重复纠正提醒',
        repeatThreshold: '触发次数阈值',
        cooldownMinutes: '提醒冷却（分钟）',
        confirmOnNudge: '提醒时二次确认',
        autoSaveOnExplicit: '明确要求时自动保存',
        rememberDefault: '“记住 X”默认存为',
        rememberDefaults: { memory: '记忆（软参考）', rule: '规则（强约束）' },
        memoryIndexMax: '记忆索引条数上限',
        judgeTitle: '语义评判（判断什么值得长期保存）',
        judgeEnabled: '启用语义评判',
        judgeSensitivity: '评判严格度',
        judgeSensitivities: { conservative: '保守（宁缺勿滥）', balanced: '均衡', aggressive: '积极（尽量多留）' },
        judgeConfidenceThreshold: '置信度阈值',
        judgeSkipTrivialTurns: '跳过无实质内容的轮次',
        judgeProvider: '评判模型 provider（留空 = 用当前会话模型）',
        judgeModel: '评判模型名（留空 = 用当前会话模型）',
        judgeHint: '留空时复用当前会话模型，并强制最低推理强度、限制输出长度，异步运行，不阻塞对话。',
        saveConfig: '保存设置',
        agentPath: '全局规则文件',
        pendingTitle: '待审核的建议',
        pendingWhy: '推荐理由',
        pendingWhyNone: '未提供理由',
        pendingConfidence: '置信度',
        pendingTargetMissing: '原目标已不存在（可当作新增处理）',
        pendingOld: '现有内容',
        pendingNew: '建议内容',
        pendingStatement: '可编辑的陈述',
        pendingFrom: '来源会话',
        pendingFromUntitled: '未命名会话',
        pendingLocation: '工作目录',
        pendingProject: '所属项目',
        actionUpdate: '更新已有',
        actionSupersede: '替换旧条目',
        approve: '保存',
        reject: '忽略',
        approved: '已保存到用户习惯与规则。',
        rejected: '已忽略该建议。',
        savedToast: '已保存。',
        alreadyExists: '内容已存在，未重复添加。',
        secretOnly: '内容只有密钥/令牌等敏感信息，未保存。',
        removed: '已删除。',
        archived: '已归档。',
        saveNow: '保存',
        nudgeTitle: '可长期保存',
        nudgeBody: '这一轮看起来值得长期保留：',
        nudgeMore: '还有 %s 条待审核',
        dismiss: '忽略',
        confirmDelete: '删除后无法恢复，确认删除？',
        projectPick: '所属项目',
        inactive: '已失效',
        saveFailed: '保存失败，请重试。',
        alreadyResolved: '这条建议已被处理过，未重复保存。',
        limitReached: '已达数量上限，请先删除或归档一些条目。',
        restore: '恢复',
        searchPlaceholder: '搜索规则与记忆（标题、内容、标签）',
        statusFilter: '状态',
        filters: { active: '生效中', inactive: '已失效', all: '全部' },
        noMatch: '没有匹配的条目。',
        clearSearch: '清除',
        showArchived: '查看已失效',
        editInline: '编辑',
        close: '关闭',
        projectRequired: '请先选择所属项目',
        loading: '正在加载…',
        dismissFailed: '操作失败，请重试。',
      },
      en: {
        nav: 'User standards',
        title: 'User standards',
        subtitle: 'Rules (hard constraints, always injected) and memories (soft notes, retrieved on demand); each can be global or project-only. The system decides what is worth keeping and asks you first.',
        loadFailed: 'Failed to load',
        retry: 'Retry',
        tabRules: 'Rules',
        tabMemories: 'Memories',
        tabPending: 'Review',
        noRules: 'No rules yet. Rules are injected into every session; add one below, or let the agent save one in-session.',
        noMemories: 'No memories yet. "Remember X" notes live here — only the index is injected, full content is retrieved on demand.',
        noPending: 'Nothing to review. When you say "remember X", correct me, or a substantial turn converges on a conclusion, anything worth keeping is filed here for your confirmation.',
        addRuleTitle: 'Add a rule',
        addMemoryTitle: 'Add a memory',
        addPlaceholder: 'e.g. Always reply in English; keep code comments concise',
        add: 'Add',
        saving: 'Saving…',
        category: 'Category',
        categories: { user: 'Preference', feedback: 'Correction', project: 'Project', reference: 'Reference' },
        scope: 'Scope',
        scopes: { user: 'Global (all projects)', project: 'Current project only' },
        layer: 'Save as',
        layers: { rule: 'Rule (always injected)', memory: 'Memory (on demand)' },
        edit: 'Edit',
        remove: 'Remove',
        archive: 'Archive',
        promote: 'Promote to rule',
        split: 'Split',
        splitHint: 'Separate the pieces with a line containing only ---. The original entry is archived and each piece becomes its own entry.',
        splitTooFew: 'At least two pieces are required.',
        splitToast: 'Split into %s entries.',
        cancel: 'Cancel',
        confirm: 'Save changes',
        source: 'Source',
        sources: { manual: 'Manual', settings: 'Settings', agent: 'Agent', command: 'Command', 'review-approved': 'Approved', promoted: 'Promoted', split: 'Split' },
        memoryHint: 'At most %s memories are injected as an index; full content is retrieved by the agent via recall.',
        scopeHintSettings: 'Entries added here are global (all projects). For project-specific entries, ask the agent to save them in-session so the current project is bound automatically.',
        configTitle: 'Reminders & defaults',
        nudgesEnabled: 'Repeated-correction reminders',
        repeatThreshold: 'Repeat threshold',
        cooldownMinutes: 'Cooldown (minutes)',
        confirmOnNudge: 'Confirm before saving',
        autoSaveOnExplicit: 'Auto-handle explicit requests',
        rememberDefault: '“Remember X” saves as',
        rememberDefaults: { memory: 'Memory (soft note)', rule: 'Rule (hard constraint)' },
        memoryIndexMax: 'Memory index limit',
        judgeTitle: 'Semantic judgement (what is worth keeping)',
        judgeEnabled: 'Enable semantic judgement',
        judgeSensitivity: 'Strictness',
        judgeSensitivities: { conservative: 'Conservative', balanced: 'Balanced', aggressive: 'Eager' },
        judgeConfidenceThreshold: 'Confidence threshold',
        judgeSkipTrivialTurns: 'Skip turns with nothing substantive',
        judgeProvider: 'Judge provider (empty = current session model)',
        judgeModel: 'Judge model (empty = current session model)',
        judgeHint: 'When empty, the current session model is reused with the lowest reasoning effort and a capped output length, run asynchronously so the conversation is never blocked.',
        saveConfig: 'Save settings',
        agentPath: 'Global rules file',
        pendingTitle: 'Suggestions awaiting review',
        pendingWhy: 'Why',
        pendingWhyNone: 'No rationale provided',
        pendingConfidence: 'Confidence',
        pendingTargetMissing: 'The original entry no longer exists (will be added)',
        pendingOld: 'Existing',
        pendingNew: 'Proposed',
        pendingStatement: 'Editable statement',
        pendingFrom: 'From session',
        pendingFromUntitled: 'Untitled session',
        pendingLocation: 'Working directory',
        pendingProject: 'Project',
        actionUpdate: 'Updates an entry',
        actionSupersede: 'Replaces an entry',
        approve: 'Save',
        reject: 'Dismiss',
        approved: 'Saved to user standards.',
        rejected: 'Suggestion dismissed.',
        savedToast: 'Saved.',
        alreadyExists: 'That entry already exists — nothing was added.',
        secretOnly: 'That text is only secrets/tokens after redaction — nothing was saved.',
        removed: 'Removed.',
        archived: 'Archived.',
        saveNow: 'Save',
        nudgeTitle: 'Worth keeping',
        nudgeBody: 'This turn looks worth keeping long-term:',
        nudgeMore: '%s more awaiting review',
        dismiss: 'Dismiss',
        confirmDelete: 'This cannot be undone. Delete anyway?',
        projectPick: 'Project',
        inactive: 'Inactive',
        saveFailed: 'Save failed — please try again.',
        alreadyResolved: 'This suggestion was already handled — nothing was saved again.',
        limitReached: 'Limit reached — remove or archive some entries first.',
        restore: 'Restore',
        searchPlaceholder: 'Search rules and memories (title, text, tags)',
        statusFilter: 'Status',
        filters: { active: 'Active', inactive: 'Inactive', all: 'All' },
        noMatch: 'Nothing matches this filter.',
        clearSearch: 'Clear',
        showArchived: 'Show inactive',
        editInline: 'Edit',
        close: 'Close',
        projectRequired: 'Pick a project first',
        loading: 'Loading…',
        dismissFailed: 'Action failed — please try again.',
      },
    }

    function detectLang(ctx) {
      try {
        const locale = ctx?.get?.('locale')?.getLocale?.()
        const active = locale?.active || locale?.current || locale?.language
        if (active) return String(active).toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch { /* ignore */ }
      try {
        return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    const C = {
      text: 'var(--dsw-alias-label-primary, #e6e6e6)',
      textLo: 'var(--dsw-alias-label-secondary, #9aa0a6)',
      textFaint: 'var(--dsw-alias-label-tertiary, #86868b)',
      line: 'var(--dsw-alias-border-l2, rgba(255,255,255,0.12))',
      lineSoft: 'var(--dsw-alias-border-l1, rgba(255,255,255,0.08))',
      bg: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04))',
      bg2: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.06))',
      danger: 'var(--dsw-alias-state-error-primary, #ff6b6b)',
      brand: 'var(--dsw-alias-brand-primary, #4c8bf5)',
      ok: 'var(--dsw-alias-state-success-primary, #3fb950)',
    }

    async function getJson(url) {
      const r = await fetch(url, { credentials: 'same-origin' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    }

    async function postUpdate(body) {
      const r = await fetch(UPDATE_URL, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await r.json().catch(() => null)
      if (!r.ok || !data?.ok) throw new Error(data?.error || `HTTP ${r.status}`)
      return data
    }

    /** Statuses that mean "the entry really landed". Everything else is a refusal. */
    const SAVED_STATUSES = ['created', 'updated', 'duplicate', 'removed', 'superseded', 'promoted', 'archived']
    const isSaved = (res) => !!res && SAVED_STATUSES.includes(res.status)

    function useStandards(t, options) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const url = options?.all ? `${STATE_URL}?all=1` : STATE_URL

      const load = useCallback(async () => {
        setError(null)
        try {
          setData(await getJson(url))
        } catch (e) {
          setError(e?.message || t.loadFailed)
        }
      }, [t, url])

      useEffect(() => { void load() }, [load])

      /**
       * Returns `{ ok, result }`. `ok` is false both for a transport failure and
       * for a refusal the Host reported as a result — callers must not show a
       * success state without checking it.
       */
      const act = useCallback(async (body) => {
        setBusy(true)
        setError(null)
        try {
          const res = await postUpdate(body)
          setData(res.state)
          return { ok: true, result: res.result }
        } catch (e) {
          setError(e?.message || t.loadFailed)
          return { ok: false, result: null }
        } finally {
          setBusy(false)
        }
      }, [t])

      return { data, error, busy, load, act }
    }

    /** One saved entry (rule or memory) with inline edit + lifecycle actions. */
    function EntryRow({ entry, layer, t, busy, onEdit, onRemove, onArchive, onPromote, onRestore, onSplit }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState(entry.text)
      const [confirming, setConfirming] = useState(false)
      const [splitting, setSplitting] = useState(false)
      const [splitDraft, setSplitDraft] = useState('')
      // Resync when the stored text changes underneath us (agent-side edit, or a
      // restore): otherwise the editor opens on stale text and saving reverts it.
      useEffect(() => { setDraft(entry.text) }, [entry.text])
      const save = async () => {
        if (!draft.trim()) return
        const res = await onEdit(layer, entry.id, draft.trim())
        if (res?.ok && isSaved(res.result)) setEditing(false)
      }
      // `---` on its own line is the separator: long entries are prose with blank
      // lines inside, so a blank line would over-split them.
      const splitPieces = async () => {
        const pieces = splitDraft.split(/^\s*---\s*$/m).map((p) => p.trim()).filter(Boolean)
        const res = await onSplit(layer, entry.id, pieces)
        if (res?.ok && res.result?.status === 'split') setSplitting(false)
      }
      const scopeLabel = (t.scopes[entry.scope] || entry.scope || t.scopes.user)
      const inactive = entry.status && entry.status !== 'active'
      return h('div', { className: 'dsus-entry', style: inactive ? { opacity: 0.55 } : undefined },
        splitting
          ? h(React.Fragment, {},
              h('textarea', {
                className: 'dsus-field', value: splitDraft, rows: 6,
                placeholder: t.splitHint,
                onChange: (e) => setSplitDraft(e.target.value),
              }),
              h('div', { style: { fontSize: 12, color: C.textFaint, marginTop: 6 } }, t.splitHint),
              h('div', { className: 'dsus-entry-foot' },
                h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 12 } },
                  h('button', { className: 'dsus-link', disabled: busy, onClick: splitPieces }, t.split),
                  h('button', { className: 'dsus-link muted', disabled: busy, onClick: () => { setSplitting(false); setSplitDraft('') } }, t.cancel),
                ),
              ),
            )
          : null,
        !splitting && !editing
          ? h('div', { style: { fontSize: 13, lineHeight: 1.55, color: C.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, entry.text)
          : null,
        !splitting && editing
          ? h('textarea', {
              className: 'dsus-field', value: draft, rows: 2,
              onChange: (e) => setDraft(e.target.value),
            })
          : null,
        splitting
          ? null
          : h('div', { className: 'dsus-entry-foot' },
          h('span', { className: 'dsus-pill' + (entry.scope === 'user' ? ' brand' : '') }, scopeLabel),
          layer === 'rule'
            ? h('span', { className: 'dsus-pill' }, t.categories[entry.category] || entry.category)
            : null,
          inactive ? h('span', { className: 'dsus-pill muted' }, t.inactive) : null,
          h('span', { style: { color: C.textFaint } }, `${t.source}: ${t.sources[entry.source] || entry.source}`),
          h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 12, alignItems: 'center' } },
            editing
              ? h(React.Fragment, {},
                  h('button', { className: 'dsus-link', disabled: busy, onClick: save }, t.confirm),
                  h('button', { className: 'dsus-link muted', disabled: busy, onClick: () => { setDraft(entry.text); setEditing(false) } }, t.cancel),
                )
              : confirming
                ? h(React.Fragment, {},
                    h('span', { style: { color: C.danger } }, t.confirmDelete),
                    h('button', { className: 'dsus-link danger', disabled: busy, onClick: () => { setConfirming(false); onRemove(layer, entry.id) } }, t.remove),
                    h('button', { className: 'dsus-link muted', disabled: busy, onClick: () => setConfirming(false) }, t.cancel),
                  )
                : h(React.Fragment, {},
                    inactive
                      ? h('button', { className: 'dsus-link', disabled: busy, onClick: () => onRestore(layer, entry.id) }, t.restore)
                      : h('button', { className: 'dsus-link', disabled: busy, onClick: () => setEditing(true) }, t.edit),
                    layer === 'memory' && !inactive
                      ? h('button', { className: 'dsus-link', disabled: busy, onClick: () => onPromote(layer, entry.id) }, t.promote)
                      : null,
                    inactive
                      ? null
                      : h('button', { className: 'dsus-link', disabled: busy, onClick: () => { setSplitDraft(entry.text); setSplitting(true) } }, t.split),
                    inactive
                      ? null
                      : h('button', { className: 'dsus-link muted', disabled: busy, onClick: () => onArchive(layer, entry.id) }, t.archive),
                    h('button', { className: 'dsus-link danger', disabled: busy, onClick: () => setConfirming(true) }, t.remove),
                  ),
          ),
        ),
      )
    }

    /**
     * Review card for one judgement candidate.
     * Everything is editable before it lands: statement, layer, scope. When the
     * judge proposed an update/supersede, the text that would be replaced is
     * shown next to the proposal so the decision is informed.
     */
    function CandidateCard({ candidate, t, busy, projects, onApprove, onReject }) {
      const [text, setText] = useState(candidate.statement)
      const [layer, setLayer] = useState(candidate.layer || 'memory')
      const [scope, setScope] = useState(candidate.scope || 'user')
      const [projectPath, setProjectPath] = useState(candidate.resolvedProjectPath || candidate.projectPath || candidate.cwd || '')
      const [failure, setFailure] = useState(null)
      useEffect(() => {
        setText(candidate.statement)
        setLayer(candidate.layer || 'memory')
        setScope(candidate.scope || 'user')
        setProjectPath(candidate.resolvedProjectPath || candidate.projectPath || candidate.cwd || '')
        setFailure(null)
      }, [candidate.id])

      const replacing = candidate.action === 'supersede' || candidate.action === 'update'
      // An `update` rewrites an existing entry in ITS OWN layer (store.js
      // applyCandidate → updateRule/updateMemory on targetId), so switching the
      // layer would target an id that does not exist there and silently fail.
      const layerLocked = candidate.action === 'update'
      // Only resolved project roots are pickable. `candidate.cwd` is the turn's
      // working directory, which is often a subdirectory of the project — or,
      // for a plain workspace, not a project at all — so offering it as a
      // project root would write a rule that `renderManagedBlock` never matches.
      const resolvedPath = candidate.resolvedProjectPath || candidate.projectPath || ''
      const projectOptions = useMemo(() => {
        const set = new Set([...(projects || []), resolvedPath].filter(Boolean))
        return [...set]
      }, [projects, resolvedPath])
      const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

      const canApprove = Boolean(text.trim()) && (scope !== 'project' || Boolean(projectPath))

      const submit = async () => {
        const res = await onApprove(candidate.id, {
          text: text.trim(), layer, scope,
          projectPath: scope === 'project' ? projectPath : undefined,
        })
        // Keep the card mounted on failure so the user can fix and retry.
        if (res?.ok && isSaved(res.result)) return
        setFailure(res?.ok ? (res.result?.status === 'limit' ? t.limitReached : t.saveFailed) : t.saveFailed)
      }

      // The footer promises "source session", so it must show a SESSION — never a
      // filesystem path. Titles are snapshotted when the candidate is created;
      // older candidates have none, so a shortened session id is the fallback.
      //
      // The id arrives as `session-<uuid>`: slicing the raw string would yield
      // the literal "session-" and tell the user nothing. Drop the prefix, then
      // keep the first uuid group.
      const bareSession = String(candidate.sessionId || '').replace(/^session-/, '')
      const shortSession = bareSession ? bareSession.split('-')[0].slice(0, 8) : ''
      const sessionLabel = candidate.sessionTitle
        || (shortSession ? `${t.pendingFromUntitled} (${shortSession})` : '')

      // One path line, labelled by what it actually is, and never both: a
      // project-scoped candidate shows the root it will land in, while a user
      // candidate shows where the work happened. Printing the working directory
      // next to the project root repeated the same string in the common case.
      const contextPath = scope === 'project' ? (projectPath || resolvedPath) : (candidate.cwd || '')
      const contextLabel = scope === 'project' ? t.pendingProject : t.pendingLocation

      return h('div', { className: 'dsus-entry cand' },
        // Header carries identity only. The layer and scope used to be repeated
        // here as pills, but both are editable in the row below — showing them
        // twice invited a stale pill after the user switched the select.
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
          h('span', { className: 'dsus-pill brand' }, candidate.title || t.pendingTitle),
          typeof candidate.confidence === 'number'
            ? h('span', { className: 'dsus-pill' }, `${t.pendingConfidence} ${Math.round(candidate.confidence * 100)}%`)
            : null,
          // A replacement deserves a marker at a glance; everything else is a
          // plain new entry and needs none. Labelled by intent, not by the raw
          // `action` enum, which would surface English in a Chinese UI.
          replacing
            ? h('span', { className: 'dsus-pill warn' },
                candidate.action === 'update' ? t.actionUpdate : t.actionSupersede)
            : null,
        ),

        replacing
          ? h('div', { className: 'dsus-cmp' },
              h('div', { className: 'old' },
                h('span', { className: 'dsus-cmp-label' }, t.pendingOld),
                candidate.targetText || (candidate.targetMissing ? t.pendingTargetMissing : '—'),
              ),
              h('div', { className: 'new' },
                h('span', { className: 'dsus-cmp-label' }, t.pendingNew),
                text || '—',
              ),
            )
          : null,

        h('div', { style: { fontSize: 11, color: C.textLo, marginBottom: 4 } }, t.pendingStatement),
        h('textarea', {
          className: 'dsus-field', rows: 3, value: text,
          onChange: (e) => setText(e.target.value),
        }),

        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, color: C.textLo } }, t.layer),
          h('select', {
            className: 'dsus-field small', value: layer, disabled: layerLocked,
            title: layerLocked ? t.layers[layer] : undefined,
            onChange: (e) => setLayer(e.target.value),
          },
            h('option', { value: 'rule' }, t.layers.rule),
            h('option', { value: 'memory' }, t.layers.memory),
          ),
          h('span', { style: { fontSize: 12, color: C.textLo } }, t.scope),
          h('select', { className: 'dsus-field small', value: scope, onChange: (e) => setScope(e.target.value) },
            h('option', { value: 'user' }, t.scopes.user),
            h('option', { value: 'project' }, t.scopes.project),
          ),
          scope === 'project'
            ? (projectOptions.length
                ? h('select', {
                    className: 'dsus-field small', value: projectPath,
                    onChange: (e) => setProjectPath(e.target.value), title: projectPath,
                  },
                    h('option', { value: '' }, '—'),
                    projectOptions.map((p) => h('option', { key: p, value: p, title: p }, baseName(p))),
                  )
                : h('input', {
                    className: 'dsus-field small', value: projectPath, placeholder: t.projectPick,
                    style: { width: 220 }, onChange: (e) => setProjectPath(e.target.value),
                  }))
            : null,
          // The select already displays the chosen root, so repeating it as
          // "选择项目: <name>" beside it was pure noise. Only the blocking
          // condition is worth a line.
          scope === 'project' && !projectPath
            ? h('span', { style: { fontSize: 11, color: C.danger } }, t.projectRequired)
            : null,
        ),

        h('div', { className: 'dsus-why' },
          h('strong', { style: { color: C.text } }, `${t.pendingWhy}: `),
          candidate.rationale || t.pendingWhyNone,
          candidate.trigger ? h('span', { style: { opacity: 0.7 } }, ` · ${candidate.trigger}`) : null,
        ),

        failure
          ? h('div', { style: { color: C.danger, fontSize: 11, marginTop: 8 } }, failure)
          : null,

        h('div', { className: 'dsus-entry-foot' },
          h('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } },
            sessionLabel
              ? h('span', { style: { color: C.textLo, overflowWrap: 'anywhere' } },
                  `${t.pendingFrom}: ${sessionLabel}`)
              : null,
            contextPath
              ? h('span', { style: { color: C.textFaint, overflowWrap: 'anywhere' }, title: contextPath },
                  `${contextLabel}: ${contextPath}`)
              : null,
          ),
          h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 10 } },
            h('button', {
              className: 'dsus-btn', disabled: busy || !canApprove,
              onClick: submit,
            }, busy ? '…' : t.approve),
            h('button', { className: 'dsus-btn ghost', disabled: busy, onClick: () => onReject(candidate.id) }, t.reject),
          ),
        ),
      )
    }

    function ConfigPanel({ config, t, busy, onSave }) {
      const [draft, setDraft] = useState(config)
      const [dirty, setDirty] = useState(false)
      // `act` replaces the whole state object, so `config` is a NEW reference
      // after every unrelated write. Resyncing on reference equality would
      // silently discard whatever the user is typing in the judge fields.
      useEffect(() => {
        if (!dirty) setDraft(config)
      }, [config, dirty])
      const set = (k, v) => { setDirty(true); setDraft((d) => ({ ...d, [k]: v })) }
      const row = (key, label, control) => h('div', { className: 'dsus-row' }, h('span', {}, label), control)
      const numInput = (key, min, max, step) => h('input', {
        type: 'number', min, max, step, value: draft[key],
        onChange: (e) => set(key, e.target.value),
        className: 'dsus-field small', style: { width: 72 },
      })
      const textInput = (key, placeholder) => h('input', {
        type: 'text', value: draft[key] ?? '', placeholder,
        onChange: (e) => set(key, e.target.value),
        className: 'dsus-field small', style: { width: 180 },
      })
      const checkbox = (key) => h('input', {
        type: 'checkbox', checked: !!draft[key],
        onChange: (e) => set(key, e.target.checked),
        className: 'dsus-checkbox',
      })
      const select = (key, options) => h('select', {
        value: draft[key], onChange: (e) => set(key, e.target.value),
        className: 'dsus-field small',
      }, Object.keys(options).map((k) => h('option', { key: k, value: k }, options[k])))

      const num = (key, fallback, min, max) => {
        // An empty box must NOT silently become 0 — keep the previous value.
        const raw = draft[key]
        if (raw === '' || raw == null) return fallback
        const n = Number(raw)
        if (!Number.isFinite(n)) return fallback
        return Math.min(max, Math.max(min, n))
      }

      return h('div', { className: 'dsus-card' },
        h('div', { style: { fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 6 } }, t.configTitle),
        row('rememberDefault', t.rememberDefault, select('rememberDefault', t.rememberDefaults)),
        row('memoryIndexMax', t.memoryIndexMax, numInput('memoryIndexMax', 0, 200)),
        h('div', { className: 'dsus-hint' }, t.memoryHint.replace('%s', String(draft.memoryIndexMax ?? 20))),
        row('nudgesEnabled', t.nudgesEnabled, checkbox('nudgesEnabled')),
        row('repeatThreshold', t.repeatThreshold, numInput('repeatThreshold', 1, 10)),
        row('cooldownMinutes', t.cooldownMinutes, numInput('cooldownMinutes', 0, 1440)),
        row('confirmOnNudge', t.confirmOnNudge, checkbox('confirmOnNudge')),
        row('autoSaveOnExplicit', t.autoSaveOnExplicit, checkbox('autoSaveOnExplicit')),

        h('div', { style: { fontSize: 13, fontWeight: 600, color: C.text, margin: '14px 0 6px' } }, t.judgeTitle),
        row('judgeEnabled', t.judgeEnabled, checkbox('judgeEnabled')),
        row('judgeSensitivity', t.judgeSensitivity, select('judgeSensitivity', t.judgeSensitivities)),
        row('judgeConfidenceThreshold', t.judgeConfidenceThreshold, numInput('judgeConfidenceThreshold', 0, 1, 0.05)),
        row('judgeSkipTrivialTurns', t.judgeSkipTrivialTurns, checkbox('judgeSkipTrivialTurns')),
        row('judgeProvider', t.judgeProvider, textInput('judgeProvider', 'e.g. openai')),
        row('judgeModel', t.judgeModel, textInput('judgeModel', 'e.g. a cheap fast model')),
        h('div', { className: 'dsus-hint' }, t.judgeHint),

        h('button', {
          className: 'dsus-btn', disabled: busy,
          style: { marginTop: 10 },
          onClick: () => {
            onSave({
              nudgesEnabled: !!draft.nudgesEnabled,
              repeatThreshold: num('repeatThreshold', 2, 1, 10),
              cooldownMinutes: num('cooldownMinutes', 30, 0, 1440),
              confirmOnNudge: !!draft.confirmOnNudge,
              autoSaveOnExplicit: !!draft.autoSaveOnExplicit,
              rememberDefault: draft.rememberDefault === 'rule' ? 'rule' : 'memory',
              memoryIndexMax: num('memoryIndexMax', 20, 0, 200),
              judgeEnabled: !!draft.judgeEnabled,
              judgeSkipTrivialTurns: draft.judgeSkipTrivialTurns !== false,
              judgeSensitivity: draft.judgeSensitivity || 'balanced',
              judgeConfidenceThreshold: num('judgeConfidenceThreshold', 0.65, 0, 1),
              judgeProvider: String(draft.judgeProvider || '').trim(),
              judgeModel: String(draft.judgeModel || '').trim(),
            })
            setDirty(false)
          },
        }, t.saveConfig),
      )
    }

    function StandardsSection(props) {
      const ctx = props.ctx
      const t = DICTS[detectLang(ctx)]
      const { data, error, busy, load, act } = useStandards(t, { all: true })
      const [tab, setTab] = useState('rule')
      const [draft, setDraft] = useState('')
      const [category, setCategory] = useState('user')
      const [notice, setNotice] = useState(null)
      const [statusFilter, setStatusFilter] = useState('active')
      const [query, setQuery] = useState('')
      // The settings page works across sessions, so every write asks the Host
      // for the all-sessions projection (the turn-tail card asks for its own).
      const run = useCallback((body) => act({ ...body, all: 1 }), [act])
      const flash = useCallback((msg, kind) => {
        setNotice({ msg, kind: kind || 'ok' })
      }, [])
      // One timer for the whole page; a second flash supersedes the first
      // instead of being cut short by an older timeout.
      useEffect(() => {
        if (!notice) return undefined
        const timer = setTimeout(() => setNotice(null), 2600)
        return () => clearTimeout(timer)
      }, [notice])

      // The settings page must not show a stale list while a candidate is
      // approved from the turn-tail chip in another surface.
      useEffect(() => {
        const timer = setInterval(() => { void load() }, 15000)
        const onFocus = () => { void load() }
        window.addEventListener('focus', onFocus)
        return () => { clearInterval(timer); window.removeEventListener('focus', onFocus) }
      }, [load])

      const add = async () => {
        if (!draft.trim()) return
        // This page has no reliable "current project" (it can be opened from any
        // window), so project scope is only offered on review candidates, where
        // the originating cwd is known. A wrong projectPath would write an
        // AGENTS.md into the wrong folder.
        const res = await run({ action: 'add', layer: tab, text: draft.trim(), category, scope: 'user' })
        if (!res.ok) { flash(t.saveFailed, 'err'); return }
        const status = res.result?.status
        if (status === 'duplicate') flash(t.alreadyExists, 'err')
        else if (status === 'secret-only') flash(t.secretOnly, 'err')
        else if (status === 'limit') flash(t.limitReached, 'err')
        else if (status === 'empty') flash(t.saveFailed, 'err')
        else { setDraft(''); flash(t.savedToast) }
      }
      const edit = async (layer, id, text) => {
        const res = await run({ action: 'update', layer, id, text })
        if (!res.ok) { flash(t.saveFailed, 'err'); return res }
        if (isSaved(res.result)) flash(t.savedToast)
        else flash(t.saveFailed, 'err')
        return res
      }
      const remove = async (layer, id) => {
        const res = await run({ action: 'remove', layer, id })
        if (res.ok && res.result?.status === 'removed') flash(t.removed)
        else flash(t.saveFailed, 'err')
      }
      const archive = async (layer, id) => {
        const res = await run({ action: 'archive', layer, id })
        if (res.ok && !['not-found', 'unknown-action'].includes(res.result?.status)) flash(t.archived)
        else flash(t.saveFailed, 'err')
      }
      const restore = async (layer, id) => {
        const res = await run({ action: 'restore', layer, id })
        if (isSaved(res.result)) flash(t.savedToast)
        else flash(t.saveFailed, 'err')
      }
      const promote = async (layer, id) => {
        const res = await run({ action: 'promote', layer, id, targetLayer: layer === 'memory' ? 'rule' : 'memory' })
        if (isSaved(res.result)) flash(t.savedToast)
        else flash(t.saveFailed, 'err')
      }
      /**
       * Split one long entry into several. `pieces` is the already-parsed list, so
       * the EntryRow owns the textarea and this only reports the outcome — a
       * failure keeps the editor open with the user's text intact.
       */
      const split = async (layer, id, pieces) => {
        if (!Array.isArray(pieces) || pieces.length < 2) {
          flash(t.splitTooFew, 'err')
          return { ok: false, result: { status: 'too-few' } }
        }
        const res = await run({ action: 'split', layer, id, texts: pieces })
        if (res.ok && res.result?.status === 'split') {
          flash(t.splitToast.replace('%s', String(res.result.count)))
        } else if (res.ok && res.result?.status === 'duplicate') {
          flash(t.alreadyExists, 'err')
        } else if (res.ok && res.result?.status === 'too-many') {
          flash(t.limitReached, 'err')
        } else {
          flash(t.saveFailed, 'err')
        }
        return res
      }
      const saveConfig = async (patch) => {
        const res = await run({ action: 'config', patch })
        if (res.ok) flash(t.savedToast)
        else flash(t.saveFailed, 'err')
      }
      /** Returns `{ ok, result }` — the review card keeps itself mounted on failure. */
      const approve = async (id, overrides) => {
        const res = await run({ action: 'approve', id, ...overrides })
        if (!res.ok) return res
        const status = res.result?.status
        if (isSaved(res.result)) flash(t.approved)
        else if (status === 'already-resolved') flash(t.alreadyResolved, 'err')
        else if (status === 'limit') flash(t.limitReached, 'err')
        else if (status === 'no-project') flash(t.projectRequired, 'err')
        else flash(t.saveFailed, 'err')
        return res
      }
      const reject = async (id) => {
        const res = await run({ action: 'reject', id })
        if (res.ok && res.result?.status === 'updated') flash(t.rejected)
        else flash(t.dismissFailed, 'err')
      }

      const styles = {
        wrap: { maxWidth: 720, margin: '0 auto', padding: '4px 2px 24px', color: C.text, fontFamily: 'inherit' },
        h1: { fontSize: 19, fontWeight: 600, margin: '0 0 4px' },
        sub: { fontSize: 12, color: C.textLo, marginBottom: 18, lineHeight: 1.6 },
      }
      const tabBtn = (key, label) => h('button', {
        className: 'dsus-tab' + (tab === key ? ' active' : ''),
        onClick: () => { setTab(key); setDraft('') },
      }, label)

      // The settings page is the all-sessions view: it reads `pendingAll`,
      // because `pendingCandidates` is now strictly one conversation's list and
      // comes back empty for the `?all=1` request.
      const pending = data?.pendingAll || data?.pendingCandidates || []
      const pool = !data ? [] : (tab === 'rule' ? data.rules : data.memories) || []
      const inactiveCount = pool.filter((e) => e.status && e.status !== 'active').length

      // Status filter and text search are applied to the SAME list the tabs
      // count, so a tab never claims more rows than it renders.
      const needle = query.trim().toLowerCase()
      const matchesQuery = (e) => {
        if (!needle) return true
        const haystack = [
          e.title || '',
          e.text || '',
          ...(Array.isArray(e.tags) ? e.tags : []),
        ].join('\n').toLowerCase()
        return haystack.includes(needle)
      }
      const matchesStatus = (e) => {
        const active = !e.status || e.status === 'active'
        if (statusFilter === 'all') return true
        return statusFilter === 'active' ? active : !active
      }
      const entries = pool.filter((e) => matchesStatus(e) && matchesQuery(e))

      const countPool = (list) => !data ? 0 : (list || []).filter(matchesQuery).filter((e) => {
        const active = !e.status || e.status === 'active'
        return statusFilter === 'all' ? true : statusFilter === 'active' ? active : !active
      }).length

      return h('div', { style: styles.wrap },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          h('h1', { style: styles.h1 }, t.title),
          typeof props.close === 'function'
            ? h('button', { className: 'dsus-btn ghost', onClick: props.close, 'aria-label': t.close }, '✕')
            : null,
        ),
        h('div', { style: styles.sub }, t.subtitle),
        h('div', { style: { display: 'inline-flex', gap: 4, padding: 3, borderRadius: 999, background: C.bg, border: `1px solid ${C.lineSoft}`, marginBottom: 12 } },
          // Count what the tab actually lists, so the number and the rows agree.
          tabBtn('rule', `${t.tabRules} · ${countPool(data?.rules)}`),
          tabBtn('memory', `${t.tabMemories} · ${countPool(data?.memories)}`),
          tabBtn('pending', `${t.tabPending} · ${pending.length}`),
        ),

        tab === 'pending' ? null : h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' } },
          h('input', {
            className: 'dsus-field small',
            style: { flex: '1 1 220px', minWidth: 160, maxWidth: 'none' },
            value: query,
            placeholder: t.searchPlaceholder,
            onChange: (e) => setQuery(e.target.value),
            'aria-label': t.searchPlaceholder,
          }),
          query
            ? h('button', { className: 'dsus-link muted', onClick: () => setQuery('') }, t.clearSearch)
            : null,
          h('select', {
            className: 'dsus-field small',
            value: statusFilter,
            onChange: (e) => setStatusFilter(e.target.value),
            'aria-label': t.statusFilter,
          }, ['active', 'inactive', 'all'].map((k) => h('option', { key: k, value: k }, t.filters[k]))),
        ),

        error ? h('div', { style: { color: C.danger, fontSize: 12, marginBottom: 12 } },
          `${t.loadFailed}: ${error} `,
          h('button', { className: 'dsus-btn ghost', onClick: load }, t.retry)) : null,

        !data ? h('div', { style: { color: C.textLo, fontSize: 12 } }, t.loading) : h(React.Fragment, {},

          tab === 'pending'
            ? (pending.length === 0
                ? h('div', { className: 'dsus-empty' }, t.noPending)
                : h('div', { style: { marginBottom: 16 } },
                    pending.map((c) => h(CandidateCard, {
                      key: c.id, candidate: c, t, busy,
                      projects: data.projects,
                      onApprove: approve, onReject: reject,
                    }))))
            : h(React.Fragment, {},
                h('div', { className: 'dsus-card' },
                  h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 10 } },
                    tab === 'rule' ? t.addRuleTitle : t.addMemoryTitle),
                  h('textarea', {
                    className: 'dsus-field', rows: 2, value: draft, placeholder: t.addPlaceholder,
                    onChange: (e) => setDraft(e.target.value),
                  }),
                  h('div', { className: 'dsus-hint', style: { marginTop: 8 } }, t.scopeHintSettings),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' } },
                    tab === 'rule' ? h(React.Fragment, {},
                      h('span', { style: { fontSize: 12, color: C.textLo } }, t.category),
                      h('select', { value: category, onChange: (e) => setCategory(e.target.value), className: 'dsus-field small' },
                        Object.keys(t.categories).map((k) => h('option', { key: k, value: k }, t.categories[k]))),
                    ) : null,
                    h('button', { className: 'dsus-btn', disabled: busy || !draft.trim(), onClick: add, style: { marginLeft: 'auto' } },
                      busy ? t.saving : t.add),
                  ),
                ),

                inactiveCount > 0 && statusFilter === 'active'
                  ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginBottom: 8 } },
                      h('button', { className: 'dsus-link muted', onClick: () => setStatusFilter('inactive') },
                        `${t.showArchived} · ${inactiveCount}`))
                  : null,

                entries.length === 0
                  ? h('div', { className: 'dsus-empty' },
                      pool.length === 0 || (needle === '' && statusFilter === 'active')
                        ? (tab === 'rule' ? t.noRules : t.noMemories)
                        : t.noMatch)
                  : h('div', { style: { marginBottom: 16 } },
                      entries.map((e) => h(EntryRow, {
                        key: e.id, entry: e, layer: tab, t, busy,
                        onEdit: edit, onRemove: remove, onArchive: archive, onPromote: promote, onRestore: restore,
                        onSplit: split,
                      }))),

                h(ConfigPanel, { config: data.config, t, busy, onSave: saveConfig }),
              ),

          h('div', { style: { marginTop: 14, fontSize: 11, color: C.textFaint, wordBreak: 'break-all' } },
            `${t.agentPath}: ${data.agentsPath}`),
        ),

        notice ? h('div', {
          className: 'dsus-toast ' + (notice.kind === 'err' ? 'err' : 'ok'),
          role: 'status', 'aria-live': 'polite',
        }, notice.msg) : null,
      )
    }

    /**
     * Shared poll for the turn-tail surface, keyed BY SESSION. Every completed
     * turn mounts one of these components, so a per-instance interval would
     * hammer the bridge with one request per turn on screen; but a single
     * module-level subscription shared by every conversation was the other
     * mistake — two sessions render different cards from the same snapshot.
     * One poll per session id serves all of that session's mounted turns and
     * stops when its last one unmounts.
     */
    const nudgeCaches = new Map()

    function nudgeCacheFor(sessionId) {
      const key = sessionId || ''
      let cache = nudgeCaches.get(key)
      if (!cache) {
        cache = { state: null, timer: null, listeners: new Set() }
        nudgeCaches.set(key, cache)
      }
      return cache
    }

    function stateUrlFor(sessionId) {
      return sessionId
        ? `${STATE_URL}?sessionId=${encodeURIComponent(sessionId)}`
        : STATE_URL
    }

    async function nudgeRefresh(sessionId) {
      const cache = nudgeCacheFor(sessionId)
      try {
        const res = await getJson(stateUrlFor(sessionId))
        cache.state = res
      } catch { /* keep the previous snapshot */ }
      for (const fn of [...cache.listeners]) {
        try { fn(cache.state) } catch { /* ignore */ }
      }
      return cache.state
    }

    function useNudgeState(sessionId) {
      const cache = nudgeCacheFor(sessionId)
      const [state, setState] = useState(cache.state)
      useEffect(() => {
        const live = nudgeCacheFor(sessionId)
        live.listeners.add(setState)
        // Always refresh on subscribe: a card mounted by a new turn must show
        // current server state, not the snapshot the previous turn cached.
        void nudgeRefresh(sessionId)
        if (!live.timer) {
          live.timer = setInterval(() => { void nudgeRefresh(sessionId) }, 10000)
        }
        const onFocus = () => { void nudgeRefresh(sessionId) }
        window.addEventListener('focus', onFocus)
        return () => {
          live.listeners.delete(setState)
          window.removeEventListener('focus', onFocus)
          if (live.listeners.size === 0 && live.timer) {
            clearInterval(live.timer)
            live.timer = null
          }
        }
      }, [sessionId])
      return state
    }

    /**
     * Turn-tail review card: the newest pending candidate for THIS session, so
     * a suggestion can be approved right where the turn ended instead of
     * requiring a trip to settings.
     */
    function TurnTailNudge(props) {
      const ctx = props?.ctx
      const t = DICTS[detectLang(ctx || { get: () => undefined })]
      // The slot is session-scoped, so the standard props carry the id of the
      // conversation this card is rendered in. It is the ONLY trustworthy
      // identity here: the Host's "active session" is a single global slot that
      // whichever session last ran a step overwrites, which is exactly how a
      // card from one project surfaced in another. Without an id the card shows
      // nothing — a wrong suggestion is worse than a missing one.
      const sessionId = props?.sessionId || ''
      const shared = useNudgeState(sessionId)
      const [local, setLocal] = useState(null)
      const [busy, setBusy] = useState(false)
      const [hidden, setHidden] = useState({})
      const [failure, setFailure] = useState(null)
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [draftId, setDraftId] = useState(null)

      // Prefer the shared poll over the snapshot captured after this card's own
      // write: `local` never expires, so preferring it would freeze this turn's
      // card on the first candidate it ever saw and hide every later one.
      const state = shared || local
      const pending = sessionId
        ? (state?.pendingCandidates || []).filter((c) => !hidden[c.id] && c.sessionId === sessionId)
        : []
      const top = pending[0]

      // Never keep a draft that belongs to a different candidate: the poll can
      // surface a new one while the editor is open.
      useEffect(() => {
        if (!top) { setEditing(false); setDraft(''); setDraftId(null); return }
        if (draftId && draftId !== top.id) { setEditing(false); setDraft(''); setDraftId(null) }
      }, [top, draftId])

      if (!top) return null

      const act = async (body) => {
        setBusy(true)
        setFailure(null)
        try {
          // Pin the write to this conversation so the projection the Host sends
          // back is scoped to it, not to whichever session ran last.
          const res = await postUpdate(sessionId ? { ...body, sessionId } : body)
          if (res?.state) {
            setLocal(res.state)
            nudgeCacheFor(sessionId).state = res.state
          }
          return { ok: true, result: res?.result }
        } catch (e) {
          setFailure(t.saveFailed)
          return { ok: false, result: null }
        } finally {
          setBusy(false)
        }
      }
      // Hide only after the write really landed — a failed save must leave the
      // card in place so the user can retry instead of losing the suggestion.
      const approve = async (id, overrides) => {
        const res = await act({ action: 'approve', id, ...(overrides || {}) })
        if (res.ok && isSaved(res.result)) setHidden((h0) => ({ ...h0, [id]: true }))
        return res
      }
      const reject = async (id) => {
        const res = await act({ action: 'reject', id })
        if (res.ok && res.result?.status === 'updated') setHidden((h0) => ({ ...h0, [id]: true }))
        else setFailure(t.dismissFailed)
      }

      return h('div', {
        className: 'dsus-card',
        style: { padding: '10px 14px', margin: '4px 0', fontSize: 12, color: C.textLo },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { className: 'dsus-pill brand' }, t.nudgeTitle),
          h('span', { style: { display: 'flex', gap: 4, minWidth: 0, alignItems: 'baseline' } },
            h('span', { style: { flexShrink: 0 } }, t.nudgeBody),
            h('span', {
              style: { color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 280 },
              title: top.statement,
            }, top.title || top.statement),
          ),
          h('button', { className: 'dsus-btn', disabled: busy, onClick: () => { void approve(top.id) }, style: { marginLeft: 'auto', flexShrink: 0 } },
            busy ? '…' : t.saveNow),
          h('button', {
            className: 'dsus-btn ghost', disabled: busy,
            onClick: () => {
              if (editing) { setEditing(false); return }
              setDraft(top.statement); setDraftId(top.id); setEditing(true)
            },
          }, editing ? t.cancel : t.editInline),
          h('button', { className: 'dsus-btn ghost', disabled: busy, onClick: () => { void reject(top.id) } }, t.dismiss),
        ),
        editing
          ? h('div', { style: { marginTop: 10 } },
              h('textarea', {
                className: 'dsus-field', rows: 3, value: draft,
                onChange: (e) => setDraft(e.target.value),
              }),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 11, color: C.textLo } }, `${t.pendingWhy}: ${top.rationale || t.pendingWhyNone}`),
                h('button', {
                  className: 'dsus-btn', disabled: busy || !draft.trim(), style: { marginLeft: 'auto' },
                  onClick: async () => {
                    const res = await approve(top.id, { text: draft.trim() })
                    if (res.ok && isSaved(res.result)) { setEditing(false); setDraft(''); setDraftId(null) }
                  },
                }, t.approve),
              ),
            )
          : h('div', { className: 'dsus-why', style: { marginTop: 8 } },
              `${t.pendingWhy}: ${top.rationale || t.pendingWhyNone}`,
              pending.length > 1 ? h('span', { style: { opacity: 0.75 } }, ` · ${t.nudgeMore.replace('%s', String(pending.length - 1))}`) : null,
            ),
        failure ? h('div', { style: { color: C.danger, fontSize: 11, marginTop: 6 } }, failure) : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          {
            name: 'settings.section',
            id: 'dsh-user-standards',
            order: 20,
            label: () => DICTS[detectLang(ctx)].nav,
          },
          (props) => h(StandardsSection, { ...props, ctx }),
        ))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
          { name: 'settings.section.icon', id: 'dsh-user-standards' },
          (props) => {
            const size = props?.size || 18
            return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true, style: { display: 'block' } },
              h('path', { d: 'M6 3h9l4 4v14H6z', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' }),
              h('path', { d: 'M14 3v5h5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' }),
              h('path', { d: 'M9 13l2 2 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            )
          },
        ))

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
          { name: 'conversation.chat.turnTail', id: 'dsh-user-standards-nudge', order: 10 },
          (props) => h(TurnTailNudge, { ...props, ctx }),
        ))
      },
    }
  },
})
