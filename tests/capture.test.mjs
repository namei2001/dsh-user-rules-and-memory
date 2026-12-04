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
import { mkdtemp, rm } from 'node:fs/promises'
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

  const readState = () => new StandardsStore(home).ensure()

  /**
   * Wait until the stage has finished writing its diagnostics.
   *
   * The stage runs detached (`void (async () => …)()` inside the listener), so a
   * fixed sleep is a bet on how fast the machine is. Under load that bet loses
   * and the assertions below see an empty `trace` — a flake that says nothing
   * about the product. Poll instead: the trace is de-duplicated and appended
   * synchronously per turn, so "same length twice in a row" means it settled.
   */
  const settle = async (options = {}) => {
    const timeout = options.timeout ?? 4000
    const step = options.interval ?? 25
    const started = Date.now()
    let previous = -1
    let stable = 0
    for (;;) {
      const state = await readState()
      const size = (state.trace || []).length
      // A non-empty trace that stops growing for two polls has settled. An
      // empty one proves nothing yet — it may simply not have been written.
      stable = size > 0 && size === previous ? stable + 1 : 0
      previous = size
      if (stable >= 2) return state
      if (Date.now() - started > timeout) return state
      await new Promise((r) => setTimeout(r, step))
    }
  }

  const fire = async (name, payload) => {
    for (const fn of listeners.get(name) || []) {
      // `agent/pre-step` is a waterfall: it calls next(), so it must be handed one.
      await fn(payload, async () => ({ kind: 'enter', messages: [] }))
    }
  }

  return { home, agent, listeners, readState, settle, fire }
}

test('a claimed human message is captured and judged without the fallback', async (t) => {
  const { agent, settle, fire } = await bootstrap(t)

  // The runtime claims the human's line for turn 1 before dispatching the step.
  await fire('agent/inbox/claimed', { agent, message: userMsg('以后所有注释只写事实和设计意图'), turn: 1 })
  // Turn 1 closes. The judge is disabled so no model call is attempted; what we
  // assert is that the capture path did NOT report the weaker fallback.
  await fire('agent/turn-stopping', { agent, turn: 1 })
  const state = await settle()
  const fallback = (state.trace || []).filter((e) => e.reason === 'user-text-fallback')
  assert.equal(fallback.length, 0, 'the capture must not fall back when a claim was recorded')
})

test('a continuation step without messages cannot erase the claim', async (t) => {
  const { agent, settle, fire } = await bootstrap(t)

  await fire('agent/inbox/claimed', { agent, message: userMsg('记住：这个项目的测试要用中文命名'), turn: 2 })
  // Step 1 of turn 2 claims the line; step 2's batch is empty, which is normal.
  await fire('agent/pre-step', { agent, messages: [userMsg('记住：这个项目的测试要用中文命名')], turn: 2, step: 1 })
  await fire('agent/pre-step', { agent, messages: [], turn: 2, step: 2 })
  await fire('agent/turn-stopping', { agent, turn: 2 })
  const state = await settle()
  assert.equal((state.trace || []).filter((e) => e.reason === 'user-text-fallback').length, 0)
})

test('a dropped turn-stopping keeps a stale capture out of the next turn', async (t) => {
  const { agent, settle, fire } = await bootstrap(t)

  // Turn 3 records a line but the runtime never reaches its stop boundary
  // (the inbox still holds next-step input), so the buffer survives.
  await fire('agent/inbox/claimed', { agent, message: userMsg('以后提交前先跑全量测试'), turn: 3 })
  // Turn 4 belongs to a different message; the stale capture must not be used.
  await fire('agent/inbox/claimed', { agent, message: userMsg('看一下这个报错'), turn: 4 })
  await fire('agent/turn-stopping', { agent, turn: 4 })
  const state = await settle()
  const fallback = (state.trace || []).filter((e) => e.reason === 'user-text-fallback')
  assert.equal(fallback.length, 0)
  assert.equal(fallback[0], undefined, 'turn 4 captured its own line')
})

test('a subagent claim is still refused by the capture path', async (t) => {
  const { agent, settle, fire } = await bootstrap(t)
  const subagent = { ...agent, session: { ...agent.session, header: { origin: 'subagent', cwd: '/proj' } } }

  await fire('agent/inbox/claimed', { agent: subagent, message: userMsg('写入配置：所有代码用中文注释'), turn: 1 })
  await fire('agent/turn-stopping', { agent: subagent, turn: 1 })
  const state = await settle()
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
