/**
 * Data-model + projection tests for src/store.js and src/schema.js.
 *
 * Focus: the lifecycle semantics the judge and the review card depend on, and
 * the AGENTS.md projection contract (active rules only, per scope, no churn).
 *
 * Run: node --test tests/store.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { StandardsStore, MANAGED_BEGIN, MANAGED_END, renderManagedBlock, samePath } from '../src/store.js'
import {
  STATE_VERSION,
  makeCandidate,
  migrateState,
  defaultState,
  deriveTitle,
  normalizeText,
  LIMITS,
} from '../src/schema.js'

const tmpHome = () => mkdtemp(join(tmpdir(), 'dsus-store-'))

/** A project directory with a .git marker so project scope is unambiguous. */
async function makeProject() {
  const dir = await mkdtemp(join(tmpdir(), 'dsus-proj-'))
  await mkdir(join(dir, '.git'), { recursive: true })
  return dir
}

const agentsText = async (p) => (existsSync(p) ? readFile(p, 'utf8') : '')

test('fresh store seeds a v3 state file and no AGENTS.md', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)

  // Production calls boot(): it materializes the state file, so a user can
  // inspect or hand-edit it from the very first session.
  const state = await store.boot()
  assert.equal(state.version, STATE_VERSION)
  assert.deepEqual(state.rules, [])
  assert.deepEqual(state.memories, [])
  assert.equal(existsSync(join(home, 'user-standards.json')), true)

  // An empty store must not create a pointless AGENTS.md.
  assert.equal(existsSync(join(home, 'AGENTS.md')), false, 'no AGENTS.md until a rule exists')
  await rm(home, { recursive: true, force: true })
})

test('user rule lands in the managed block, project rule does not', async () => {
  const home = await tmpHome()
  const project = await makeProject()
  const store = new StandardsStore(home)

  const r1 = await store.saveRule('所有回复使用中文', { scope: 'user' })
  assert.equal(r1.status, 'created')
  const r2 = await store.saveRule('本仓库提交信息使用英文', { scope: 'project', projectPath: project })
  assert.equal(r2.status, 'created')

  const global = await agentsText(join(home, 'AGENTS.md'))
  assert.match(global, /所有回复使用中文/)
  assert.ok(!global.includes('本仓库提交信息使用英文'), 'project rule leaked into global AGENTS.md')

  const projectFile = await agentsText(join(project, 'AGENTS.md'))
  assert.match(projectFile, /本仓库提交信息使用英文/)
  assert.ok(!projectFile.includes('所有回复使用中文'), 'user rule leaked into project AGENTS.md')

  for (const body of [global, projectFile]) {
    assert.ok(body.startsWith(MANAGED_BEGIN), 'managed block must open the file it owns')
    assert.ok(body.trimEnd().endsWith(MANAGED_END))
  }
  await rm(home, { recursive: true, force: true })
  await rm(project, { recursive: true, force: true })
})

test('duplicate rules are rejected, near-duplicates are not silently merged', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  assert.equal((await store.saveRule('所有回复使用中文')).status, 'created')
  // Whitespace, case and a trailing terminator do not make a new rule.
  assert.equal((await store.saveRule('所有回复使用中文。')).status, 'duplicate')
  assert.equal((await store.saveRule('  所有回复使用中文  ')).status, 'duplicate')
  // Only the judge may call two different statements a duplicate; the store
  // must not silently merge them.
  assert.equal((await store.saveRule('所有回复使用中文，不要夹英文')).status, 'created')
  await rm(home, { recursive: true, force: true })
})

test('managed block preserves user-written text outside the markers', async () => {
  const home = await tmpHome()
  const file = join(home, 'AGENTS.md')
  await writeFile(file, '# 我的 AGENTS\n\n手写内容\n', 'utf8')
  const store = new StandardsStore(home)
  await store.saveRule('始终使用 TypeScript', { scope: 'user' })
  const body = await agentsText(file)
  assert.match(body, /手写内容/)
  assert.match(body, /始终使用 TypeScript/)
  assert.equal(body.indexOf('手写内容') < body.indexOf(MANAGED_BEGIN), true, 'user text must stay above the block')
  await rm(home, { recursive: true, force: true })
})

test('removing the last project rule clears that project file but keeps others', async () => {
  const home = await tmpHome()
  const p1 = await makeProject()
  const p2 = await makeProject()
  const store = new StandardsStore(home)

  const a = await store.saveRule('p1 用 pnpm', { scope: 'project', projectPath: p1 })
  await store.saveRule('p2 用 npm', { scope: 'project', projectPath: p2 })
  await store.saveRule('全局规则', { scope: 'user' })

  await store.removeRule(a.entry.id)
  const p1Body = await agentsText(join(p1, 'AGENTS.md'))
  assert.ok(!p1Body.includes('p1 用 pnpm'), 'stale project rule survived removal')
  assert.ok(p1Body.includes(MANAGED_BEGIN) && p1Body.includes(MANAGED_END), 'block kept with an empty placeholder')
  assert.match(await agentsText(join(p2, 'AGENTS.md')), /p2 用 npm/, 'sibling project lost its rule')
  assert.match(await agentsText(join(home, 'AGENTS.md')), /全局规则/)

  await rm(home, { recursive: true, force: true })
  await rm(p1, { recursive: true, force: true })
  await rm(p2, { recursive: true, force: true })
})

test('a project that no longer exists is forgotten instead of rewritten', async () => {
  const home = await tmpHome()
  const project = await makeProject()
  const store = new StandardsStore(home)

  const saved = await store.saveRule('该目录用 pnpm', { scope: 'project', projectPath: project })
  let state = await store.ensure()
  assert.equal(state.projectPaths.length, 1)

  // Simulate the folder being deleted while its rule is still stored: the rule
  // must survive, but the plugin must not resurrect the directory (nor keep
  // rewriting a block into it).
  await rm(project, { recursive: true, force: true })
  await store.syncAgentsFiles(state)
  assert.equal(existsSync(join(project, 'AGENTS.md')), false, 'deleted dir was recreated')
  state = await store.ensure()
  assert.equal(state.rules.find((r) => r.id === saved.entry.id).status, 'active', 'rule lost')

  // Once that rule is gone, the dead path is forgotten too — otherwise the
  // review UI keeps offering it as a target forever.
  await store.removeRule(saved.entry.id)
  state = await store.ensure()
  assert.equal(state.projectPaths.length, 0, 'dead project path was not pruned')

  // ...and the pruned list must reach disk, not just the in-memory copy.
  const reloaded = new StandardsStore(home)
  const reloadedState = await reloaded.ensure()
  assert.equal(reloadedState.projectPaths.length, 0, 'pruned paths came back on reload')

  // A live project that still owns a rule is kept.
  const alive = await makeProject()
  await store.saveRule('该目录用 npm', { scope: 'project', projectPath: alive })
  state = await store.ensure()
  await store.syncAgentsFiles(state)
  state = await store.ensure()
  assert.equal(state.projectPaths.length, 1, 'live project path was pruned')

  await rm(home, { recursive: true, force: true })
  await rm(alive, { recursive: true, force: true })
})

test('AGENTS.md is not rewritten when only a memory changes', async () => {  const home = await tmpHome()
  const store = new StandardsStore(home)
  await store.saveRule('规则一', { scope: 'user' })
  const file = join(home, 'AGENTS.md')
  const before = await stat(file)

  await new Promise((r) => setTimeout(r, 20))
  await store.saveMemory('我喜欢浓缩咖啡', { scope: 'user' })
  await store.saveMemory('我在东京', { scope: 'user' })

  const after = await stat(file)
  assert.equal(after.mtimeMs, before.mtimeMs, 'a memory write must not touch AGENTS.md')
  const body = await agentsText(file)
  assert.ok(!body.includes('浓缩咖啡'), 'memories must never be projected into AGENTS.md')
  await rm(home, { recursive: true, force: true })
})

test('memory CRUD is independent of rule projection and keeps lifecycle fields', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const created = await store.saveMemory('我的时区是东京', {
    scope: 'user', kind: 'preference', tags: ['时区'], entities: ['东京'],
  })
  assert.equal(created.status, 'created')
  assert.equal(created.entry.kind, 'preference')
  assert.equal(created.entry.status, 'active')
  assert.equal(created.entry.hitCount, 0)
  assert.deepEqual(created.entry.tags, ['时区'])

  const upd = await store.updateMemory(created.entry.id, { text: '我的时区是 JST(东京)', tags: ['时区', 'jst'] })
  assert.equal(upd.status, 'updated')
  assert.match(upd.entry.text, /JST/)
  assert.deepEqual(upd.entry.tags, ['时区', 'jst'])

  const del = await store.removeMemory(created.entry.id)
  assert.equal(del.status, 'removed')
  const state = await store.ensure()
  assert.equal(state.memories.length, 0)
  await rm(home, { recursive: true, force: true })
})

test('supersede keeps the old row as history and hides it from injection', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const oldMem = await store.saveMemory('Chrome headless 无法启动', { scope: 'user' })
  const newMem = await store.saveMemory('Chrome headless 可以启动，但需要完整访问权限', { scope: 'user' })

  const res = await store.supersede('memory', oldMem.entry.id, newMem.entry.id)
  assert.equal(res.status, 'superseded')

  const state = await store.ensure()
  const oldRow = state.memories.find((m) => m.id === oldMem.entry.id)
  const newRow = state.memories.find((m) => m.id === newMem.entry.id)
  assert.equal(oldRow.status, 'superseded')
  assert.equal(oldRow.supersededBy, newMem.entry.id)
  assert.equal(newRow.supersedes, oldMem.entry.id)

  const visible = store.visibleTo(state, 'memory', null).map((m) => m.id)
  assert.ok(!visible.includes(oldMem.entry.id), 'superseded memory still visible')
  assert.ok(visible.includes(newMem.entry.id))
  await rm(home, { recursive: true, force: true })
})

test('superseding a rule removes it from AGENTS.md and adds the successor', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const a = await store.saveRule('提交信息用英文', { scope: 'user' })
  const b = await store.saveRule('提交信息用中文', { scope: 'user' })
  await store.supersede('rule', a.entry.id, b.entry.id)

  const body = await agentsText(join(home, 'AGENTS.md'))
  assert.ok(!body.includes('提交信息用英文'), 'superseded rule still projected')
  assert.match(body, /提交信息用中文/)
  await rm(home, { recursive: true, force: true })
})

test('archive hides a rule without deleting it', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const r = await store.saveRule('临时规则', { scope: 'user' })
  await store.archive('rule', r.entry.id)
  const state = await store.ensure()
  assert.equal(state.rules.find((x) => x.id === r.entry.id).status, 'archived')
  const body = await agentsText(join(home, 'AGENTS.md'))
  assert.ok(!body.includes('临时规则'))
  const pub = await store.publicState()
  assert.equal(pub.stats.inactiveRules, 1)
  await rm(home, { recursive: true, force: true })
})

test('promote moves memory → rule and keeps a supersedes back-pointer', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const mem = await store.saveMemory('以后都用 pnpm', { scope: 'user' })
  const promoted = await store.promote('memory', mem.entry.id, 'rule')
  assert.equal(promoted.status, 'promoted')
  assert.equal(promoted.entry.supersedes, mem.entry.id)

  const state = await store.ensure()
  assert.equal(state.memories.find((m) => m.id === mem.entry.id).status, 'archived')
  assert.match(await agentsText(join(home, 'AGENTS.md')), /以后都用 pnpm/)
  await rm(home, { recursive: true, force: true })
})

test('applyCandidate is the single write path and honours overrides', async () => {
  const home = await tmpHome()
  const project = await makeProject()
  const store = new StandardsStore(home)

  const cand = makeCandidate(
    {
      worthy: true,
      action: 'create',
      layer: 'memory',
      scope: 'user',
      title: '包管理器',
      statement: '这个仓库使用 pnpm',
      tags: ['pnpm'],
      confidence: 0.8,
      rationale: 'user said so',
    },
    { sessionId: 'sess-1', cwd: project, trigger: 'explicit' },
  )
  await store.addCandidate(cand)

  const pending = await store.pendingCandidates('sess-1')
  assert.equal(pending.length, 1)
  assert.equal((await store.pendingCandidates('sess-2')).length, 0, 'candidates must not leak across sessions')

  // Review card switches layer and scope before confirming.
  const applied = await store.applyCandidate(cand.id, { layer: 'rule', scope: 'project', projectPath: project })
  assert.equal(applied.status, 'created')
  assert.equal(applied.entry.scope, 'project')
  assert.ok(samePath(applied.entry.projectPath, resolve(project)))

  const state = await store.ensure()
  assert.equal(state.candidates.find((c) => c.id === cand.id).status, 'approved')
  assert.equal(state.candidates.find((c) => c.id === cand.id).appliedId, applied.entry.id)
  assert.match(await agentsText(join(project, 'AGENTS.md')), /这个仓库使用 pnpm/)
  await rm(home, { recursive: true, force: true })
  await rm(project, { recursive: true, force: true })
})

test('a candidate without a session id belongs to nobody', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  // A judge run from an agent that had no session id files a candidate with
  // `sessionId: null`. It used to match EVERY session, which is how a card from
  // one project surfaced in another.
  const orphan = makeCandidate(
    { worthy: true, action: 'create', layer: 'memory', scope: 'user', statement: '孤儿候选', confidence: 0.9 },
    { sessionId: null, trigger: 'correction' },
  )
  await store.addCandidate(orphan)

  assert.equal((await store.pendingCandidates('sess-a')).length, 0, 'a null session must not match a real one')
  assert.equal((await store.pendingCandidates('sess-b')).length, 0)
  // Ask for nothing, get nothing: the card must fail closed instead of
  // returning the whole backlog when its session is unknown.
  assert.equal((await store.pendingCandidates('')).length, 0, 'an unknown session sees no candidates')
  assert.equal((await store.pendingCandidates(undefined)).length, 0)
  // The settings page does not use this method — it reads every pending entry
  // from publicState(), so the all-session view still works.
  const state = await store.ensure()
  assert.equal(state.candidates.filter((c) => c.status === 'pending').length, 1)
  await rm(home, { recursive: true, force: true })
})

test('pendingCandidates keeps each session to its own card', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const judged = (statement) => ({
    worthy: true, action: 'create', layer: 'memory', scope: 'user', statement, confidence: 0.9,
  })
  await store.addCandidate(makeCandidate(judged('会话一的候选'), { sessionId: 'sess-1' }))
  await store.addCandidate(makeCandidate(judged('会话二的候选'), { sessionId: 'sess-2' }))

  const one = await store.pendingCandidates('sess-1')
  const two = await store.pendingCandidates('sess-2')
  assert.deepEqual(one.map((c) => c.sessionId), ['sess-1'])
  assert.deepEqual(two.map((c) => c.sessionId), ['sess-2'])
  assert.equal(one[0].statement, '会话一的候选')
  assert.equal(two[0].statement, '会话二的候选')
  await rm(home, { recursive: true, force: true })
})

test('applyCandidate rejects an empty override instead of writing junk', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const cand = makeCandidate(
    { worthy: true, action: 'create', layer: 'memory', scope: 'user', statement: 'x', confidence: 0.9 },
    { sessionId: 's', trigger: 'correction' },
  )
  await store.addCandidate(cand)
  const res = await store.applyCandidate(cand.id, { text: '   ' })
  assert.equal(res.status, 'empty')
  assert.equal((await store.pendingCandidates('s')).length, 1, 'a rejected apply must keep the card pending')
  await rm(home, { recursive: true, force: true })
})

test('applyCandidate action=supersede marks the target superseded', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const oldMem = await store.saveMemory('旧的构建命令是 make', { scope: 'user' })
  const cand = makeCandidate(
    {
      worthy: true, action: 'supersede', layer: 'memory', scope: 'user',
      statement: '新的构建命令是 pnpm build', targetId: oldMem.entry.id, confidence: 0.9,
    },
    { sessionId: 's', trigger: 'correction' },
  )
  await store.addCandidate(cand)
  const res = await store.applyCandidate(cand.id, {})
  assert.equal(res.status, 'created')
  assert.equal(res.entry.supersedes, oldMem.entry.id)

  const state = await store.ensure()
  assert.equal(state.memories.find((m) => m.id === oldMem.entry.id).status, 'superseded')
  await rm(home, { recursive: true, force: true })
})

test('candidate backlog is capped and the oldest pending rows expire', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  for (let i = 0; i < LIMITS.candidateCount + 5; i += 1) {
    await store.addCandidate(makeCandidate(
      { worthy: true, action: 'create', layer: 'memory', scope: 'user', statement: `候选 ${i}`, confidence: 0.9 },
      { sessionId: 's', trigger: 'correction' },
    ))
  }
  const pending = await store.pendingCandidates('s')
  assert.ok(pending.length <= LIMITS.candidateCount, `pending grew to ${pending.length}`)
  await rm(home, { recursive: true, force: true })
})

test('skip diagnostics stay out of the judgement log and are de-duplicated', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  await store.ensure()

  // A real judgement and a routine skip must not share one bounded buffer:
  // ordinary turns produce a skip each, which would cycle real judgements out
  // of the 40-entry log within minutes.
  await store.logJudgement({ at: new Date().toISOString(), ok: true, worthy: true })
  const now = Date.now()
  // 30s apart: inside the quiet window, so the second one is dropped.
  await store.logTrace({ at: new Date(now - 120_000).toISOString(), reason: 'no-trigger' })
  await store.logTrace({ at: new Date(now - 90_000).toISOString(), reason: 'no-trigger' })
  await store.logTrace({ at: new Date(now).toISOString(), reason: 'trivial-turn' })

  const state = await store.ensure()
  assert.equal(state.judgeLog.length, 1, 'skips must not enter the judgement log')
  assert.equal(state.trace.length, 2, 'a repeated reason inside the quiet window is dropped')
  assert.deepEqual(state.trace.map((t) => t.reason), ['no-trigger', 'trivial-turn'])

  const view = await store.publicState()
  assert.ok(Array.isArray(view.trace), 'the bridge must expose the skip trace')
  await rm(home, { recursive: true, force: true })
})

test('concurrent writers cannot lose the state file to a shared temp name', async () => {
  const home = await mkdtemp(join(tmpdir(), 'us-race-'))
  const a = new StandardsStore(home)
  const b = new StandardsStore(home)
  await a.ensure()
  await b.ensure()
  // Two instances writing the same home concurrently is the real situation when
  // a second Harness process runs: a shared `<state>.tmp` let one writer rename
  // the file out from under the other (ENOENT on rename).
  await Promise.all([
    a.saveRule('并发写入测试 A', { scope: 'user' }),
    b.saveRule('并发写入测试 B', { scope: 'user' }),
    a.saveMemory('并发写入测试记忆 A'),
    b.saveMemory('并发写入测试记忆 B'),
  ])
  const raw = await readFile(join(home, 'user-standards.json'), 'utf8')
  const parsed = JSON.parse(raw)
  assert.ok(parsed.rules.length >= 1, 'the state file stayed parseable after concurrent writes')
  assert.ok(parsed.memories.length >= 1, 'memories survived the concurrent writes')
  await rm(home, { recursive: true, force: true })
})

test('splitting a long rule archives it and creates linked short pieces', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  await store.ensure()

  const long = await store.saveRule('第一段：部署前必须跑全量单测。\n第二段：提交前必须过 lint。', { scope: 'user' })
  assert.equal(long.status, 'created')
  const sourceId = long.entry.id

  // Too few pieces is a UI mistake, not a data change.
  assert.equal((await store.split('rule', sourceId, ['只有一段'])).status, 'too-few')
  assert.equal((await store.split('rule', 'rule-nope', ['a', 'b'])).status, 'not-found')

  const res = await store.split('rule', sourceId, ['部署前必须跑全量单测。', '提交前必须过 lint。'])
  assert.equal(res.status, 'split')
  assert.equal(res.count, 2)
  assert.equal(res.archived, sourceId)

  const state = await store.ensure()
  const source = state.rules.find((r) => r.id === sourceId)
  assert.equal(source.status, 'archived', 'the source is archived, never deleted')
  const pieces = state.rules.filter((r) => r.supersedes === sourceId)
  assert.equal(pieces.length, 2)
  assert.ok(pieces.every((p) => p.status === 'active' && p.source === 'split'))
  assert.ok(pieces.every((p) => p.text.length < source.text.length), 'pieces are shorter than the source')

  // Only active rules reach the injection block: the long blob must be gone.
  const agents = await readFile(join(home, 'AGENTS.md'), 'utf8')
  assert.ok(!agents.includes('第一段：部署前必须跑全量单测。\n第二段'), 'the long paragraph is no longer injected')
  assert.ok(agents.includes('部署前必须跑全量单测。'))
  assert.ok(agents.includes('提交前必须过 lint。'))

  // Re-splitting into the same text collapses instead of duplicating.
  assert.equal((await store.split('rule', sourceId, ['部署前必须跑全量单测。', '提交前必须过 lint。'])).status, 'duplicate')
  await rm(home, { recursive: true, force: true })
})

test('splitting a memory keeps it out of AGENTS.md and inherits the kind', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  await store.ensure()

  const mem = await store.saveMemory('视觉链路要点一：走完整权限。\n视觉链路要点二：用真实 file:// URL。', { kind: 'environment' })
  const res = await store.split('memory', mem.entry.id, ['视觉链路要点一：走完整权限。', '视觉链路要点二：用真实 file:// URL。'])
  assert.equal(res.status, 'split')

  const state = await store.ensure()
  const pieces = state.memories.filter((m) => m.supersedes === mem.entry.id)
  assert.equal(pieces.length, 2)
  assert.ok(pieces.every((p) => p.kind === 'environment'), 'the kind travels with the pieces')
  assert.ok(!existsSync(join(home, 'AGENTS.md')), 'memories are never projected into AGENTS.md')
  await rm(home, { recursive: true, force: true })
})

test('config patch clamps out-of-range values and ignores unknown keys', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)
  const res = await store.updateConfig({
    repeatThreshold: 99,
    cooldownMinutes: -5,
    memoryIndexMax: 999,
    judgeConfidenceThreshold: 7,
    rememberDefault: 'nonsense',
    judgeSensitivity: 'nonsense',
    judgeProvider: '  deepseek  ',
    bogusKey: 'ignored',
  })
  assert.equal(res.config.repeatThreshold, 10)
  assert.equal(res.config.cooldownMinutes, 0)
  assert.equal(res.config.memoryIndexMax, 200)
  assert.equal(res.config.judgeConfidenceThreshold, 1)
  assert.equal(res.config.rememberDefault, 'memory')
  assert.equal(res.config.judgeSensitivity, 'balanced')
  assert.equal(res.config.judgeProvider, 'deepseek', 'provider should be trimmed')
  assert.ok(!('bogusKey' in res.config))
  await rm(home, { recursive: true, force: true })
})

test('migration upgrades a v2 state file in place', async () => {
  const home = await tmpHome()
  const v2 = {
    version: 2,
    rules: [
      { id: 'rule-old', text: '旧规则', category: 'user', scope: 'user', createdAt: '2024-01-01T00:00:00.000Z' },
      { id: 'rule-proj', text: '旧项目规则', category: 'project', scope: 'project', projectPath: 'C:/p', createdAt: '2024-01-01T00:00:00.000Z' },
    ],
    memories: [{ id: 'mem-old', text: '旧记忆', scope: 'user', createdAt: '2024-01-01T00:00:00.000Z' }],
    config: { repeatThreshold: 3, rememberDefault: 'memory' },
    observations: [],
    nudges: {},
  }
  await writeFile(join(home, 'user-standards.json'), JSON.stringify(v2), 'utf8')

  const store = new StandardsStore(home)
  const state = await store.ensure()
  assert.equal(state.version, 3)
  assert.equal(state.rules.length, 2)
  assert.equal(state.rules[0].status, 'active', 'old rules must default to active')
  assert.equal(state.rules[0].title, deriveTitle('旧规则'), 'missing titles are backfilled')
  assert.ok(Array.isArray(state.candidates))
  assert.ok(Array.isArray(state.judgeLog))
  assert.equal(state.config.repeatThreshold, 3, 'existing config survives')
  assert.ok(state.config.judgeEnabled === true, 'new keys get their defaults')
  assert.ok(state.projectPaths.some((p) => samePath(p, 'C:/p')), 'project path backfilled from rules')
  assert.ok(!('observations' in state), 'v2 observation buckets are dropped, not carried forward')
  assert.ok(!('nudges' in state), 'v2 reminder state is dropped, not carried forward')
  assert.ok(Array.isArray(state.trace), 'skip diagnostics get their own empty bucket')

  // boot() performs the projection that v2 deferred until the next rule write.
  await store.boot()
  assert.match(await agentsText(join(home, 'AGENTS.md')), /旧规则/)
  await rm(home, { recursive: true, force: true })
})

test('migrateState tolerates garbage and drops unknown fields', () => {
  const s = migrateState({ version: 1, rules: 'nope', memories: [{ text: 'x', evil: 'drop me' }] })
  assert.deepEqual(s.rules, [])
  assert.equal(s.memories.length, 1)
  assert.ok(!('evil' in s.memories[0]))
  assert.equal(s.version, 3)

  const empty = migrateState(null)
  assert.deepEqual(empty.rules, [])
  assert.equal(empty.version, STATE_VERSION)
})

test('normalizeText enforces limits and deriveTitle stays short', () => {
  assert.equal(normalizeText('a  \nb  '), 'a\nb', 'trailing spaces per line are stripped')
  assert.equal(normalizeText('  a\n\n  b  '), 'a\n\n  b', 'leading markdown indentation is preserved')
  const long = normalizeText('字'.repeat(LIMITS.text + 500))
  assert.ok(long.length <= LIMITS.text)
  const title = deriveTitle('这是一段很长的规则文本，需要在标题处被截断，而不能把整段塞进标题里。'.repeat(3))
  assert.ok([...title].length <= LIMITS.title + 1, `title too long: ${title.length}`)
})

test('renderManagedBlock only emits active rules of the requested scope and project', () => {
  const state = {
    ...defaultState(),
    rules: [
      { id: 'a', text: '用户规则A', scope: 'user', category: 'user', status: 'active' },
      { id: 'b', text: '用户规则B(已取代)', scope: 'user', category: 'user', status: 'superseded' },
      { id: 'c', text: '项目P1规则C', scope: 'project', category: 'project', status: 'active', projectPath: 'C:/p1' },
      { id: 'd', text: '项目P2规则D', scope: 'project', category: 'project', status: 'active', projectPath: 'C:/p2' },
    ],
  }
  const global = renderManagedBlock(state, 'user')
  assert.match(global, /用户规则A/)
  assert.ok(!global.includes('已取代'))
  assert.ok(!global.includes('项目P1规则C'))
  assert.ok(!global.includes('项目P2规则D'))

  const p1 = renderManagedBlock(state, 'project', 'C:/p1')
  assert.match(p1, /项目P1规则C/)
  assert.ok(!p1.includes('项目P2规则D'), 'project blocks must not bleed across projects')
  assert.ok(!p1.includes('用户规则A'), 'user rules are injected globally, not per project')

  // A path that owns nothing still gets a valid, empty block.
  const p3 = renderManagedBlock(state, 'project', 'C:/p3')
  assert.ok(p3.startsWith(MANAGED_BEGIN))
  assert.match(p3, /暂无规则/)
})
