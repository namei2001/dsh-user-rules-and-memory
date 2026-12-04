/**
 * StandardsStore — the durable side of the plugin.
 *
 * Owns one JSON file and projects ACTIVE rules into AGENTS.md managed blocks.
 * Design notes:
 * - Writes are serialized through a promise chain and persisted atomically
 *   (tmp file + rename), so a crash cannot leave a half-written store.
 * - AGENTS.md is rewritten only when the rule projection actually changed;
 *   observation and judge traffic no longer touches every historical project.
 * - `projectPaths` remembers every project that ever received a block, so
 *   removing the last project rule still clears that project's file.
 *
 * Node-only (fs); no third-party imports.
 */
import { promises as fs, statSync, existsSync } from 'node:fs'
import path from 'node:path'

import {
  LIMITS,
  STATUSES,
  activeOnly,
  defaultConfig,
  defaultState,
  deriveTitle,
  migrateState,
  newId,
  normalizeScope,
  normalizeStatus,
  normalizeText,
  statementKey,
} from './schema.js'

export const AGENTS_FILE = 'AGENTS.md'
export const MANAGED_BEGIN = '<!-- BEGIN DSH USER STANDARDS (managed by @local/dsh-user-standards) -->'
export const MANAGED_END = '<!-- END DSH USER STANDARDS -->'

const CATEGORY_LABELS = {
  user: '用户偏好 / Preferences',
  feedback: '纠正与反馈 / Corrections & feedback',
  project: '项目约定 / Project conventions',
  reference: '参考资料 / Reference',
}

const CATEGORY_ORDER = ['user', 'feedback', 'project', 'reference']

/** Monotonic suffix for temp state files (see StandardsStore.persist). */
let writeSeq = 0

/** Walk up from cwd to the first directory containing a marker; else cwd. */
export async function findProjectRoot(cwd, markers = ['.git']) {
  const start = path.resolve(cwd || '')
  let dir = start
  for (;;) {
    for (const marker of markers) {
      try {
        await fs.access(path.join(dir, marker))
        return dir
      } catch {
        // try next marker
      }
    }
    const parent = path.dirname(dir)
    if (!parent || parent === dir) return start
    dir = parent
  }
}

/**
 * Synchronous variant of findProjectRoot.
 * The prompt-context renderer must be synchronous, so the memory index cannot
 * await filesystem access; this costs a few `stat` calls per assembly.
 */
export function findProjectRootSync(cwd, markers = ['.git']) {
  const start = path.resolve(cwd || '')
  let dir = start
  for (;;) {
    for (const marker of markers) {
      try {
        const stat = statSync(path.join(dir, marker))
        if (stat) return dir
      } catch {
        // try next marker
      }
    }
    const parent = path.dirname(dir)
    if (!parent || parent === dir) return start
    dir = parent
  }
}

export function samePath(a, b) {
  if (!a || !b) return false
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

/**
 * Resolve a requested project path to the project ROOT.
 *
 * `path.resolve('')` silently means "the process cwd", which is how an entry
 * could be filed under a directory that `renderManagedBlock` never matches.
 * An empty request is therefore rejected instead of defaulted.
 */
export async function resolveProjectPath(requested) {
  const wanted = String(requested || '').trim()
  if (!wanted) return null
  return findProjectRoot(wanted)
}

/**
 * Render the AGENTS.md managed block for one target file.
 *
 * `scope === 'project'` MUST be paired with a `projectPath`: without it every
 * project file would receive every other project's rules, which is exactly the
 * cross-project bleed v2 suffered from.
 */
export function renderManagedBlock(state, scope, projectPath = null) {
  const wanted = normalizeScope(scope)
  const rules = activeOnly(state.rules)
    .filter((r) => normalizeScope(r.scope) === wanted)
    .filter((r) => (wanted === 'project' ? samePath(r.projectPath, projectPath) : true))
    .sort((a, b) => {
      const ai = CATEGORY_ORDER.indexOf(a.category)
      const bi = CATEGORY_ORDER.indexOf(b.category)
      if (ai !== bi) return ai - bi
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    })

  const lines = [
    MANAGED_BEGIN,
    '',
    '## 用户习惯与规则 / User standards',
    '',
    wanted === 'user'
      ? '以下规则由用户设定，适用于所有项目，请始终遵守：'
      : '以下规则由用户设定，仅适用于当前项目，请始终遵守：',
    '',
  ]

  if (!rules.length) {
    lines.push('- （暂无规则 / No rules yet）', '')
  } else {
    for (const category of CATEGORY_ORDER) {
      const group = rules.filter((r) => (r.category || 'user') === category)
      if (!group.length) continue
      lines.push(`### ${CATEGORY_LABELS[category]}`, '')
      for (const rule of group) {
        // Multi-line rules stay readable: continuation lines are indented.
        lines.push(`- ${String(rule.text || '').trim().replace(/\n/g, '\n  ')}`)
      }
      lines.push('')
    }
  }

  lines.push(MANAGED_END)
  return lines.join('\n')
}

/** Signature of everything that affects AGENTS.md output. */
function ruleSignature(state) {
  const parts = activeOnly(state.rules)
    .map((r) => `${r.id}:${r.scope}:${r.category}:${r.text}:${r.projectPath || ''}`)
  return `${(state.projectPaths || []).join('|')}::${parts.sort().join('\u0000')}`
}

export class StandardsStore {
  constructor(home) {
    this.home = home
    this.statePath = path.join(home, 'user-standards.json')
    this.state = null
    this.chain = Promise.resolve()
    this.logger = null
  }

  // ---- persistence ---------------------------------------------------------

  async ensure() {
    if (this.state) return this.state
    let raw = null
    this.existed = false
    try {
      raw = JSON.parse(await fs.readFile(this.statePath, 'utf8'))
      this.existed = true
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        this.logger?.warn?.(`[user-standards] cannot read state: ${err?.message || err}`)
      }
    }
    this.state = raw ? migrateState(raw) : defaultState()
    return this.state
  }

  /**
   * One-time startup pass: load/migrate the state and reconcile every AGENTS.md.
   * Without this, a migrated v2 store (or a profile whose AGENTS.md drifted)
   * stays wrong until the user happens to save a rule again.
   */
  async boot() {
    const existed = this.existed
    const state = await this.ensure()
    // Materialize the state file on first run (or after a failed read), so the
    // user can inspect and hand-edit it from the very first session.
    if (!existed) await this.persist()
    await this.syncAgentsFiles(state)
    return state
  }

  async persist() {
    await fs.mkdir(this.home, { recursive: true })
    const body = `${JSON.stringify(this.state, null, 2)}\n`
    // Unique temp name per write. Two Harness processes (a second GUI instance,
    // or a summary agent) can write the same `$DSH_HOME` concurrently; a shared
    // `${statePath}.tmp` lets one writer rename the file out from under the
    // other, which surfaced in real use as
    // `ENOENT: no such file or directory, rename '...json.tmp'`.
    const tmp = `${this.statePath}.${process.pid}.${(writeSeq = (writeSeq + 1) % 1e6)}.tmp`
    await fs.writeFile(tmp, body, 'utf8')
    // On Windows, replacing a file another process holds open fails with EPERM
    // (not a share violation), so retry briefly before giving up on atomicity.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await fs.rename(tmp, this.statePath)
        return
      } catch (error) {
        const code = error?.code
        if (code !== 'ENOENT' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
          try {
            await fs.unlink(tmp)
          } catch {
            // already gone
          }
          throw error
        }
        if (attempt === 3) break
        await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1)))
      }
    }
    // Last resort: a direct write. A briefly non-atomic write beats dropping the
    // state, and the caller's in-memory copy is authoritative either way.
    try {
      await fs.unlink(tmp)
    } catch {
      // already gone
    }
    await fs.writeFile(this.statePath, body, 'utf8')
  }

  /**
   * Serialize one mutation. `fn(state)` may return a value.
   * `options.touchRules` forces (true) or forbids (false) the AGENTS.md
   * projection; by default it runs only when the rule projection changed.
   */
  mutate(fn, options = {}) {
    const next = this.chain.then(async () => {
      const state = await this.ensure()
      const before = ruleSignature(state)
      const result = await fn(state)
      const changed = ruleSignature(state) !== before
      await this.persist()
      if (options.touchRules ?? changed) await this.syncAgentsFiles(state)
      return result
    })
    this.chain = next.catch((err) => {
      this.logger?.warn?.(`[user-standards] write failed: ${err?.message || err}`)
    })
    return next
  }

  // ---- AGENTS.md projection ----------------------------------------------

  agentsPathFor(scope, projectPath) {
    if (scope === 'project') return path.join(path.resolve(projectPath || ''), AGENTS_FILE)
    return path.join(this.home, AGENTS_FILE)
  }

  async syncAgents(scope, projectPath, state) {
    const file = this.agentsPathFor(scope, projectPath)
    // Never create a project directory that no longer exists. `mkdir` below is
    // recursive, so without this guard a deleted (or temporarily unmounted)
    // project would be silently resurrected just to hold an AGENTS.md.
    if (normalizeScope(scope) === 'project') {
      try {
        if (!existsSync(path.dirname(file))) return
      } catch {
        return
      }
    }
    let existing = ''
    try {
      existing = await fs.readFile(file, 'utf8')
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }

    const wanted = normalizeScope(scope)
    const hasRules = activeOnly(state.rules).some((r) => normalizeScope(r.scope) === wanted
      && (wanted === 'project' ? samePath(r.projectPath, projectPath) : true))
    // Never create an empty placeholder block in a profile that has no rules
    // for that target: an AGENTS.md that only says "no rules yet" is noise in
    // every future prompt. An existing block is still rewritten to clear it.
    if (!existing && !hasRules) return

    const begin = existing.indexOf(MANAGED_BEGIN)
    const end = existing.indexOf(MANAGED_END)
    const stripped = begin !== -1 && end > begin
      ? existing.slice(0, begin) + existing.slice(end + MANAGED_END.length)
      : existing

    const block = renderManagedBlock(state, scope, projectPath)
    // A brand-new file must NOT start with blank lines; an existing file keeps
    // its hand-written text above the block, separated by one blank line.
    const kept = stripped.trimEnd()
    const next = kept ? `${kept}\n\n${block}\n` : `${block}\n`

    // Do not rewrite an unchanged file: keeps mtimes stable and avoids
    // pointless instruction reloads inside the runtime.
    if (next === existing) return
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, next, 'utf8')
  }

  async syncAgentsFiles(state) {
    // Two phases on purpose: render every known path first (so a project that
    // just lost its last rule still gets its block cleared), then forget paths
    // that own nothing any more. Keeping them forever is what made the review
    // UI offer long-dead folders as targets.
    for (const rule of state.rules) {
      if (rule.scope !== 'project' || !rule.projectPath) continue
      if (!state.projectPaths.some((p) => samePath(p, rule.projectPath))) {
        state.projectPaths.push(rule.projectPath)
      }
    }

    await this.syncAgents('user', null, state)
    for (const projectPath of [...state.projectPaths]) {
      try {
        await this.syncAgents('project', projectPath, state)
      } catch (err) {
        this.logger?.warn?.(`[user-standards] cannot rewrite ${projectPath}: ${err?.message || err}`)
      }
    }

    const owned = state.projectPaths.filter((p) => state.rules.some((r) => r.scope === 'project'
      && samePath(r.projectPath, p) && normalizeStatus(r.status) === 'active'))
    if (owned.length !== state.projectPaths.length) {
      state.projectPaths = owned
      // Callers persist BEFORE projecting, so the pruned list would otherwise
      // live only in memory and come back from disk on the next load.
      if (this.state) {
        try {
          await this.persist()
        } catch (err) {
          this.logger?.warn?.(`[user-standards] cannot persist pruned paths: ${err?.message || err}`)
        }
      }
    }
  }

  // ---- reads ---------------------------------------------------------------

  async snapshot() {
    return this.ensure()
  }

  async publicState() {
    const s = await this.ensure()
    const rules = activeOnly(s.rules)
    const memories = activeOnly(s.memories)
    return {
      version: s.version,
      rules: s.rules,
      memories: s.memories,
      candidates: s.candidates,
      config: s.config,
      judgeLog: s.judgeLog,
      // Why the chain stopped for recent turns. Kept apart from judgeLog so a
      // routine skip cannot push a real judgement out of its bounded window.
      trace: s.trace || [],
      stats: {
        totalRules: rules.length,
        userRules: rules.filter((r) => normalizeScope(r.scope) === 'user').length,
        projectRules: rules.filter((r) => normalizeScope(r.scope) === 'project').length,
        totalMemories: memories.length,
        pendingCandidates: s.candidates.filter((c) => c.status === 'pending').length,
        inactiveRules: s.rules.length - rules.length,
        inactiveMemories: s.memories.length - memories.length,
      },
      agentsPath: this.agentsPathFor('user', null),
      // Projects this store has ever written to, plus any project a pending
      // candidate remembers — the review UI needs a pickable path when the
      // user switches a candidate from user scope to project scope.
      // Only resolved project roots are offered: a candidate's raw `cwd` may be
      // a nested working directory that `renderManagedBlock` would never match,
      // so it belongs in the "location" line, not in the picker.
      projects: [...new Set([
        ...(s.projectPaths || []),
        ...s.rules.map((r) => r.projectPath).filter(Boolean),
        ...s.memories.map((m) => m.projectPath).filter(Boolean),
        ...s.candidates.map((c) => c.projectPath).filter(Boolean),
      ])].sort(),
    }
  }

  /** Entries visible to one project: user scope plus that project's entries. */
  visibleTo(state, layer, projectRoot) {
    const list = layer === 'rule' ? state.rules : state.memories
    return activeOnly(list).filter((e) => {
      if (normalizeScope(e.scope) === 'user') return true
      if (!projectRoot) return false
      return samePath(e.projectPath, projectRoot)
    })
  }

  // ---- rules ---------------------------------------------------------------

  async saveRule(text, options = {}) {
    const clean = normalizeText(text)
    if (!clean) return { status: 'empty' }
    const scope = normalizeScope(options.scope)
    const projectPath = scope === 'project' ? await resolveProjectPath(options.projectPath) : null
    if (scope === 'project' && !projectPath) return { status: 'no-project' }

    return this.mutate((s) => {
      const pool = activeOnly(s.rules)
        .filter((r) => normalizeScope(r.scope) === scope)
        .filter((r) => scope !== 'project' || samePath(r.projectPath, projectPath))
      const twin = pool.find((r) => statementKey(r.text) === statementKey(clean))
      if (twin) return { status: 'duplicate', entry: twin }
      if (pool.length >= LIMITS.ruleCount) return { status: 'limit' }

      const now = new Date().toISOString()
      const rule = {
        id: newId('rule'),
        title: normalizeText(options.title, LIMITS.title) || deriveTitle(clean),
        text: clean,
        category: options.category || 'user',
        scope,
        projectPath,
        tags: options.tags || [],
        status: 'active',
        supersedes: options.supersedes || null,
        evidence: options.evidence || null,
        source: options.source || 'settings',
        createdAt: now,
        updatedAt: now,
      }
      if (rule.supersedes) markSuperseded(s, 'rule', rule.supersedes, rule.id, now)
      s.rules.push(rule)
      return { status: 'created', entry: rule }
    })
  }

  async updateRule(id, patch) {
    const asObject = patch && typeof patch === 'object'
    return this.mutate((s) => {
      const rule = s.rules.find((r) => r.id === id)
      if (!rule) return { status: 'not-found' }
      if (asObject ? patch.text != null : patch != null) {
        const clean = normalizeText(asObject ? patch.text : patch)
        if (!clean) return { status: 'empty' }
        rule.text = clean
        if (!asObject || !patch.title) rule.title = deriveTitle(clean)
      }
      if (asObject) {
        if (patch.title) rule.title = normalizeText(patch.title, LIMITS.title)
        if (patch.category && CATEGORY_LABELS[patch.category]) rule.category = patch.category
        if (patch.status && STATUSES.includes(patch.status)) rule.status = patch.status
        if (patch.tags) rule.tags = patch.tags
      }
      rule.updatedAt = new Date().toISOString()
      return { status: 'updated', entry: rule }
    })
  }

  async removeRule(id) {
    return this.mutate((s) => {
      const removed = s.rules.find((r) => r.id === id)
      if (!removed) return { status: 'not-found' }
      s.rules = s.rules.filter((r) => r.id !== id)
      for (const r of s.rules) {
        if (r.supersedes === id) r.supersedes = null
      }
      return { status: 'removed' }
    })
  }

  // ---- memories ------------------------------------------------------------

  async saveMemory(text, options = {}) {
    const clean = normalizeText(text)
    if (!clean) return { status: 'empty' }
    const scope = normalizeScope(options.scope)
    const projectPath = scope === 'project' ? await resolveProjectPath(options.projectPath) : null
    if (scope === 'project' && !projectPath) return { status: 'no-project' }

    return this.mutate((s) => {
      const pool = activeOnly(s.memories)
        .filter((m) => normalizeScope(m.scope) === scope)
        .filter((m) => scope !== 'project' || samePath(m.projectPath, projectPath))
      const twin = pool.find((m) => statementKey(m.text) === statementKey(clean))
      if (twin) return { status: 'duplicate', entry: twin }
      if (pool.length >= LIMITS.memoryCount) return { status: 'limit' }

      const now = new Date().toISOString()
      const memory = {
        id: newId('mem'),
        title: normalizeText(options.title, LIMITS.title) || deriveTitle(clean),
        text: clean,
        kind: options.kind || 'context',
        scope,
        projectPath,
        tags: options.tags || [],
        entities: options.entities || [],
        stability: options.stability || 'durable',
        status: 'active',
        supersedes: options.supersedes || null,
        hitCount: 0,
        lastRecallAt: null,
        evidence: options.evidence || null,
        source: options.source || 'settings',
        createdAt: now,
        updatedAt: now,
      }
      if (memory.supersedes) markSuperseded(s, 'memory', memory.supersedes, memory.id, now)
      s.memories.push(memory)
      return { status: 'created', entry: memory }
    }, { touchRules: false })
  }

  async updateMemory(id, patch) {
    const asObject = patch && typeof patch === 'object'
    return this.mutate((s) => {
      const memory = s.memories.find((m) => m.id === id)
      if (!memory) return { status: 'not-found' }
      if (asObject ? patch.text != null : patch != null) {
        const clean = normalizeText(asObject ? patch.text : patch)
        if (!clean) return { status: 'empty' }
        memory.text = clean
        if (!asObject || !patch.title) memory.title = deriveTitle(clean)
      }
      if (asObject) {
        if (patch.title) memory.title = normalizeText(patch.title, LIMITS.title)
        if (patch.kind) memory.kind = patch.kind
        if (patch.status && STATUSES.includes(patch.status)) memory.status = patch.status
        if (patch.tags) memory.tags = patch.tags
        if (patch.stability) memory.stability = patch.stability
      }
      memory.updatedAt = new Date().toISOString()
      return { status: 'updated', entry: memory }
    }, { touchRules: false })
  }

  async removeMemory(id) {
    return this.mutate((s) => {
      const removed = s.memories.find((m) => m.id === id)
      if (!removed) return { status: 'not-found' }
      s.memories = s.memories.filter((m) => m.id !== id)
      for (const m of s.memories) {
        if (m.supersedes === id) m.supersedes = null
      }
      return { status: 'removed' }
    }, { touchRules: false })
  }

  /** Mark an entry superseded by another; the successor keeps a back-pointer. */
  async supersede(layer, oldId, successorId) {
    return this.mutate((s) => {
      const list = layer === 'rule' ? s.rules : s.memories
      const old = list.find((e) => e.id === oldId)
      if (!old) return { status: 'not-found' }
      const now = new Date().toISOString()
      old.status = 'superseded'
      old.supersededBy = successorId || null
      old.updatedAt = now
      const successor = successorId ? list.find((e) => e.id === successorId) : null
      if (successor) {
        successor.supersedes = oldId
        successor.updatedAt = now
      }
      return { status: 'superseded', entry: old }
    }, { touchRules: layer === 'rule' })
  }

  /** Archive (hide from injection and index) without losing history. */
  async archive(layer, id) {
    return this.mutate((s) => {
      const list = layer === 'rule' ? s.rules : s.memories
      const entry = list.find((e) => e.id === id)
      if (!entry) return { status: 'not-found' }
      entry.status = 'archived'
      entry.updatedAt = new Date().toISOString()
      return { status: 'archived', entry }
    }, { touchRules: layer === 'rule' })
  }

  /** Move an entry between layers (memory ⇄ rule) keeping scope, text and tags. */
  async promote(layer, id, targetLayer) {
    if (!['rule', 'memory'].includes(targetLayer) || targetLayer === layer) {
      return { status: 'invalid' }
    }
    const sourceKey = layer === 'rule' ? 'rules' : 'memories'
    const targetKey = targetLayer === 'rule' ? 'rules' : 'memories'
    return this.mutate((s) => {
      const entry = s[sourceKey].find((e) => e.id === id)
      if (!entry) return { status: 'not-found' }
      const now = new Date().toISOString()
      entry.status = 'archived'
      entry.updatedAt = now
      const base = {
        id: newId(targetLayer === 'rule' ? 'rule' : 'mem'),
        title: entry.title,
        text: entry.text,
        scope: entry.scope,
        projectPath: entry.projectPath || null,
        tags: entry.tags || [],
        status: 'active',
        supersedes: entry.id,
        evidence: entry.evidence || null,
        source: 'promoted',
        createdAt: now,
        updatedAt: now,
      }
      const moved = targetLayer === 'rule'
        ? { ...base, category: 'user' }
        : { ...base, kind: 'context', entities: [], stability: 'durable', hitCount: 0, lastRecallAt: null }
      s[targetKey].push(moved)
      return { status: 'promoted', entry: moved }
    }, { touchRules: layer === 'rule' || targetLayer === 'rule' })
  }

  /**
   * Split one long entry into several shorter ones.
   *
   * A long rule is not a style problem: the whole managed block is injected into
   * every turn, so a 1.7 KB blob of prose is paid on every request. Splitting
   * keeps the knowledge while letting the user archive the pieces they no longer
   * want — and lets the judge/recall work on statements short enough to match.
   *
   * The source entry is archived (never deleted) and the pieces carry
   * `supersedes` back to it, so history stays traceable.
   *
   * @param {'rule'|'memory'} layer
   * @param {string} id
   * @param {string[]} texts  statements for the replacement entries
   */
  async split(layer, id, texts) {
    const pieces = (Array.isArray(texts) ? texts : [])
      .map((t) => normalizeText(t))
      .filter(Boolean)
    if (pieces.length < 2) return { status: 'too-few' }
    if (pieces.length > 20) return { status: 'too-many' }

    const key = layer === 'rule' ? 'rules' : 'memories'
    return this.mutate((s) => {
      const list = s[key]
      const source = list.find((e) => e.id === id)
      if (!source) return { status: 'not-found' }
      const now = new Date().toISOString()
      const created = []
      for (const text of pieces) {
        const twin = list.find((e) => e.status === 'active'
          && normalizeScope(e.scope) === normalizeScope(source.scope)
          && statementKey(e.text) === statementKey(text))
        if (twin) continue
        const base = {
          id: newId(layer === 'rule' ? 'rule' : 'mem'),
          title: deriveTitle(text),
          text,
          scope: source.scope,
          projectPath: source.projectPath || null,
          tags: source.tags || [],
          status: 'active',
          supersedes: source.id,
          evidence: source.evidence || null,
          source: 'split',
          createdAt: now,
          updatedAt: now,
        }
        created.push(layer === 'rule'
          ? { ...base, category: source.category || 'user' }
          : { ...base, kind: source.kind || 'context', entities: source.entities || [], stability: source.stability || 'durable', hitCount: 0, lastRecallAt: null })
      }
      if (created.length === 0) return { status: 'duplicate' }
      list.push(...created)
      source.status = 'archived'
      source.updatedAt = now
      return { status: 'split', count: created.length, entries: created, archived: source.id }
    }, { touchRules: layer === 'rule' })
  }

  // ---- candidates ----------------------------------------------------------

  async addCandidate(candidate) {
    return this.mutate((s) => {
      s.candidates.push(candidate)
      const pending = s.candidates.filter((c) => c.status === 'pending')
      if (pending.length > LIMITS.candidateCount) {
        for (const c of pending.slice(0, pending.length - LIMITS.candidateCount)) c.status = 'expired'
      }
      if (s.candidates.length > LIMITS.candidateCount * 3) {
        s.candidates = s.candidates.slice(-LIMITS.candidateCount * 3)
      }
      return { status: 'created', entry: candidate }
    }, { touchRules: false })
  }

  async resolveCandidate(id, status) {
    return this.mutate((s) => {
      const candidate = s.candidates.find((c) => c.id === id)
      if (!candidate) return { status: 'not-found' }
      candidate.status = status
      candidate.resolvedAt = new Date().toISOString()
      return { status: 'updated', entry: candidate }
    }, { touchRules: false })
  }

  /**
   * Pending candidates for ONE conversation.
   *
   * The match is strict on purpose. It used to accept `!c.sessionId` as "belongs
   * to everyone", which leaked a candidate from one project into every other
   * conversation: a candidate stored without a session (an agent that had none
   * at the time) or a query with no session at all returned the whole backlog.
   * A review card must fail closed — an unknown session sees nothing — while
   * the settings page asks for the all-session view explicitly.
   */
  async pendingCandidates(sessionId) {
    const s = await this.ensure()
    if (!sessionId) return []
    return s.candidates.filter((c) => c.status === 'pending' && c.sessionId === sessionId)
  }

  /**
   * Apply one approved candidate: create / update / supersede.
   * The single write path shared by the review card, the inbox and the agent.
   */
  async applyCandidate(id, overrides = {}) {
    const s = await this.ensure()
    const candidate = s.candidates.find((c) => c.id === id)
    if (!candidate) return { status: 'not-found' }
    if (candidate.status !== 'pending') {
      return { status: 'already-resolved', entry: candidate }
    }

    const layer = overrides.layer === 'rule' || overrides.layer === 'memory'
      ? overrides.layer
      : candidate.layer
    const scope = normalizeScope(overrides.scope || candidate.scope)
    const text = normalizeText(overrides.text != null ? overrides.text : candidate.statement)
    if (!text) return { status: 'empty' }

    // Resolve to the project ROOT, not the raw cwd: `renderManagedBlock` and
    // `visibleTo` match a project entry with `samePath(e.projectPath, root)`,
    // so storing a nested working directory would write a rule that never
    // injects anywhere. `findProjectRoot` falls back to its input, so a plain
    // directory (no `.git`) keeps the path the user actually chose.
    let projectPath = null
    if (scope === 'project') {
      const requested = overrides.projectPath || candidate.projectPath || candidate.cwd || ''
      projectPath = await resolveProjectPath(requested)
    }
    if (scope === 'project' && !projectPath) return { status: 'no-project' }

    const evidence = {
      sessionId: candidate.sessionId || null,
      candidateId: candidate.id,
      rationale: candidate.rationale || '',
      confidence: candidate.confidence ?? null,
      trigger: candidate.trigger || null,
    }
    const supersedes = candidate.action === 'supersede' && candidate.targetId ? candidate.targetId : null

    let result
    if (candidate.action === 'update' && candidate.targetId) {
      result = layer === 'rule'
        ? await this.updateRule(candidate.targetId, { text })
        : await this.updateMemory(candidate.targetId, { text })
    } else if (layer === 'rule') {
      result = await this.saveRule(text, {
        scope,
        projectPath,
        category: candidate.category,
        tags: candidate.tags,
        supersedes,
        source: 'review-approved',
        evidence,
      })
    } else {
      result = await this.saveMemory(text, {
        scope,
        projectPath,
        kind: candidate.kind,
        tags: candidate.tags,
        entities: candidate.entities,
        supersedes,
        source: 'review-approved',
        evidence,
      })
    }

    if (['created', 'updated', 'duplicate'].includes(result.status)) {
      await this.mutate((state) => {
        const live = state.candidates.find((c) => c.id === id)
        if (live) {
          live.status = 'approved'
          live.resolvedAt = new Date().toISOString()
          live.appliedId = result.entry?.id || null
        }
      }, { touchRules: false })
    }
    return result
  }

  // ---- judge log -----------------------------------------------------------

  async logJudgement(entry) {
    return this.mutate((s) => {
      s.judgeLog.push(entry)
      if (s.judgeLog.length > LIMITS.judgeLog) s.judgeLog = s.judgeLog.slice(-LIMITS.judgeLog)
    }, { touchRules: false })
  }

  /**
   * Record why the judgement chain stopped for a turn.
   *
   * Diagnostic only, and deliberately de-duplicated: most turns end in a routine
   * skip (no trigger, trivial turn) and a per-turn entry would cycle the real
   * judgements out of the bounded log within a few minutes of normal use. A
   * repeat of the same reason within traceQuietMs is dropped, and this never
   * touches judgeLog.
   */
  async logTrace(entry) {
    return this.mutate((s) => {
      if (!Array.isArray(s.trace)) s.trace = []
      const last = [...s.trace].reverse().find((t) => t && t.reason === entry.reason)
      const now = Date.parse(entry.at) || Date.now()
      const previous = last ? Date.parse(last.at) : NaN
      if (Number.isFinite(previous) && now - previous < LIMITS.traceQuietMs) return
      s.trace.push(entry)
      if (s.trace.length > LIMITS.trace) s.trace = s.trace.slice(-LIMITS.trace)
    }, { touchRules: false })
  }

  // ---- config --------------------------------------------------------------

  async updateConfig(patch) {
    return this.mutate((s) => {
      const before = JSON.stringify(s.config)
      const next = { ...s.config }
      const source = patch && typeof patch === 'object' ? patch : {}
      const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback)

      for (const key of Object.keys(source)) {
        if (!(key in defaultConfig())) continue
        next[key] = source[key]
      }

      next.repeatThreshold = Math.max(1, Math.min(10, num(next.repeatThreshold, 2)))
      next.cooldownMinutes = Math.max(0, Math.min(1440, num(next.cooldownMinutes, 30)))
      next.memoryIndexMax = Math.max(0, Math.min(200, num(next.memoryIndexMax, 20)))
      next.judgeConfidenceThreshold = Math.max(0, Math.min(1, num(next.judgeConfidenceThreshold, 0.65)))
      if (!['memory', 'rule'].includes(next.rememberDefault)) next.rememberDefault = 'memory'
      if (!['conservative', 'balanced', 'aggressive'].includes(next.judgeSensitivity)) {
        next.judgeSensitivity = 'balanced'
      }
      for (const key of ['nudgesEnabled', 'confirmOnNudge', 'autoSaveOnExplicit', 'judgeEnabled', 'judgeSkipTrivialTurns']) {
        if (key in source) next[key] = Boolean(source[key])
      }
      for (const key of ['judgeProvider', 'judgeModel']) {
        next[key] = typeof next[key] === 'string' ? next[key].trim() : ''
      }

      s.config = next
      return {
        status: before === JSON.stringify(next) ? 'unchanged' : 'updated',
        config: next,
      }
    }, { touchRules: false })
  }
}

function markSuperseded(state, layer, oldId, successorId, now) {
  const list = layer === 'rule' ? state.rules : state.memories
  const old = list.find((e) => e.id === oldId)
  if (!old) return
  old.status = 'superseded'
  old.supersededBy = successorId
  old.updatedAt = now
}
