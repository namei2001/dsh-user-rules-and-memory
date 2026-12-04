/**
 * Cross-session isolation of the in-chat review card.
 *
 * A card filed while working on one project showed up inside another project's
 * conversation. The store and the Host projection both matched "the same
 * session" loosely (a candidate with no session id matched every session, and a
 * query with no session id returned the whole backlog), and the Client never
 * named its session at all, so the Host fell back to a single global "last
 * session that ran a step". These tests drive the real `apply()` and call the
 * HTTP bridge the way the card does, so a regression in any of those three
 * layers fails here instead of in the user's chat window.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { StandardsStore, samePath } from '../src/store.js'
import { makeCandidate } from '../src/schema.js'

/** Cordis-shaped context that also records the registered HTTP routes. */
function mockCtx() {
  const listeners = new Map()
  const routes = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    fiber: { entry: { id: 'test-entry' } },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
      return () => {}
    },
    effect() { return () => {} },
    get() { return undefined },
    inject(_names, callback) {
      if (typeof callback === 'function') {
        callback({
          webServer: {
            register(config) {
              routes.set(config.path, config)
              return () => routes.delete(config.path)
            },
          },
        })
      }
      return () => {}
    },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
    tools: { register: () => () => {} },
    commands: { register: () => () => {} },
    workingDirectory: { get: () => '/proj' },
    llm: null,
  }
  return { ctx, listeners, routes }
}

/** Read a registered `resource` route as the Client would. */
async function getState(routes, query) {
  const route = routes.get('/dsh-user-standards/state')
  assert.ok(route, 'the state route must be registered')
  const res = await route.resource({ url: `/dsh-user-standards/state${query}` })
  return res.json()
}

async function bootstrap(t, extra) {
  const home = await mkdtemp(join(tmpdir(), 'us-iso-'))
  // `apply()` keeps a background boot()/persist() chain alive past the test's
  // last assertion, so a single rm() races that write and reports ENOTEMPTY.
  t.after(async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try { await rm(home, { recursive: true, force: true }); return } catch {
        await new Promise((r) => setTimeout(r, 60))
      }
    }
  })

  const seed = new StandardsStore(home)
  await seed.ensure()
  const judged = (statement, title) => ({
    worthy: true, action: 'create', layer: 'memory', scope: 'user',
    title, statement, confidence: 0.9, rationale: 'test',
  })
  const mine = makeCandidate(judged('契约优先小步闭环', '契约优先小步闭环'), { sessionId: 'sess-i2v' })
  const theirs = makeCandidate(judged('另一个项目的约定', '另一个项目'), { sessionId: 'sess-other' })
  const orphan = makeCandidate(judged('没有会话的候选', '孤儿'), { sessionId: null })
  for (const c of [mine, theirs, orphan]) await seed.addCandidate(c)
  // Fixtures a test wants persisted through the same store before apply() boots.
  if (typeof extra === 'function') await extra((candidate) => seed.addCandidate(candidate))

  const previous = process.env.DSH_HOME
  const previousProfile = process.env.DSH_PROFILE_DIR
  delete process.env.DSH_PROFILE_DIR
  process.env.DSH_HOME = home
  const { apply } = await import(`../index.js?iso=${Math.random()}`)
  const { ctx, listeners, routes } = mockCtx()
  apply(ctx)
  if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous
  if (previousProfile !== undefined) process.env.DSH_PROFILE_DIR = previousProfile

  return { home, routes, listeners, ids: { mine: mine.id, theirs: theirs.id, orphan: orphan.id } }
}

test('the card asks for its own session and gets only that session\'s pending candidate', async (t) => {
  const { routes, ids } = await bootstrap(t)

  const mine = await getState(routes, '?sessionId=sess-i2v')
  assert.deepEqual(mine.pendingCandidates.map((c) => c.id), [ids.mine])
  assert.equal(mine.pendingCandidates[0].title, '契约优先小步闭环')

  const other = await getState(routes, '?sessionId=sess-other')
  assert.deepEqual(other.pendingCandidates.map((c) => c.id), [ids.theirs])
  // The i2v card must NOT appear in the other project's conversation.
  assert.ok(!other.pendingCandidates.some((c) => c.id === ids.mine))
})

test('a candidate with no session id never reaches a conversation card', async (t) => {
  const { routes, ids } = await bootstrap(t)
  for (const sid of ['sess-i2v', 'sess-other', 'sess-third']) {
    const state = await getState(routes, `?sessionId=${sid}`)
    assert.ok(!state.pendingCandidates.some((c) => c.id === ids.orphan), `orphan leaked into ${sid}`)
  }
})

test('the settings page still sees every pending candidate through ?all=1', async (t) => {
  const { routes, ids } = await bootstrap(t)
  const all = await getState(routes, '?all=1')
  assert.equal(all.pendingCandidates.length, 0, 'the per-session list stays empty for the all-sessions view')
  const seen = all.pendingAll.map((c) => c.id).sort()
  assert.deepEqual(seen, [ids.mine, ids.orphan, ids.theirs].sort())
})

test('an unknown session sees nothing instead of the whole backlog', async (t) => {
  const { routes } = await bootstrap(t)
  const bare = await getState(routes, '')
  assert.deepEqual(bare.pendingCandidates, [], 'a card with no resolvable session must fail closed')
})

test('switching the requested session switches the card without ordering games', async (t) => {
  const { routes, ids } = await bootstrap(t)
  // Ask in the order a user switching tabs produces; each answer is independent.
  const first = await getState(routes, '?sessionId=sess-other')
  const second = await getState(routes, '?sessionId=sess-i2v')
  const third = await getState(routes, '?sessionId=sess-other')
  assert.deepEqual(first.pendingCandidates.map((c) => c.id), [ids.theirs])
  assert.deepEqual(second.pendingCandidates.map((c) => c.id), [ids.mine])
  assert.deepEqual(third.pendingCandidates.map((c) => c.id), [ids.theirs])
})

test('the projection hands the card a title and a resolved project root', async (t) => {
  // The fixture write must settle BEFORE apply() boots its own store, so the
  // nested project is created up front and the extra() callback is awaited.
  const project = await mkdtemp(join(tmpdir(), 'us-iso-proj-'))
  await mkdir(join(project, '.git'), { recursive: true })
  const nested = join(project, 'src', 'client')
  await mkdir(nested, { recursive: true })
  t.after(async () => { await rm(project, { recursive: true, force: true }) })

  const { routes } = await bootstrap(t, async (add) => {
    // A legacy-shaped candidate: it has a raw `cwd` and no `projectPath`,
    // exactly the records persisted before 3.0.5.
    await add(makeCandidate(
      {
        worthy: true, action: 'create', layer: 'rule', scope: 'project',
        title: '契约优先', statement: '契约优先小步闭环。',
        confidence: 0.9, rationale: 'r',
      },
      { sessionId: 'sess-titled', sessionTitle: 'i2v 编排器分阶段落地计划', cwd: nested },
    ))
    // A candidate with no title at all: the Client must fall back to a short id.
    await add(makeCandidate(
      { worthy: true, action: 'create', layer: 'memory', scope: 'user', title: '无标题', statement: '无标题候选', confidence: 0.9, rationale: 'r' },
      { sessionId: 'sess-untitled' },
    ))
  })

  const titled = await getState(routes, '?sessionId=sess-titled')
  assert.equal(titled.pendingCandidates.length, 1)
  assert.equal(titled.pendingCandidates[0].sessionTitle, 'i2v 编排器分阶段落地计划')
  // The resolved root is what the card defaults its project binding to, even
  // though the stored record only knew the nested working directory.
  assert.equal(titled.pendingCandidates[0].projectPath, null)
  assert.equal(titled.pendingCandidates[0].cwd, nested)
  assert.equal(samePath(titled.pendingCandidates[0].resolvedProjectPath, project), true)
  assert.equal(samePath(titled.pendingCandidates[0].resolvedProjectPath, nested), false)

  const untitled = await getState(routes, '?sessionId=sess-untitled')
  assert.equal(untitled.pendingCandidates[0].sessionTitle, null, 'no title is invented')
})
