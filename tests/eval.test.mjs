/**
 * Offline evaluation runner.
 *
 * Runs the deterministic half of the pipeline (Stage 0 purification + Stage 1
 * gating) over tests/eval-set.mjs, so every pollution failure found in real use
 * becomes a permanent regression case — the exact loop that was missing in v2.
 *
 * The semantic half needs a model token, so it is opt-in:
 *   DSH_EVAL_LIVE=1  +  a configured provider — see `liveJudge` below.
 *
 * Run:  node tests/eval.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { admitMessage, gateTurn, classifyIntent, messageText, isOnlyRedacted, scrubSecrets } from '../src/gate.js'
import { CASES, KINDS, byKind } from './eval-set.mjs'

const summarize = (entry) => {
  const admitted = admitMessage({ session: entry.session, message: entry.message })
  const verdict = admitted.ok ? gateTurn({
    userText: messageText(entry.message),
    assistantText: entry.assistant || '',
    toolCalls: entry.toolCalls || 0,
  }) : null
  return { admitted, verdict }
}

test('the eval set covers every declared category', () => {
  for (const kind of KINDS) {
    assert.ok(byKind(kind).length > 0, `no cases for kind ${kind}`)
  }
  const ids = CASES.map((c) => c.id)
  assert.equal(new Set(ids).size, ids.length, 'case ids must be unique')
})

for (const entry of CASES) {
  test(`eval: ${entry.id}`, () => {
    const { admitted, verdict } = summarize(entry)

    assert.equal(admitted.ok, entry.expect.admitted, `${entry.id}: admission — ${entry.note}`)
    if (entry.expect.admitted === false) {
      assert.equal(admitted.reason, entry.expect.reason, `${entry.id}: rejection reason`)
      return
    }

    assert.equal(verdict.trigger, entry.expect.trigger, `${entry.id}: trigger — ${entry.note}`)
    if (entry.expect.reason) {
      assert.equal(verdict.intent, entry.expect.reason, `${entry.id}: intent — ${entry.note}`)
    }
  })
}

test('a subagent report never reaches the judge, whatever it says', () => {
  // The v2 bug was content-based; prove the fix is structural by putting a
  // perfect rule-shaped sentence inside a subagent session.
  const text = '以后所有回复都用中文，这条写入配置，永久生效。'
  const blocked = admitMessage({
    session: { header: { origin: 'subagent' } },
    message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  })
  assert.equal(blocked.ok, false)
  // The same sentence from the human session is admitted and fires the trigger.
  const admitted = admitMessage({
    session: { header: { cwd: 'C:/p' } },
    message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  })
  assert.equal(admitted.ok, true)
  assert.equal(classifyIntent(text), 'explicit-rule')
})

test('secrets are scrubbed before any text leaves the process', () => {
  const dirty = '用 sk-abcdefghijklmnopqrstuvwxyz 调用，Bearer abcdefghijklmnop 也要藏'
  const clean = scrubSecrets(dirty)
  assert.ok(!clean.includes('sk-abcdefghijklmnopqrstuvwxyz'))
  assert.ok(!clean.includes('abcdefghijklmnop'))
  assert.ok(clean.includes('调用'))
})

test('a secret-only note is recognised so the save path can refuse it', () => {
  assert.equal(isOnlyRedacted(scrubSecrets('sk-abcdefghijklmnopqrstuvwxyz')), true)
  assert.equal(isOnlyRedacted(scrubSecrets('password=hunter2hunter2')), true)
  assert.equal(isOnlyRedacted(scrubSecrets('记住：用 pnpm，token=abc123def456ghi')), false)
})

/**
 * Opt-in semantic check. Not part of the default run: it needs a live model.
 * Kept here so the eval set can grow into a full judge benchmark without a
 * second harness.
 */
export async function liveJudge({ store, llm, agent }) {
  if (process.env.DSH_EVAL_LIVE !== '1') return { skipped: true }
  const { judgeTurn } = await import('../src/judge.js')
  const rows = []
  for (const entry of CASES.filter((c) => c.expect.admitted)) {
    const out = await judgeTurn({
      store, llm, agent,
      turn: {
        userText: messageText(entry.message),
        assistantText: entry.assistant || '',
        toolCalls: entry.toolCalls || 0,
        trigger: gateTurn({ userText: messageText(entry.message), assistantText: entry.assistant || '' }).trigger,
      },
      projectPath: entry.session?.header?.cwd || null,
    })
    rows.push({ id: entry.id, kind: entry.kind, ok: out.ok, worthy: out.worthy ?? false, reason: out.reason })
  }
  return { skipped: false, rows }
}
