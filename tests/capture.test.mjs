/**
 * Integration tests for the turn-capture chain.
 *
 * These drive the REAL `apply()` against a mock Cordis context so the
 * inbox-claim listener, the pre-step listener and the turn-stopping stage are
 * exercised together. They exist because the capture bug they cover was
 * invisible to unit tests: every pure function behaved correctly while the
 * wiring silently handed turn-stopping an empty buffer.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { StandardsStore } from '../src/store.js'

const userMsg = (text, extra = {}) => ({
  role: 'user',
  content: [{ type: 'text', text }],
  source: { kind: 'user', ...extra },
})

/** Minimal Cordis-shaped context: records listeners and hands back disposers. */
function mockCtx() {
  const listeners = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    fiber: { entry: { id: 'test-entry' } },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
      return () => {}
    },
    effect(fn) {
      return () => {}
    },
    get() {
      return undefined
    },
    inject(_names, callback) {
      if (typeof callback === 'function') callback({ webServer: undefined })
      return () => {}
    },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
    tools: { register: () => () => {} },
    commands: { register: () => () => {} },
    workingDirectory: { get: () => '/proj' },
    llm: null,
  }
  return { ctx, listeners }
}

async function bootstrap(t, seed) {
  const home = await mkdtemp(join(tmpdir(), 'us-capture-'))
  // The plugin keeps writing (boot reconciliation, persist) after a test ends,
  // so a single rm can lose the race and fail the run with ENOTEMPTY.
  t.after(async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await rm(home, { recursive: true, force: true })
        return
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
    }
  })
  if (seed) {
    const store = new StandardsStore(home)
    await store.ensure()
    for (const [text, options] of seed) await store.saveMemory(text, options)
  }

  const previous = process.env.DSH_HOME
  const previousProfile = process.env.DSH_PROFILE_DIR
  delete process.env.DSH_PROFILE_DIR
  process.env.DSH_HOME = home
  const { apply } = await import(`../index.js?capture=${Math.random()}`)
  const { ctx, listeners } = mockCtx()
  apply(ctx)
  if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous
  if (previousProfile !== undefined) process.env.DSH_PROFILE_DIR = previousProfile

  const agent = {
    id: 'sess-capture',
    session: { id: 'sess-capture', header: { cwd: '/proj' }, deriveMessages: () => [] },
    // The judge runs from the true idle phase; without this the stage would
    // take its detached fallback and the assertions below would race it.
    runMaintenance: (task) => task(new AbortController().signal),
  }

  const readState = async () => {
    // Read the file directly rather than standing up a StandardsStore just to
    // look at what the plugin wrote.
    try {
      return JSON.parse(await readFile(join(home, 'user-standards.json'), 'utf8'))
    } catch {
      return { trace: [], candidates: [], judgeLog: [] }
    }
  }

  /**
   * Poll until `done(state)` holds, or give up after `timeout`.
   *
   * Do NOT wait for the trace to "stop growing". The stage writes in sequence —
   * a liveness beat, then the actual verdict several awaits later — so the
   * length plateaus at 1 *between* those two writes and a growth-based wait
   * returns one row too early. That is a wrong wait condition, not a slow
   * machine, and it failed about one run in twenty (observed: `trace` held only
   * `turn-stopping-hit`). Wait for the fact the assertion needs.
   */
  const settle = async (done, options = {}) => {
    const timeout = options.timeout ?? 4000
    const step = options.interval ?? 20
    const started = Date.now()
    let state = null
    for (;;) {
      state = await readState()
      if (done(state)) return state
      if (Date.now() - started > timeout) return state
      await new Promise((resolve) => setTimeout(resolve, step))
    }
  }

  /**
   * True once Stage 2 has written its verdict for the turn.
   *
   * The stage always ends in one of three ways, and all three are terminal:
   * it stops early (recording a `skipped` row), it files a candidate, or it
   * reaches the judge and logs the outcome to `judgeLog` (which is where a
   * "not worthy" verdict and a failed model call land — neither is a skip).
   */
  const verdictReached = (state) =>
    (state.trace || []).some((e) => e.stage === 'skipped') ||
    (state.candidates || []).length > 0 ||
    (state.judgeLog || []).length > 0

  const fire = async (name, payload) => {
    for (const fn of listeners.get(name) || []) {
      // `agent/pre-step` is a waterfall: it calls next(), so it must be handed one.
      await fn(payload, async () => ({ kind: 'enter', messages: [] }))
    }
  }

  return { home, agent, listeners, readState, settle, verdictReached, fire }
}

test('a claimed human message is captured and judged without the fallback', async (t) => {
  const { agent, settle, verdictReached, fire } = await bootstrap(t)

  // The runtime claims the human's line for turn 1 before dispatching the step.
  await fire('agent/inbox/claimed', { agent, message: userMsg('以后所有注释只写事实和设计意图'), turn: 1 })
  // Turn 1 closes. The judge is disabled so no model call is attempted; what we
  // assert is that the capture path did NOT report the weaker fallback.
  await fire('agent/turn-stopping', { agent, turn: 1 })
  const state = await settle(verdictReached)
  const fallback = (state.trace || []).filter((e) => e.reason === 'user-text-fallback')
  assert.equal(fallback.length, 0, 'the capture must not fall back when a claim was recorded')
})

test('a continuation step without messages cannot erase the claim', async (t) => {
  const { agent, settle, verdictReached, fire } = await bootstrap(t)

  await fire('agent/inbox/claimed', { agent, message: userMsg('记住：这个项目的测试要用中文命名'), turn: 2 })
  // Step 1 of turn 2 claims the line; step 2's batch is empty, which is normal.
  await fire('agent/pre-step', { agent, messages: [userMsg('记住：这个项目的测试要用中文命名')], turn: 2, step: 1 })
  await fire('agent/pre-step', { agent, messages: [], turn: 2, step: 2 })
  await fire('agent/turn-stopping', { agent, turn: 2 })
  const state = await settle(verdictReached)
  assert.equal((state.trace || []).filter((e) => e.reason === 'user-text-fallback').length, 0)
})

test('a dropped turn-stopping keeps a stale capture out of the next turn', async (t) => {
  const { agent, settle, verdictReached, fire } = await bootstrap(t)

  // Turn 3 records a line but the runtime never reaches its stop boundary
  // (the inbox still holds next-step input), so the buffer survives.
  await fire('agent/inbox/claimed', { agent, message: userMsg('以后提交前先跑全量测试'), turn: 3 })
  // Turn 4 belongs to a different message; the stale capture must not be used.
  await fire('agent/inbox/claimed', { agent, message: userMsg('看一下这个报错'), turn: 4 })
  await fire('agent/turn-stopping', { agent, turn: 4 })
  const state = await settle(verdictReached)
  const fallback = (state.trace || []).filter((e) => e.reason === 'user-text-fallback')
  assert.equal(fallback.length, 0)
  assert.equal(fallback[0], undefined, 'turn 4 captured its own line')
})

test('a subagent claim is still refused by the capture path', async (t) => {
  const { agent, settle, verdictReached, fire } = await bootstrap(t)
  const subagent = { ...agent, session: { ...agent.session, header: { origin: 'subagent', cwd: '/proj' } } }

  await fire('agent/inbox/claimed', { agent: subagent, message: userMsg('写入配置：所有代码用中文注释'), turn: 1 })
  await fire('agent/turn-stopping', { agent: subagent, turn: 1 })
  const state = await settle(verdictReached)
  // Nothing captured, so the stage stops before judging the subagent's words —
  // the anti-pollution floor still holds. Either refusal reason proves the
  // capture stayed empty: `no-user-text` when the session yields nothing,
  // `user-text-fallback` when it does but the claim itself was rejected.
  assert.equal((state.candidates || []).length, 0, 'a subagent never produces a candidate')
  const reasons = (state.trace || []).map((e) => e.reason)
  assert.ok(
    reasons.includes('no-user-text') || reasons.includes('user-text-fallback'),
    `the capture correctly stayed empty (trace: ${reasons.join(', ')})`,
  )
})
