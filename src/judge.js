/**
 * judge — Stage 2 of the pipeline: asynchronous semantic judgement.
 *
 * Why this exists: v2 tried to decide "is this worth remembering?" with regex
 * plus a 120-character exact-prefix fingerprint. That can never tell a one-off
 * task detail from a durable rule, and can never notice that a new statement
 * *corrects* an older memory. This module replaces that judgement call with one
 * cheap model call, run AFTER the turn so it never delays the conversation.
 *
 * Safety properties, in priority order:
 * 1. Never block or break the main conversation — every failure path degrades
 *    to "no candidate" and is recorded in the judge log.
 * 2. Never write anything itself — it only proposes candidates for review.
 * 3. Never leak a secret into a stored candidate — text is scrubbed before it
 *    is sent and again before it is stored.
 *
 * Provider strategy (per the plugin's stated policy):
 * - Scheme A (default): reuse the current session model, forcing the LOWEST
 *   reasoning effort and a small output cap to keep latency and cost down.
 * - Scheme B: if the user configured judgeProvider/judgeModel, use that.
 * - If B is empty or unusable, fall back to A. If A is unusable too, degrade.
 *
 * Node-free module: pure functions plus the caller-supplied `llm` service.
 */
import { LIMITS, RULE_CATEGORIES, MEMORY_KINDS } from './schema.js'
import { buildJudgeContext, scrubSecrets } from './gate.js'
import { findRelated } from './recall.js'

/** Output cap for the judge: a judgement is a small JSON object, never prose. */
const JUDGE_MAX_TOKENS = 900
const JUDGE_CONTEXT_BUDGET = 6000

/** Lowest reasoning effort, then a hard output cap (documented compose pattern). */
function configureJudge(controls, model) {
  const first = model?.reasoning?.efforts?.[0]
  const withEffort = first === undefined ? controls : { ...controls, reasoningEffort: first.id }
  return { ...withEffort, maxTokens: JUDGE_MAX_TOKENS }
}

/**
 * Resolve which provider/model to judge with.
 * @returns {{provider:string, model:string, source:'configured'|'session'}|null}
 */
export function resolveJudgeTarget(config, agent) {
  const provider = String(config?.judgeProvider || '').trim()
  const model = String(config?.judgeModel || '').trim()
  if (provider && model) return { provider, model, source: 'configured' }

  // Scheme A: the session's own selection.
  try {
    const current = agent?.model?.current?.()
    if (current?.provider && current?.model) {
      return { provider: current.provider, model: current.model, source: 'session' }
    }
  } catch {
    // fall through to the agent's route fallback
  }
  try {
    const options = agent?.options
    const providerName = options?.provider
    const modelName = options?.model
    if (providerName && modelName) return { provider: providerName, model: modelName, source: 'session' }
  } catch {
    // not resolvable
  }
  return null
}

/** Confidence required before a candidate is worth showing, per sensitivity. */
export function confidenceFloor(config) {
  const explicitFloor = Number(config?.judgeConfidenceThreshold)
  const base = Number.isFinite(explicitFloor) ? explicitFloor : 0.65
  const sensitivity = config?.judgeSensitivity
  // Round so 0.6 - 0.2 does not surface as 0.39999999999999997 in the UI.
  const round = (n) => Math.round(n * 100) / 100
  if (sensitivity === 'conservative') return round(Math.min(0.95, base + 0.15))
  if (sensitivity === 'aggressive') return round(Math.max(0.2, base - 0.2))
  return round(base)
}

/**
 * Render existing entries for the prompt. The layer is passed in rather than
 * read off the entry: rules and memories are stored in separate collections and
 * an entry carries no layer field, so guessing here labelled every rule as a
 * memory and biased the judge's layer/target choice.
 */
function describeExisting(entries, layer, limit = 8) {
  return entries.slice(0, limit).map((e, index) => {
    const meta = [layer, e.scope, e.category || e.kind].filter(Boolean).join('/')
    return `${index + 1}. id=${e.id} [${meta}] title=${e.title || ''} :: ${String(e.text || '').slice(0, 200)}`
  }).join('\n')
}

/**
 * The judge prompt. Deliberately narrow: it must decide worthiness, layer,
 * scope, action, and produce a distilled statement — nothing else.
 */
export function buildJudgePrompt({ turnContext, related, memoryRelated, projectPath }) {
  const existingRules = describeExisting(related, 'rule')
  const existingMemories = describeExisting(memoryRelated, 'memory')

  return [
    '你是“用户习惯与规则”的候选评判器。判断这一轮对话是否产生了值得长期保存的信息。',
    '',
    '判定标准（严格遵守）：',
    '1. 只保存跨轮次、跨任务仍然成立的内容：用户偏好、硬性约束、明确的决定、踩过的坑、环境事实。',
    '2. 一次性任务细节（“请分析这 6 个章节”“帮我排查这次超时”）、寒暄、过程性叙述、工具输出，一律 worthy=false。',
    '3. 子代理汇报、系统通知、任务队列消息都不是用户的话，一律 worthy=false。',
    '4. layer 选择：用户明确要求“写入配置/以后都/必须/强制”或属于硬约束 → rule；其他偏好与知识 → memory。',
    '5. scope 选择：只对当前项目成立 → project；跨项目通用 → user。拿不准时用 user 之外的更窄作用域是错误的，宁可 user。',
    '6. action 选择：已有条目表达同一含义 → skip；已有条目需要被更正或替换 → supersede（并在 target_id 填旧条目 id）；可以对旧条目补充完整 → update；全新 → create。',
    '7. statement 必须是提炼后的、可执行的通用陈述，不要照抄原话，不要包含密钥、路径中的用户名、一次性上下文。',
    '8. title 不超过 20 字，用于轻量索引。',
    '',
    '只输出一个 JSON 对象，不要任何解释文字或 markdown 代码块。字段：',
    '{"worthy":boolean,"drop_reason":string,"action":"create|update|supersede|skip","target_id":string|null,',
    '"layer":"rule|memory","scope":"user|project","category":"user|feedback|project|reference",',
    '"kind":"preference|constraint|decision|pitfall|environment|context",',
    '"title":string,"statement":string,"tags":string[],"confidence":number,"rationale":string}',
    '',
    `当前项目路径：${projectPath || '(unknown)'}`,
    '',
    '已有规则（id / 元信息 / 标题 / 内容）：',
    existingRules || '(none)',
    '',
    '已有记忆（id / 元信息 / 标题 / 内容）：',
    existingMemories || '(none)',
    '',
    '本轮对话：',
    turnContext,
  ].join('\n')
}

/** Pull the first balanced JSON object out of a model reply. */
export function extractJsonObject(raw) {
  const text = String(raw || '')
  const start = text.indexOf('{')
  if (start === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        const slice = text.slice(start, i + 1)
        try {
          return JSON.parse(slice)
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Coerce one raw judgement into the fields the schema understands. */
export function normalizeJudgement(raw) {
  const j = raw && typeof raw === 'object' ? raw : {}
  const worthy = j.worthy === true || j.worthy === 'true'
  const action = ['create', 'update', 'supersede', 'skip'].includes(j.action) ? j.action : 'create'
  const layer = j.layer === 'rule' ? 'rule' : 'memory'
  const scope = j.scope === 'project' ? 'project' : 'user'
  const statement = scrubSecrets(String(j.statement || j.text || '')).trim().slice(0, LIMITS.statement)
  return {
    worthy,
    dropReason: String(j.drop_reason || j.dropReason || '').slice(0, 300),
    action,
    targetId: j.target_id || j.targetId || null,
    layer,
    scope,
    category: RULE_CATEGORIES.includes(j.category) ? j.category : 'user',
    kind: MEMORY_KINDS.includes(j.kind) ? j.kind : 'context',
    title: String(j.title || '').slice(0, LIMITS.title),
    statement,
    tags: Array.isArray(j.tags) ? j.tags : [],
    entities: Array.isArray(j.entities) ? j.entities : [],
    confidence: Number(j.confidence),
    rationale: String(j.rationale || '').slice(0, LIMITS.rationale),
  }
}

/** Collect assistant text and count tool calls from the loop's messages. */
export function summarizeTurn(messages) {
  const list = Array.isArray(messages) ? messages : []
  let userText = ''
  let assistantText = ''
  let toolCalls = 0
  for (const message of list) {
    const blocks = Array.isArray(message?.content) ? message.content : []
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text).join('\n').trim()
    if (message?.source?.kind === 'user') userText = text
    else if (message?.source?.kind === 'model') {
      if (text) assistantText = text
      for (const block of blocks) if (block?.type === 'tool-call') toolCalls += 1
    } else if (message?.source?.kind === 'tool') {
      toolCalls += 1
    }
  }
  return { userText, assistantText, toolCalls }
}

/**
 * Run one judgement. Never throws: returns {ok:false, ...} instead.
 *
 * @param {object} options
 * @param {object} options.store      StandardsStore
 * @param {object} options.llm        ctx.llm service
 * @param {object} options.agent      the agent being judged
 * @param {object} options.turn       {userText, assistantText, toolCalls, trigger}
 * @param {string} options.projectPath
 * @param {string} options.projectRoot
 * @param {AbortSignal} [options.signal]
 */
export async function judgeTurn({ store, llm, agent, turn, projectPath, projectRoot, signal }) {
  const state = await store.snapshot()
  const config = state.config
  const started = Date.now()

  if (!config.judgeEnabled) return { ok: false, reason: 'disabled' }
  if (!llm?.stream) return { ok: false, reason: 'no-llm-service' }

  const target = resolveJudgeTarget(config, agent)
  if (!target) return { ok: false, reason: 'no-model' }

  const related = store.visibleTo(state, 'rule', projectRoot)
  const memoryRelated = store.visibleTo(state, 'memory', projectRoot)

  // Narrow the "existing entries" fed to the judge to what could plausibly
  // collide with this turn; unrelated history would only add noise.
  const probe = `${turn.userText}\n${turn.assistantText}`
  const relevantRules = findRelated(probe, related, { limit: 8, minScore: 0.5 })
  const relevantMemories = findRelated(probe, memoryRelated, { limit: 8, minScore: 0.5 })

  const prompt = buildJudgePrompt({
    turnContext: buildJudgeContext(turn, JUDGE_CONTEXT_BUDGET),
    related: relevantRules,
    memoryRelated: relevantMemories,
    projectPath,
  })

  let raw = ''
  let failure = null
  try {
    raw = await streamJudgement({ llm, target, prompt, signal })
  } catch (err) {
    failure = err?.code || err?.message || 'stream-failed'
  }

  const elapsedMs = Date.now() - started

  if (failure) {
    await safeLog(store, {
      at: new Date().toISOString(),
      ok: false,
      reason: failure,
      provider: target.provider,
      model: target.model,
      source: target.source,
      elapsedMs,
    })
    return { ok: false, reason: failure }
  }

  const parsed = extractJsonObject(raw)
  if (!parsed) {
    await safeLog(store, {
      at: new Date().toISOString(),
      ok: false,
      reason: 'unparsable-output',
      provider: target.provider,
      model: target.model,
      source: target.source,
      elapsedMs,
      excerpt: scrubSecrets(raw).slice(0, 200),
    })
    return { ok: false, reason: 'unparsable-output' }
  }

  const judged = normalizeJudgement(parsed)
  const floor = confidenceFloor(config)

  const base = {
    at: new Date().toISOString(),
    ok: true,
    provider: target.provider,
    model: target.model,
    source: target.source,
    elapsedMs,
    worthy: judged.worthy,
    action: judged.action,
    layer: judged.layer,
    scope: judged.scope,
    confidence: judged.confidence,
    trigger: turn.trigger,
    title: judged.title,
    dropReason: judged.dropReason,
  }

  if (!judged.worthy) {
    await safeLog(store, base)
    return { ok: true, worthy: false, reason: judged.dropReason || 'judged-unworthy' }
  }
  if (!judged.statement) {
    await safeLog(store, { ...base, ok: false, reason: 'empty-statement' })
    return { ok: false, reason: 'empty-statement' }
  }
  if (judged.action === 'skip') {
    await safeLog(store, { ...base, reason: 'duplicate' })
    return { ok: true, worthy: false, reason: 'duplicate' }
  }
  if (Number.isFinite(judged.confidence) && judged.confidence < floor) {
    await safeLog(store, { ...base, reason: `below-threshold:${floor}` })
    return { ok: true, worthy: false, reason: 'below-threshold' }
  }

  await safeLog(store, base)
  return { ok: true, worthy: true, judged }
}

async function safeLog(store, entry) {
  try {
    await store.logJudgement(entry)
  } catch {
    // Logging must never break the pipeline.
  }
}

/**
 * Dispatch one judgement request and collect its visible text.
 *
 * `stream()` has no hook for forcing controls; the documented way to pin the
 * lowest reasoning effort together with a small output cap is the `configure`
 * callback of `prepareCall(config, signal, configure)`. We prefer that path and
 * fall back to a plain stream when the runtime predates it, so a judge call can
 * never be the reason the feature stops working.
 */
async function streamJudgement({ llm, target, prompt, signal }) {
  const base = {
    provider: target.provider,
    model: target.model,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
  }

  let stream = null
  if (typeof llm.prepareCall === 'function') {
    try {
      const prepared = await Promise.resolve(llm.prepareCall(base, signal, configureJudge))
      if (prepared && typeof prepared.stream === 'function') stream = prepared.stream()
    } catch {
      stream = null // fall through to the plain path below
    }
  }
  if (!stream) stream = llm.stream(base)
  if (stream && typeof stream.then === 'function') stream = await stream
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw Object.assign(new Error('no-stream'), { code: 'NO_STREAM' })
  }

  let raw = ''
  let failure = null
  for await (const chunk of stream) {
    if (signal?.aborted) { failure = 'aborted'; break }
    // Visible text arrives as `text-delta`; `block-end` repeats it in a block.
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
    if (chunk?.type === 'finish') {
      // The docs name the terminal discriminator `reason` in the chunk type and
      // `kind` in the failure prose; accept either so an adapter rename cannot
      // silently turn a failure into an empty (unparsable) success.
      const terminal = chunk.kind ?? chunk.reason
      if (terminal === 'error' || terminal === 'aborted') failure = chunk.failure?.code || terminal
    }
  }
  if (failure) throw Object.assign(new Error(failure), { code: failure })
  return raw
}

/**
 * Schedule a judgement from the true idle phase.
 *
 * Agent.runMaintenance() is the documented way to run work that must not be
 * mistaken for a turn; it throws synchronously when a turn still owns the
 * agent, so we retry on a timer instead of steering the conversation.
 *
 * @returns {Promise<object|null>} the judgement, or null when skipped
 */
export function scheduleJudge({ agent, run, delays = [0, 1500, 5000, 12000] }) {
  let attempt = 0
  return new Promise((resolve) => {
    const tryRun = () => {
      attempt += 1
      if (attempt > delays.length) {
        resolve(null)
        return
      }
      const delay = delays[attempt - 1]
      const timer = setTimeout(() => {
        try {
          if (typeof agent.runMaintenance !== 'function') {
            // Older runtime: run detached; it still cannot block a turn.
            Promise.resolve().then(run).then(resolve, () => resolve(null))
            return
          }
          agent.runMaintenance((signal) => run(signal)).then(resolve, () => {
            if (attempt < delays.length) tryRun()
            else resolve(null)
          })
        } catch {
          // Thrown synchronously when a turn owns the agent.
          tryRun()
        }
      }, delay)
      timer.unref?.()
    }
    tryRun()
  })
}
