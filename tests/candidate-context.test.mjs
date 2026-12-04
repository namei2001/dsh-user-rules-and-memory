/**
 * Candidate provenance tests: the source-session title snapshot and project-root
 * resolution that the review card renders and that scope binding depends on.
 *
 * Two defects motivated this file:
 *  1. The card labelled `candidate.cwd` as "来源会话" (source session), so a
 *     workspace path masqueraded as a conversation. Candidates also never stored
 *     a title, so no correct value existed to render.
 *  2. A project-scoped save defaulted to the raw `cwd`, which is frequently a
 *     subdirectory of the project. `renderManagedBlock`/`visibleTo` match with
 *     `samePath`, so such an entry silently never projected anywhere.
 *
 * Run: node --test tests/candidate-context.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  StandardsStore,
  resolveProjectPath,
  findProjectRoot,
  samePath,
} from '../src/store.js'
import { makeCandidate, migrateCandidate, LIMITS } from '../src/schema.js'

const tmpHome = () => mkdtemp(join(tmpdir(), 'dsus-cand-'))

/** A project root with a `.git` marker plus a nested working directory inside it. */
async function makeNestedProject() {
  const root = await mkdtemp(join(tmpdir(), 'dsus-root-'))
  await mkdir(join(root, '.git'), { recursive: true })
  const nested = join(root, 'packages', 'app')
  await mkdir(nested, { recursive: true })
  return { root, nested }
}

const JUDGED = {
  action: 'create',
  layer: 'rule',
  scope: 'project',
  category: 'project',
  title: '提交信息使用英文',
  statement: '本仓库的提交信息统一使用英文。',
  confidence: 0.9,
  rationale: '用户在回合中明确了项目约定。',
}

// ---- session title snapshot -------------------------------------------------

test('makeCandidate snapshots the source session title', () => {
  const candidate = makeCandidate(JUDGED, {
    sessionId: 'session-abc123',
    sessionTitle: 'i2v 编排器分阶段落地计划',
    cwd: 'C:\\work\\repo\\packages\\app',
    projectPath: 'C:\\work\\repo',
    trigger: 'explicit',
  })

  assert.equal(candidate.sessionTitle, 'i2v 编排器分阶段落地计划')
  assert.equal(candidate.sessionId, 'session-abc123')
  // The raw working directory is preserved for "where did this happen" context,
  // while the resolved root is what scope binding uses.
  assert.equal(candidate.cwd, 'C:\\work\\repo\\packages\\app')
  assert.equal(candidate.projectPath, 'C:\\work\\repo')
})

test('makeCandidate tolerates a missing title without inventing one', () => {
  const candidate = makeCandidate(JUDGED, { sessionId: 's1', cwd: '/tmp/x' })
  assert.equal(candidate.sessionTitle, null)
  assert.equal(candidate.projectPath, null)
})

test('a title is clamped so a runaway first message cannot bloat the store', () => {
  const long = '长'.repeat(LIMITS.sessionTitle + 80)
  const candidate = makeCandidate(JUDGED, { sessionTitle: long })
  assert.ok(candidate.sessionTitle.length <= LIMITS.sessionTitle)
})

test('migrating a pre-3.0.5 candidate yields null provenance instead of guessing', () => {
  // Legacy candidates stored a cwd but no project root and no title. Promoting
  // the cwd to a project root here would silently mis-bind the entry later.
  const legacy = migrateCandidate({
    id: 'cand-old',
    sessionId: 'session-old',
    cwd: 'C:\\work\\repo\\packages\\app',
    layer: 'rule',
    scope: 'project',
    statement: '旧候选',
    confidence: 0.8,
  })

  assert.equal(legacy.sessionTitle, null)
  assert.equal(legacy.projectPath, null)
  assert.equal(legacy.cwd, 'C:\\work\\repo\\packages\\app')
})

test('migrating a 3.0.5 candidate preserves title and resolved project path', () => {
  const migrated = migrateCandidate({
    id: 'cand-new',
    sessionId: 'session-new',
    sessionTitle: '  i2v 编排器  ',
    cwd: 'C:\\work\\repo\\packages\\app',
    projectPath: 'C:\\work\\repo',
    scope: 'project',
    statement: '新候选',
  })

  assert.equal(migrated.sessionTitle, 'i2v 编排器')
  assert.equal(migrated.projectPath, 'C:\\work\\repo')
})

// ---- project root resolution ------------------------------------------------

test('resolveProjectPath walks up from a nested working directory to the root', async () => {
  const { root, nested } = await makeNestedProject()
  assert.equal(await findProjectRoot(nested), root)
  assert.ok(samePath(await resolveProjectPath(nested), root))
  await rm(root, { recursive: true, force: true })
})

test('resolveProjectPath rejects an empty request instead of meaning process.cwd', async () => {
  // `path.resolve('')` is the process cwd, which is exactly the silent default
  // that filed entries under directories no project file would ever match.
  assert.equal(await resolveProjectPath(''), null)
  assert.equal(await resolveProjectPath('   '), null)
  assert.equal(await resolveProjectPath(null), null)
  assert.equal(await resolveProjectPath(undefined), null)
})

test('a project rule saved from a nested cwd lands in the project root file', async () => {
  const home = await tmpHome()
  const { root, nested } = await makeNestedProject()
  const store = new StandardsStore(home)

  const saved = await store.saveRule('本仓库提交信息使用英文', {
    scope: 'project',
    projectPath: nested,
  })
  assert.equal(saved.status, 'created')
  assert.ok(samePath(saved.entry.projectPath, root), 'entry is bound to the resolved root')

  const projectFile = await store.agentsPathFor('project', root)
  const text = await (await import('node:fs/promises')).readFile(projectFile, 'utf8')
  assert.match(text, /本仓库提交信息使用英文/)

  await rm(home, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
})

test('approving a project candidate stores the resolved root, not candidate.cwd', async () => {
  const home = await tmpHome()
  const { root, nested } = await makeNestedProject()
  const store = new StandardsStore(home)

  const candidate = makeCandidate(JUDGED, {
    sessionId: 'session-1',
    sessionTitle: '项目约定',
    cwd: nested,
    projectPath: root,
  })
  await store.addCandidate(candidate)

  const result = await store.applyCandidate(candidate.id, {})
  assert.equal(result.status, 'created')
  assert.ok(samePath(result.entry.projectPath, root))
  assert.ok(!samePath(result.entry.projectPath, nested), 'must not bind the nested dir')

  await rm(home, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
})

test('a legacy candidate without projectPath still resolves to a root on approval', async () => {
  const home = await tmpHome()
  const { root, nested } = await makeNestedProject()
  const store = new StandardsStore(home)

  // Simulates a candidate persisted before projectPath existed: only cwd.
  const legacy = migrateCandidate({
    id: 'cand-legacy',
    sessionId: 'session-legacy',
    cwd: nested,
    layer: 'rule',
    scope: 'project',
    statement: '旧候选也要落到项目根。',
  })
  assert.equal(legacy.projectPath, null)
  await store.addCandidate(legacy)

  const result = await store.applyCandidate(legacy.id, {})
  assert.equal(result.status, 'created')
  assert.ok(samePath(result.entry.projectPath, root), 'cwd is resolved at approval time')

  await rm(home, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
})

test('the project picker only offers resolved roots, never a bare cwd', async () => {
  const home = await tmpHome()
  const { root, nested } = await makeNestedProject()
  const store = new StandardsStore(home)

  await store.addCandidate(makeCandidate(JUDGED, {
    sessionId: 's1',
    cwd: nested,
    projectPath: root,
  }))

  const state = await store.publicState()
  assert.ok(state.projects.some((p) => samePath(p, root)), 'resolved root is offered')
  assert.ok(!state.projects.some((p) => samePath(p, nested)), 'nested cwd is not offered')

  await rm(home, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
})

test('anonymous project scope is refused rather than defaulting to process.cwd', async () => {
  const home = await tmpHome()
  const store = new StandardsStore(home)

  // No path supplied at all: the old code did path.resolve('') === process.cwd,
  // which both wrote to the wrong file and defeated this guard.
  const result = await store.saveRule('匿名项目规则', { scope: 'project' })
  assert.equal(result.status, 'no-project')

  await rm(home, { recursive: true, force: true })
})
