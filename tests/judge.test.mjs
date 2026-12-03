/**
 * Judge unit tests. Everything here runs against a fake LLM service, so the
 * suite proves the degradation ladder without spending a token.
 *
 * The properties under test are the ones the user demanded:
 * - never throw, never block, always degrade to "no candidate";
 * - scheme B (explicit judge model) wins, scheme A (session model) is the
 *   default, and an empty B must NOT stall the pipeline;
 * - a model reply that is noise, truncated, or off-schema still yields a sane
 *   judgement or a clean failure.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveJudgeTarget,
  confidenceFloor,
  buildJudgePrompt,
  extractJsonObject,
  normalizeJudgement,
  summarizeTurn,
  judgeTurn,
  scheduleJudge,
} from '../src/judge.js'
import { defaultConfig, makeRule, makeMemory } from '../src/schema.js'

const config = (patch = {}) => ({ ...defaultConfig(), ...patch })

/** Minimal store double: only what judgeTurn touches. */
function fakeStore({ rules = [], memories = [], config: cfg = config(), log = [] } = {}) {
  const state = { config: cfg, rules, memories }
  return {
    state,
    log,
    async snapshot() { return state },
    visibleTo(_state, layer) { return layer === 'rule' ? rules : memories },
    async logJudgement(entry) { log.push(entry) },
  }
}

/** Fake ctx.llm: `reply` may be text or a thrown error. */
function fakeLlm({ reply = '{}', throws = null, chunks = null } = {}) {
  const calls = []
  return {
    calls,
    stream(options) {
      calls.push(options)
      return (async function* gen() {
        if (throws) throw throws
        if (chunks) { for (const c of chunks) yield c; return }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: reply }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
        yield { type: 'finish', reason: 'stop' }
      })()
    },
  }
}

const agentWith = (provider, model) => ({ model: { current: () => ({ provider, model }) } })
const turn = (patch = {}) => ({
  userText: '以后提交信息都用中文写',
  assistantText: '明白，我已记下这条要求，之后所有提交信息都会用中文。',
  toolCalls: 0,
  trigger: 'explicit',
  ...patch,
})

const goodReply = (patch = {}) => JSON.stringify({
  worthy: true,
  action: 'create',
  layer: 'rule',
  scope: 'user',
  category: 'user',
  title: '提交信息用中文',
  statement: '所有提交信息使用中文书写。',
  tags: ['git', '语言'],
  confidence: 0.9,
  rationale: '用户明确要求长期遵守',
  ...patch,
})

test('scheme B wins when both provider and model are configured', () => {
  const target = resolveJudgeTarget(config({ judgeProvider: 'openai', judgeModel: 'cheap' }), agentWith('x', 'y'))
  assert.deepEqual(target, { provider: 'openai', model: 'cheap', source: 'configured' })
})

test('an empty scheme B falls back to the session model, not to nothing', () => {
  // This is the exact regression the brief calls out: "B 未配置回落 A".
  for (const patch of [{ judgeProvider: '', judgeModel: '' },
    { judgeProvider: 'openai', judgeModel: '' },
    { judgeProvider: '  ', judgeModel: '  ' }]) {
    const target = resolveJudgeTarget(config(patch), agentWith('deepseek-official', 'deepseek-v4-flash'))
    assert.deepEqual(target, { provider: 'deepseek-official', model: 'deepseek-v4-flash', source: 'session' })
  }
})

test('a throwing model accessor still resolves through agent.options', () => {
  const agent = {
    model: { current() { throw new Error('not ready') } },
    options: { provider: 'p', model: 'm' },
  }
  assert.equal(resolveJudgeTarget(config(), agent)?.source, 'session')
})

test('no model at all resolves to null instead of throwing', () => {
  assert.equal(resolveJudgeTarget(config(), {}), null)
  assert.equal(resolveJudgeTarget(config(), null), null)
})

test('sensitivity moves the confidence floor in the documented direction', () => {
  const base = config({ judgeConfidenceThreshold: 0.6 })
  assert.equal(confidenceFloor(base), 0.6)
  assert.ok(confidenceFloor({ ...base, judgeSensitivity: 'conservative' }) > 0.6)
  assert.ok(confidenceFloor({ ...base, judgeSensitivity: 'aggressive' }) < 0.6)
  assert.equal(confidenceFloor({ ...base, judgeSensitivity: 'conservative' }), 0.75)
  assert.equal(confidenceFloor({ ...base, judgeSensitivity: 'aggressive' }), 0.4)
})

test('the confidence floor is always inside [0.2, 0.95]', () => {
  assert.equal(confidenceFloor(config({ judgeConfidenceThreshold: 1, judgeSensitivity: 'conservative' })), 0.95)
  assert.equal(confidenceFloor(config({ judgeConfidenceThreshold: 0, judgeSensitivity: 'aggressive' })), 0.2)
})

test('extractJsonObject survives prose, code fences, and nested braces', () => {
  assert.deepEqual(extractJsonObject('前言 {"a":1} 后记'), { a: 1 })
  assert.deepEqual(extractJsonObject('```json\n{"a":{"b":2}}\n```'), { a: { b: 2 } })
  assert.deepEqual(extractJsonObject('{"s":"带 } 的字符串"}'), { s: '带 } 的字符串' })
  assert.equal(extractJsonObject('没有 JSON'), null)
  assert.equal(extractJsonObject('{"a":1'), null, 'truncated output must not parse')
})

test('extractJsonObject handles an escaped quote before a closing brace', () => {
  assert.deepEqual(extractJsonObject('{"s":"他说\\"好\\""}'), { s: '他说"好"' })
})

test('normalizeJudgement defaults every unknown field safely', () => {
  const j = normalizeJudgement({})
  assert.equal(j.worthy, false, 'absent worthy is not worthy')
  assert.equal(j.action, 'create')
  assert.equal(j.layer, 'memory')
  assert.equal(j.scope, 'user')
  assert.equal(j.statement, '')
})

test('normalizeJudgement accepts string worthy and clamps text', () => {
  // Note: a 9000-char run of "x" is itself a base64 blob, so scrubSecrets
  // collapses it to [redacted-blob] before the clamp — hence real words here.
  const long = '提交信息一律使用中文。'.repeat(400)
  const j = normalizeJudgement({ worthy: 'true', statement: long, title: 'y'.repeat(200) })
  assert.equal(j.worthy, true)
  assert.equal(j.statement.length, 2000)
  assert.ok(j.title.length <= 60)
})

test('normalizeJudgement scrubs a secret that leaked into the statement', () => {
  const j = normalizeJudgement({ worthy: true, statement: '用 sk-abcdefghijklmnopqrstuvwxyz 调接口' })
  assert.ok(!j.statement.includes('sk-abcdefghijklmnopqrstuvwxyz'))
})

test('normalizeJudgement rejects an unknown layer/scope/action', () => {
  const j = normalizeJudgement({ layer: 'workflow', scope: 'global', action: 'merge' })
  assert.equal(j.layer, 'memory')
  assert.equal(j.scope, 'user')
  assert.equal(j.action, 'create')
})

test('summarizeTurn keeps the latest user and model text and counts tools', () => {
  const messages = [
    { source: { kind: 'user' }, content: [{ type: 'text', text: '第一句' }] },
    { source: { kind: 'model' }, content: [{ type: 'tool-call', name: 'read' }] },
    { source: { kind: 'tool' }, content: [{ type: 'text', text: '结果' }] },
    { source: { kind: 'user' }, content: [{ type: 'text', text: '最后一句' }] },
    { source: { kind: 'model' }, content: [{ type: 'text', text: '收尾' }, { type: 'tool-call', name: 'glob' }] },
  ]
  const out = summarizeTurn(messages)
  assert.equal(out.userText, '最后一句')
  assert.equal(out.assistantText, '收尾')
  assert.equal(out.toolCalls, 3)
})

test('summarizeTurn tolerates junk input', () => {
  assert.deepEqual(summarizeTurn(null), { userText: '', assistantText: '', toolCalls: 0 })
  assert.deepEqual(summarizeTurn([null, {}, { content: 'x' }]), { userText: '', assistantText: '', toolCalls: 0 })
})

test('the prompt carries the existing entries and the turn', () => {
  const prompt = buildJudgePrompt({
    turnContext: '<turn>用户说要中文</turn>',
    related: [{ ...makeRule('回复用中文。', { title: '语言' }) }],
    memoryRelated: [makeMemory('部署用 pnpm。', { title: '包管理器' })],
    projectPath: 'C:/proj',
  })
  assert.match(prompt, /语言/)
  assert.match(prompt, /包管理器/)
  assert.match(prompt, /用户说要中文/)
  assert.match(prompt, /C:\/proj/)
  assert.match(prompt, /"worthy"/)
})

test('existing entries are labelled with their real layer', () => {
  // Stored entries carry no layer field (rules and memories live in separate
  // collections), so the prompt must not guess: guessing labelled every rule
  // as a memory and misled the judge about which layer to target.
  const prompt = buildJudgePrompt({
    turnContext: 't',
    related: [makeRule('始终用中文回复。', { title: '语言' })],
    memoryRelated: [makeMemory('部署用 pnpm。', { title: '包管理器' })],
    projectPath: 'C:/proj',
  })
  const rulesSection = prompt.slice(prompt.indexOf('已有规则'), prompt.indexOf('已有记忆'))
  const memoriesSection = prompt.slice(prompt.indexOf('已有记忆'))
  assert.match(rulesSection, /\[rule\//)
  assert.doesNotMatch(rulesSection, /\[memory\//)
  assert.match(memoriesSection, /\[memory\//)
  assert.doesNotMatch(memoriesSection, /\[rule\//)
})

test('the prompt marks empty history explicitly rather than leaving a gap', () => {
  const prompt = buildJudgePrompt({ turnContext: 'x', related: [], memoryRelated: [], projectPath: '' })
  assert.match(prompt, /\(none\)/)
  assert.match(prompt, /\(unknown\)/)
})

test('a worthy judgement returns the normalized candidate fields', async () => {
  const store = fakeStore()
  const llm = fakeLlm({ reply: goodReply() })
  const out = await judgeTurn({ store, llm, agent: agentWith('p', 'm'), turn: turn(), projectPath: 'C:/proj' })
  assert.equal(out.ok, true)
  assert.equal(out.worthy, true)
  assert.equal(out.judged.layer, 'rule')
  assert.equal(out.judged.scope, 'user')
  assert.equal(out.judged.statement, '所有提交信息使用中文书写。')
  assert.equal(store.log.length, 1)
  assert.equal(store.log[0].source, 'session')
})

test('judgeEnabled=false short-circuits without touching the model', async () => {
  const llm = fakeLlm()
  const out = await judgeTurn({
    store: fakeStore({ config: config({ judgeEnabled: false }) }),
    llm, agent: agentWith('p', 'm'), turn: turn(),
  })
  assert.deepEqual(out, { ok: false, reason: 'disabled' })
  assert.equal(llm.calls.length, 0)
})

test('an unworthy verdict is logged but produces no candidate', async () => {
  const store = fakeStore()
  const llm = fakeLlm({ reply: goodReply({ worthy: false, drop_reason: '一次性任务' }) })
  const out = await judgeTurn({ store, llm, agent: agentWith('p', 'm'), turn: turn() })
  assert.equal(out.ok, true)
  assert.equal(out.worthy, false)
  assert.equal(out.reason, '一次性任务')
  assert.equal(store.log.at(-1).worthy, false)
})

test('action=skip is treated as an existing duplicate', async () => {
  const out = await judgeTurn({
    store: fakeStore(),
    llm: fakeLlm({ reply: goodReply({ action: 'skip' }) }),
    agent: agentWith('p', 'm'),
    turn: turn(),
  })
  assert.equal(out.ok, true)
  assert.equal(out.worthy, false)
  assert.equal(out.reason, 'duplicate')
})

test('confidence below the floor is dropped', async () => {
  const out = await judgeTurn({
    store: fakeStore({ config: config({ judgeConfidenceThreshold: 0.95 }) }),
    llm: fakeLlm({ reply: goodReply({ confidence: 0.4 }) }),
    agent: agentWith('p', 'm'),
    turn: turn(),
  })
  assert.equal(out.ok, true)
  assert.equal(out.worthy, false)
  assert.equal(out.reason, 'below-threshold')
})

test('a worthy verdict with no statement is a clean failure', async () => {
  const store = fakeStore()
  const out = await judgeTurn({
    store, llm: fakeLlm({ reply: goodReply({ statement: '' }) }), agent: agentWith('p', 'm'), turn: turn(),
  })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'empty-statement')
  assert.equal(store.log.at(-1).reason, 'empty-statement')
})

test('unparsable output logs an excerpt and degrades', async () => {
  const store = fakeStore()
  const out = await judgeTurn({
    store, llm: fakeLlm({ reply: '我觉得这条很好，值得保存。' }), agent: agentWith('p', 'm'), turn: turn(),
  })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'unparsable-output')
  assert.equal(store.log.at(-1).reason, 'unparsable-output')
  assert.ok(typeof store.log.at(-1).excerpt === 'string')
})

test('a model that throws surfaces the code and never propagates', async () => {
  const err = Object.assign(new Error('boom'), { code: 'RATE_LIMIT' })
  const store = fakeStore()
  const out = await judgeTurn({
    store, llm: fakeLlm({ throws: err }), agent: agentWith('p', 'm'), turn: turn(),
  })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'RATE_LIMIT')
  assert.equal(store.log.at(-1).reason, 'RATE_LIMIT')
})

test('an in-band finish error is a failure, not an empty success', async () => {
  const store = fakeStore()
  const out = await judgeTurn({
    store,
    llm: fakeLlm({ chunks: [{ type: 'finish', reason: 'error', failure: { code: 'AUTH', message: 'nope' } }] }),
    agent: agentWith('p', 'm'),
    turn: turn(),
  })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'AUTH')
})

test('a missing llm service degrades instead of throwing', async () => {
  const out = await judgeTurn({ store: fakeStore(), llm: null, agent: agentWith('p', 'm'), turn: turn() })
  assert.deepEqual(out, { ok: false, reason: 'no-llm-service' })
})

test('an unresolvable model degrades instead of throwing', async () => {
  const out = await judgeTurn({ store: fakeStore(), llm: fakeLlm(), agent: {}, turn: turn() })
  assert.deepEqual(out, { ok: false, reason: 'no-model' })
})

test('a store that fails to log cannot break the judgement', async () => {
  const store = fakeStore()
  store.logJudgement = async () => { throw new Error('disk full') }
  const out = await judgeTurn({
    store, llm: fakeLlm({ reply: goodReply() }), agent: agentWith('p', 'm'), turn: turn(),
  })
  assert.equal(out.worthy, true)
})

test('prepareCall is preferred so the least-effort configure can apply', async () => {
  const seen = []
  const llm = {
    prepareCall(opts, signal, configure) {
      seen.push({ opts, hasConfigure: typeof configure === 'function' })
      return {
        stream: () => (async function* gen() {
          yield { type: 'text-delta', index: 0, text: goodReply() }
          yield { type: 'finish', reason: 'stop' }
        })(),
      }
    },
    stream() { throw new Error('should not be reached') },
  }
  const out = await judgeTurn({ store: fakeStore(), llm, agent: agentWith('p', 'm'), turn: turn() })
  assert.equal(out.worthy, true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].hasConfigure, true)
  assert.equal(seen[0].opts.provider, 'p')
})

test('a broken prepareCall falls back to a plain stream', async () => {
  const llm = {
    prepareCall() { throw Object.assign(new Error('x'), { code: 'NO_ADAPTER' }) },
    stream() {
      return (async function* gen() {
        yield { type: 'text-delta', index: 0, text: goodReply() }
        yield { type: 'finish', reason: 'stop' }
      })()
    },
  }
  const out = await judgeTurn({ store: fakeStore(), llm, agent: agentWith('p', 'm'), turn: turn() })
  assert.equal(out.worthy, true)
})

test('scheduleJudge runs from the idle phase through runMaintenance', async () => {
  let ran = false
  const agent = { runMaintenance: (task) => { ran = true; return Promise.resolve(task(new AbortController().signal)) } }
  const out = await scheduleJudge({ agent, run: async () => ({ ok: true }), delays: [0] })
  assert.equal(ran, true)
  assert.deepEqual(out, { ok: true })
})

test('scheduleJudge retries while a turn still owns the agent, then gives up', async () => {
  let attempts = 0
  const agent = {
    runMaintenance() {
      attempts += 1
      throw new Error('agent is busy')
    },
  }
  const out = await scheduleJudge({ agent, run: async () => ({ ok: true }), delays: [0, 1, 1] })
  assert.equal(out, null)
  assert.equal(attempts, 3)
})

test('scheduleJudge falls back to a detached run on an older runtime', async () => {
  const out = await scheduleJudge({ agent: {}, run: async () => ({ ok: true }), delays: [0] })
  assert.deepEqual(out, { ok: true })
})

test('scheduleJudge resolves null when the detached run fails', async () => {
  const out = await scheduleJudge({ agent: {}, run: async () => { throw new Error('nope') }, delays: [0] })
  assert.equal(out, null)
})
