/**
 * Data model (v3), validation and migration for @local/dsh-user-standards.
 *
 * Two durable layers, each with a user/project scope:
 * - rule   : explicit, always-injected hard constraint (rendered into AGENTS.md)
 * - memory : implicit soft note (lightweight index in context, full text on recall)
 *
 * v3 adds lifecycle + association fields so conflicts can be resolved instead of
 * accumulating: `status`, `supersedes`, and a short `title` used by the index and
 * by recall. v2 state is migrated in place with safe defaults.
 *
 * Pure functions only — no I/O, no third-party imports.
 */

export const STATE_VERSION = 3

export const LAYERS = ['rule', 'memory']
export const SCOPES = ['user', 'project']
export const STATUSES = ['active', 'superseded', 'archived']
export const RULE_CATEGORIES = ['user', 'feedback', 'project', 'reference']
export const MEMORY_KINDS = ['preference', 'constraint', 'decision', 'pitfall', 'environment', 'context']
export const STABILITIES = ['durable', 'ephemeral']
export const CANDIDATE_ACTIONS = ['create', 'update', 'supersede', 'skip']
export const CANDIDATE_TRIGGERS = ['explicit', 'correction', 'decision_closure']
export const CANDIDATE_STATUSES = ['pending', 'approved', 'rejected', 'expired']

export const CATEGORY_LABELS = {
  user: '用户偏好 / Preferences',
  feedback: '纠正与反馈 / Corrections & feedback',
  project: '项目约定 / Project conventions',
  reference: '参考资料 / Reference',
}

/** Hard caps so a runaway instance cannot grow the store without bound. */
export const LIMITS = {
  text: 8000,
  title: 60,
  statement: 2000,
  rationale: 500,
  tags: 12,
  tagLength: 32,
  entities: 16,
  ruleCount: 400,
  memoryCount: 1000,
  candidateCount: 120,
  judgeLog: 40,
  /** Session titles are snapshot onto candidates purely for display. */
  sessionTitle: 120,
  /** Skip entries kept separately so routine skips cannot crowd out judgements. */
  trace: 60,
  traceQuietMs: 60000,
}

export function defaultConfig() {
  return {
    // --- reminder / save behaviour (carried over from v2) ---
    nudgesEnabled: true,
    repeatThreshold: 2,
    confirmOnNudge: true,
    autoSaveOnExplicit: true,
    cooldownMinutes: 30,
    rememberDefault: 'memory',
    memoryIndexMax: 20,
    // --- semantic judge (Phase 2) ---
    judgeEnabled: true,
    // Empty means "reuse the current session model" (scheme A).
    judgeProvider: '',
    judgeModel: '',
    // 'conservative' | 'balanced' | 'aggressive'
    judgeSensitivity: 'balanced',
    // Candidates below this confidence are dropped without bothering the user.
    judgeConfidenceThreshold: 0.65,
    // Skip the judge entirely for turns that cannot carry a durable lesson.
    judgeSkipTrivialTurns: true,
  }
}

export function defaultState() {
  return {
    version: STATE_VERSION,
    rules: [],
    memories: [],
    candidates: [],
    judgeLog: [],
    trace: [],
    config: defaultConfig(),
    projectPaths: [],
  }
}

export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
}

export function normalizeScope(scope) {
  return SCOPES.includes(scope) ? scope : 'user'
}

export function normalizeStatus(status) {
  return STATUSES.includes(status) ? status : 'active'
}

export function normalizeLayer(layer) {
  return LAYERS.includes(layer) ? layer : 'memory'
}

export function normalizeText(text, max = LIMITS.text) {
  const s = String(text == null ? '' : text)
    .replace(/\r\n?/g, '\n')
    // Trailing spaces are invisible in chat input but make two otherwise
    // identical statements compare as different; leading spaces are preserved
    // because they carry markdown nesting.
    .replace(/[ \t]+$/gm, '')
    .trim()
  return s.length > max ? s.slice(0, max) : s
}

/** Collapse whitespace and lowercase — used for equality fingerprints only. */
export function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Equality key for "is this the very same statement?" — ignores whitespace,
 * case and a trailing sentence terminator. This is deliberately NARROW: only
 * literally identical statements collapse, because anything looser must be
 * decided by the judge (which can see layers, scopes and conflicts).
 */
export function statementKey(text) {
  return normalize(text).replace(/[。．.！!？?；;，,、\s]+$/u, '')
}

/**
 * Equality fingerprint. v2 used `normalize(text).slice(0, 120)`, which almost
 * never matched a human restating the same idea, so duplicate detection must
 * now go through recall scoring (see recall.js) rather than this alone.
 */
export function fingerprint(text) {
  return normalize(text).slice(0, 240)
}

export function normalizeTags(tags) {
  const list = Array.isArray(tags) ? tags : []
  const out = []
  for (const raw of list) {
    const tag = String(raw || '').trim().toLowerCase().replace(/^#/, '')
    if (!tag) continue
    const cut = tag.slice(0, LIMITS.tagLength)
    if (!out.includes(cut)) out.push(cut)
    if (out.length >= LIMITS.tags) break
  }
  return out
}

export function normalizeEntities(entities) {
  const list = Array.isArray(entities) ? entities : []
  const out = []
  for (const raw of list) {
    const e = String(raw || '').trim()
    if (!e) continue
    if (!out.includes(e)) out.push(e.slice(0, LIMITS.tagLength))
    if (out.length >= LIMITS.entities) break
  }
  return out
}

/** Derive a short index title from a longer statement when none was supplied. */
export function deriveTitle(text, max = LIMITS.title) {
  const firstLine = String(text || '').trim().split('\n')[0].trim()
  const firstSentence = firstLine.split(/(?<=[。！？.!?])\s*/)[0] || firstLine
  const base = (firstSentence || firstLine).trim()
  if (base.length <= max) return base
  return `${base.slice(0, max - 1)}…`
}

export function makeRule(text, options = {}) {
  const now = options.now || new Date().toISOString()
  const clean = normalizeText(text)
  const scope = normalizeScope(options.scope)
  return {
    id: options.id || newId('rule'),
    title: normalizeText(options.title, LIMITS.title) || deriveTitle(clean),
    text: clean,
    category: RULE_CATEGORIES.includes(options.category) ? options.category : 'user',
    scope,
    projectPath: scope === 'project' && options.projectPath ? String(options.projectPath) : null,
    tags: normalizeTags(options.tags),
    status: normalizeStatus(options.status),
    supersedes: options.supersedes ? String(options.supersedes) : null,
    evidence: options.evidence && typeof options.evidence === 'object' ? options.evidence : null,
    source: options.source || 'settings',
    createdAt: now,
    updatedAt: now,
  }
}

export function makeMemory(text, options = {}) {
  const now = options.now || new Date().toISOString()
  const clean = normalizeText(text)
  const scope = normalizeScope(options.scope)
  return {
    id: options.id || newId('mem'),
    title: normalizeText(options.title, LIMITS.title) || deriveTitle(clean),
    text: clean,
    kind: MEMORY_KINDS.includes(options.kind) ? options.kind : 'context',
    scope,
    projectPath: scope === 'project' && options.projectPath ? String(options.projectPath) : null,
    tags: normalizeTags(options.tags),
    entities: normalizeEntities(options.entities),
    stability: STABILITIES.includes(options.stability) ? options.stability : 'durable',
    status: normalizeStatus(options.status),
    supersedes: options.supersedes ? String(options.supersedes) : null,
    hitCount: 0,
    lastRecallAt: null,
    evidence: options.evidence && typeof options.evidence === 'object' ? options.evidence : null,
    source: options.source || 'settings',
    createdAt: now,
    updatedAt: now,
  }
}

export function makeCandidate(judged, context = {}) {
  return {
    id: newId('cand'),
    sessionId: context.sessionId || null,
    // Display-only snapshot of the source conversation's title. Titles are
    // folded from the session log and are NOT addressable by id later, so the
    // value has to be captured while the agent still holds its session.
    sessionTitle: normalizeText(context.sessionTitle, LIMITS.sessionTitle) || null,
    // `cwd` is the turn's raw working directory; `projectPath` is the resolved
    // project root (the `.git` ancestor). Keeping both lets the review card
    // show where the work happened while defaulting the scope binding to the
    // path `renderManagedBlock`/`visibleTo` will actually match.
    cwd: context.cwd || null,
    projectPath: context.projectPath || null,
    action: CANDIDATE_ACTIONS.includes(judged.action) ? judged.action : 'create',
    targetId: judged.targetId || null,
    layer: normalizeLayer(judged.layer),
    scope: normalizeScope(judged.scope),
    category: RULE_CATEGORIES.includes(judged.category) ? judged.category : 'user',
    kind: MEMORY_KINDS.includes(judged.kind) ? judged.kind : 'context',
    title: normalizeText(judged.title, LIMITS.title) || deriveTitle(judged.statement),
    statement: normalizeText(judged.statement, LIMITS.statement),
    tags: normalizeTags(judged.tags),
    entities: normalizeEntities(judged.entities),
    confidence: clampConfidence(judged.confidence),
    rationale: normalizeText(judged.rationale, LIMITS.rationale),
    trigger: CANDIDATE_TRIGGERS.includes(context.trigger) ? context.trigger : 'correction',
    status: 'pending',
    createdAt: new Date().toISOString(),
  }
}

export function clampConfidence(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

/** Normalize one persisted rule, tolerating v1/v2 shapes. */
export function migrateRule(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const scope = normalizeScope(r.scope)
  return {
    id: typeof r.id === 'string' && r.id ? r.id : newId('rule'),
    title: normalizeText(r.title, LIMITS.title) || deriveTitle(r.text),
    text: normalizeText(r.text),
    category: RULE_CATEGORIES.includes(r.category) ? r.category : 'user',
    scope,
    projectPath: scope === 'project' && r.projectPath ? String(r.projectPath) : null,
    tags: normalizeTags(r.tags),
    status: normalizeStatus(r.status),
    supersedes: r.supersedes ? String(r.supersedes) : null,
    evidence: r.evidence && typeof r.evidence === 'object' ? r.evidence : null,
    source: typeof r.source === 'string' && r.source ? r.source : 'settings',
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
  }
}

/** Normalize one persisted memory, tolerating v2 shapes. */
export function migrateMemory(raw) {
  const m = raw && typeof raw === 'object' ? raw : {}
  const scope = normalizeScope(m.scope)
  return {
    id: typeof m.id === 'string' && m.id ? m.id : newId('mem'),
    title: normalizeText(m.title, LIMITS.title) || deriveTitle(m.text),
    text: normalizeText(m.text),
    kind: MEMORY_KINDS.includes(m.kind) ? m.kind : 'context',
    scope,
    projectPath: scope === 'project' && m.projectPath ? String(m.projectPath) : null,
    tags: normalizeTags(m.tags),
    entities: normalizeEntities(m.entities),
    stability: STABILITIES.includes(m.stability) ? m.stability : 'durable',
    status: normalizeStatus(m.status),
    supersedes: m.supersedes ? String(m.supersedes) : null,
    hitCount: Number.isFinite(Number(m.hitCount)) ? Math.max(0, Number(m.hitCount)) : 0,
    lastRecallAt: typeof m.lastRecallAt === 'string' ? m.lastRecallAt : null,
    evidence: m.evidence && typeof m.evidence === 'object' ? m.evidence : null,
    source: typeof m.source === 'string' && m.source ? m.source : 'settings',
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
    updatedAt: typeof m.updatedAt === 'string' ? m.updatedAt : new Date().toISOString(),
  }
}

export function migrateCandidate(raw) {
  const c = raw && typeof raw === 'object' ? raw : {}
  return {
    id: typeof c.id === 'string' && c.id ? c.id : newId('cand'),
    sessionId: c.sessionId ? String(c.sessionId) : null,
    // Absent on pre-3.0.5 candidates; the Client falls back to a short id.
    sessionTitle: normalizeText(c.sessionTitle, LIMITS.sessionTitle) || null,
    cwd: c.cwd ? String(c.cwd) : null,
    // Older candidates only stored `cwd`. It is NOT a project root in general,
    // so it is left unset here instead of being promoted silently; the Client
    // and applyCandidate both fall back to it explicitly when nothing better
    // is known, and the Host resolves it on approval.
    projectPath: c.projectPath ? String(c.projectPath) : null,
    action: CANDIDATE_ACTIONS.includes(c.action) ? c.action : 'create',
    targetId: c.targetId ? String(c.targetId) : null,
    layer: normalizeLayer(c.layer),
    scope: normalizeScope(c.scope),
    category: RULE_CATEGORIES.includes(c.category) ? c.category : 'user',
    kind: MEMORY_KINDS.includes(c.kind) ? c.kind : 'context',
    title: normalizeText(c.title, LIMITS.title),
    statement: normalizeText(c.statement, LIMITS.statement),
    tags: normalizeTags(c.tags),
    entities: normalizeEntities(c.entities),
    confidence: clampConfidence(c.confidence),
    rationale: normalizeText(c.rationale, LIMITS.rationale),
    trigger: CANDIDATE_TRIGGERS.includes(c.trigger) ? c.trigger : 'correction',
    status: CANDIDATE_STATUSES.includes(c.status) ? c.status : 'pending',
    createdAt: typeof c.createdAt === 'string' ? c.createdAt : new Date().toISOString(),
  }
}

function migrateConfig(raw) {
  const base = defaultConfig()
  const c = raw && typeof raw === 'object' ? raw : {}
  const merged = { ...base, ...c }
  merged.repeatThreshold = Math.max(1, Math.min(10, numOr(merged.repeatThreshold, 2)))
  merged.cooldownMinutes = Math.max(0, Math.min(1440, numOr(merged.cooldownMinutes, 30)))
  merged.memoryIndexMax = Math.max(0, Math.min(200, numOr(merged.memoryIndexMax, 20)))
  merged.judgeConfidenceThreshold = Math.max(0, Math.min(1, numOr(merged.judgeConfidenceThreshold, 0.65)))
  if (!['memory', 'rule'].includes(merged.rememberDefault)) merged.rememberDefault = 'memory'
  if (!['conservative', 'balanced', 'aggressive'].includes(merged.judgeSensitivity)) {
    merged.judgeSensitivity = 'balanced'
  }
  for (const key of ['nudgesEnabled', 'confirmOnNudge', 'autoSaveOnExplicit', 'judgeEnabled', 'judgeSkipTrivialTurns']) {
    merged[key] = Boolean(merged[key])
  }
  for (const key of ['judgeProvider', 'judgeModel']) {
    merged[key] = typeof merged[key] === 'string' ? merged[key].trim() : ''
  }
  return merged
}

function numOr(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Migrate any older state into a complete v3 state.
 * Unknown fields are dropped deliberately: the store owns the shape.
 */
export function migrateState(raw) {
  const base = defaultState()
  const s = raw && typeof raw === 'object' ? raw : {}

  const rules = (Array.isArray(s.rules) ? s.rules : []).map(migrateRule)
  const memories = (Array.isArray(s.memories) ? s.memories : []).map(migrateMemory)
  const candidates = (Array.isArray(s.candidates) ? s.candidates : []).map(migrateCandidate)

  const projectPaths = Array.isArray(s.projectPaths) && s.projectPaths.length
    ? [...new Set(s.projectPaths.filter((p) => typeof p === 'string' && p))]
    : [...new Set([
      ...rules.filter((r) => r.scope === 'project' && r.projectPath).map((r) => r.projectPath),
      ...memories.filter((m) => m.scope === 'project' && m.projectPath).map((m) => m.projectPath),
    ])]

  return {
    version: STATE_VERSION,
    rules,
    memories,
    candidates,
    judgeLog: Array.isArray(s.judgeLog) ? s.judgeLog.slice(-LIMITS.judgeLog) : base.judgeLog,
    trace: Array.isArray(s.trace)
      ? s.trace.filter((t) => isPlainObject(t)).slice(-LIMITS.trace)
      : base.trace,
    config: migrateConfig(s.config),
    projectPaths,
  }
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Keep only active entries; used by every read path that faces the model. */
export function activeOnly(items) {
  return (Array.isArray(items) ? items : []).filter((e) => normalizeStatus(e?.status) === 'active')
}
