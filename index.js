/**
 * @local/dsh-user-standards — Host half (v3).
 *
 * Two durable layers, following the mature mainstream design:
 * - RULES (explicit, always-injected) are projected into AGENTS.md managed
 *   blocks: user scope -> $DSH_HOME/AGENTS.md, project scope -> <root>/AGENTS.md.
 *   dsh-agent-instructions injects those files; this plugin never hand-rolls it.
 * - MEMORY (implicit, retrievable) stays in a structured store: only a compact
 *   index enters the prompt, and `user_standards_recall` fetches full text.
 *
 * What v3 adds to v2:
 * - Stage 0 input purification: subagent sessions and non-user sources can no
 *   longer reach the store (the v2 blacklist let a whole subagent report in).
 * - Stage 2 semantic judgement: one cheap asynchronous model call decides
 *   whether a turn produced something durable, and whether it duplicates,
 *   updates, or supersedes an existing entry — replacing the regex-and-prefix
 *   fingerprint that could never tell a one-off task from a standing rule.
 * - Candidates: the judge never writes. It files a reviewable candidate that
 *   the user approves, edits, or rejects.
 *
 * This file is the composition root only: wiring, tools, commands, events and
 * the HTTP bridge. Storage lives in src/store.js, judgement in src/judge.js,
 * input purification in src/gate.js, ranking in src/recall.js.
 */
import os from 'node:os'
import path from 'node:path'

import {
  LIMITS,
  MEMORY_KINDS,
  RULE_CATEGORIES,
  defaultState,
  deriveTitle,
  makeCandidate,
  normalizeText,
} from './src/schema.js'
import {
  StandardsStore,
  findProjectRoot,
  findProjectRootSync,
  samePath,
} from './src/store.js'
import { admitMessage, gateTurn, isOnlyRedacted, messageText, pickUserMessage, scrubSecrets } from './src/gate.js'
import { rank } from './src/recall.js'
import { judgeTurn, resolveJudgeTarget, scheduleJudge, summarizeTurn } from './src/judge.js'

export const VERSION = '3.0.6'

// REQUIRED: every service this plugin touches must be declared, or activation
// fails with `cannot get property "<service>" without inject`.
export const inject = ['systemPrompt', 'tools', 'commands', 'webServer', 'workingDirectory', 'llm']

const OUR_SOURCE = 'dsh-user-standards'

function resolveHome() {
  const profile = process.env.DSH_PROFILE_DIR
  if (profile) {
    const p = path.resolve(profile)
    const parent = path.dirname(p)
    if (path.basename(parent).toLowerCase() === 'profiles') return path.dirname(parent)
    return parent
  }
  if (process.env.DSH_HOME) return path.resolve(process.env.DSH_HOME)
  return path.join(os.homedir(), '.dsh')
}

/** Current cwd for an agent, without throwing when services are unavailable. */
async function agentCwd(ctx, agent) {
  try {
    const wd = ctx.workingDirectory
    if (wd?.get && agent?.session) {
      const cwd = wd.get(agent.session)
      if (cwd) return cwd
    }
  } catch {
    // fall through to the immutable header
  }
  try {
    return agent?.session?.header?.cwd || ''
  } catch {
    return ''
  }
}

function isOurMessage(message) {
  try {
    return message?.source?.kind === OUR_SOURCE
  } catch {
    return false
  }
}

function json(value, init = {}) {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(init.headers || {}),
    },
  })
}

function nodeJson(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function readRequestBody(req, limit = 32768) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body-too-large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function apply(ctx) {
  const disposers = []
  const store = new StandardsStore(resolveHome())
  store.logger = ctx.logger
  const track = (dispose) => {
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  // Eager-load so the first turn's memory index is populated. boot() also
  // reconciles every AGENTS.md and prunes project paths that no longer own a
  // rule, so a migrated or drifted profile is fixed before the first turn
  // instead of waiting for the next write.
  void store.boot().catch(() => {})

  // ---- System prompt: the save/recall contract ----------------------------
  track(ctx.systemPrompt.section({
    name: 'dsh-user-standards:guidance',
    order: 200,
    text: [
      '## 用户习惯与规则 / User standards & memory',
      '',
      '有两条长期信息通道，请严格区分：',
      '- 规则（强约束，始终注入）：`user_standards_save` 把用户明确要求“写入配置/规则/以后都/强制”的内容保存为规则。',
      '  scope=user 写入用户全局 AGENTS.md（对所有项目生效）；scope=project 写入当前项目 AGENTS.md（仅该项目生效）。',
      '- 记忆（软参考，按需检索）：`user_standards_save` 在“记住 X / remember”时保存为记忆（默认）；',
      '  记忆的轻量索引会自动出现在上下文中，完整内容用 `user_standards_recall` 查询。',
      '',
      '触发规则：',
      '- 用户明确要求“记住 X”→ 默认保存到记忆（除非同时说了“规则/配置/以后都/强制”）。',
      '- 用户说“写入配置/写进习惯/加入规则/以后都/从现在起/别忘了/always do/from now on”→ 立即保存到规则，无需再次询问。',
      '- 收到系统提醒时，若提醒要求先询问用户，必须先征得确认再保存；否则可直接保存。',
      '- 保存前检查是否重复（工具会返回 duplicate）；只保存长期适用内容，不存一次性任务细节、密钥或临时路径。',
      '- 用户可在「设置 → 用户习惯与规则」中查看、修改、删除规则和记忆，并审核候选项。',
    ].join('\n'),
  }))

  // ---- Per-agent memory index (dynamic prompt context) --------------------
  // Registered on agent.ctx so each agent sees its own project's memories.
  // Memory text is never dumped wholesale: only title + a short excerpt.
  track(ctx.on('agent/created', (payload) => {
    const agent = payload?.agent
    if (!agent?.ctx?.systemPrompt) return

    const dispose = agent.ctx.systemPrompt.context({
      name: 'dsh-user-standards:memory-index',
      order: 150,
      interpolate: false,
      text: (assembleContext) => {
        const state = store.state
        if (!state?.memories?.length) return ''
        const active = agentIdleMemories(state)
        if (!active.length) return ''

        const target = assembleContext?.agent || agent
        let cwd = ''
        try {
          const wd = ctx.workingDirectory
          if (wd?.get && target?.session) cwd = wd.get(target.session) || ''
        } catch {
          // ignore
        }
        if (!cwd) cwd = target?.session?.header?.cwd || ''
        const root = cwd ? findProjectRootSync(cwd) : ''

        const visible = active.filter((m) => {
          if (m.scope === 'user') return true
          return Boolean(root) && samePath(m.projectPath, root)
        })
        const max = memoryIndexLimit(state.config)
        const items = max === 0 ? [] : visible.slice(-max)
        if (!items.length) return ''

        return [
          '## 已保存的记忆 / Saved memories (index)',
          '',
          '以下是用户让你记住的长期信息（软参考，非强制规则）。与当前任务相关时用 `user_standards_recall` 查询完整内容。',
          '',
          ...items.map((m, i) => `${i + 1}. [${m.scope === 'user' ? '用户' : '项目'}记忆] ${m.title || deriveTitle(m.text)}`),
        ].join('\n')
      },
    })

    // Unwind with the agent AND with the plugin.
    agent.ctx.effect(() => dispose)
    track(() => {
      try { dispose() } catch { /* ignore */ }
    })
  }))

  // ---- Turn observation: Stage 0 + Stage 1, then Stage 2 ---------------
  // The gate decides cheaply; the judge (one model call, off the turn) decides
  // whether anything is worth keeping and files a candidate for review.
  const turnBuffers = new Map()

  // The Client cannot see which session it is rendering for, so the Host
  // publishes the most recent top-level session. The review inbox uses it to
  // show this conversation's candidates first instead of one global pile.
  const activeSessions = { id: '', cwd: '', at: 0 }
  const noteActiveSession = (agent) => {
    try {
      const id = agent?.session?.id
      if (!id) return
      activeSessions.id = id
      activeSessions.cwd = agent?.session?.header?.cwd || activeSessions.cwd
      activeSessions.at = Date.now()
    } catch {
      // ignore
    }
  }

  // Authoritative capture point. `agent/pre-step` looks like the natural place
  // to read the human's words, but its `messages` are the batch CLAIMED FROM
  // THE INBOX FOR ONE STEP — only a turn's first step claims the queued turn,
  // every later step claims just next-step injections and arrives empty. So a
  // multi-step turn routinely had no line to capture and fell back to
  // `summarizeTurn` on the whole session. `agent/inbox/claimed` fires once per
  // message with the turn that owns it, before the claiming step is dispatched,
  // which gives the same content plus the turn number the stop boundary reports.
  track(ctx.on('agent/inbox/claimed', (payload) => {
    try {
      const agent = payload?.agent
      const message = payload?.message
      if (!agent || !message) return
      // Liveness marker so a live profile can prove this event is delivered:
      // without it, "capture never fired" and "the runtime never sent it" look
      // identical from the settings page.
      noteLiveness(store, 'claimed-hit')
      // Same Stage 0 gate as everywhere else: a subagent session, a system
      // message, an injected context block or a machine-generated report is
      // refused here exactly as it is refused in pre-step.
      if (!admitMessage({ session: agent?.session, message }).ok) return
      const text = messageText(message)
      if (!text.trim()) return
      const key = agentKey(agent)
      // Last admission wins. `claim()` emits the next-step items first and the
      // queued turn message last, so within one claim the human's own submission
      // is the final event; a mid-turn steer is also genuinely the human
      // speaking, so preferring it over the turn opener is correct. What must
      // NOT happen is a previous turn's line surviving into this one, which the
      // `turn` stamp below plus the check in turn-stopping prevents.
      turnBuffers.set(key, { userText: text, turn: payload?.turn, via: 'claimed' })
    } catch {
      // never break the loop
    }
  }))

  track(ctx.on('agent/pre-step', async (payload, next) => {
    // Capture the user's own words for the turn. Waterfall listeners must
    // return next(), which we always do — observation must never gate a step.
    try {
      const agent = payload?.agent
      const session = agent?.session
      noteActiveSession(agent)
      // Liveness marker (throttled to once per 5 minutes): if this never
      // appears, the runtime is not delivering the event to this plugin
      // instance at all, which is a wiring question — not a gate/logic one.
      noteLiveness(store, 'pre-step-hit')
      // A step's messages are not guaranteed to start with the human's line:
      // injected reminders, tool results and queued notes can precede it. Take
      // the LAST message that survives the Stage 0 gate instead of messages[0],
      // otherwise a reminder could be filed as "what the user asked".
      const admittedMessage = pickUserMessage({ session, messages: payload?.messages })
      if (admittedMessage) {
        const key = agentKey(agent)
        const text = messageText(admittedMessage)
        const buffer = turnBuffers.get(key) || {}
        // Never let a later step downgrade a capture that already belongs to
        // this turn: the inbox claim is the human's actual submission, while a
        // pre-step batch may also carry injected context that merely passes the
        // source gate.
        if (buffer.userText && buffer.turn === payload?.turn) return next()
        turnBuffers.set(key, { ...buffer, userText: text, turn: payload?.turn, via: buffer.via || 'pre-step' })
      } else {
        // Nothing to capture from this step's batch. Report it only when the
        // turn has no capture yet, otherwise a normal continuation step would
        // bury the one case that matters. `batch` separates the two shapes:
        // an empty batch is the ordinary continuation, a rejected batch means
        // the gate refused something that was actually submitted.
        const key = agentKey(agent)
        const buffer = turnBuffers.get(key) || {}
        if (!(buffer.userText && buffer.turn === payload?.turn)) {
          const list = Array.isArray(payload?.messages) ? payload.messages : []
          void store.logTrace({
            at: new Date().toISOString(),
            ok: false,
            stage: 'capture',
            reason: 'pre-step-no-user-message',
            step: payload?.step ?? null,
            turn: payload?.turn ?? null,
            messages: list.length,
            batch: list.length === 0 ? 'empty' : 'rejected',
            origin: session?.header?.origin || null,
            depth: session?.header?.delegationDepth ?? null,
            sample: list.slice(0, 3).map((m) => ({
              kind: m?.source?.kind || null,
              form: m?.source?.form || null,
              baseline: Boolean(m?.source?.baseline),
              admit: admitMessage({ session, message: m }).reason || 'ok',
            })),
          })
        }
      }
    } catch {
      // never break the loop
    }
    return next()
  }))

  track(ctx.on('agent/turn-stopping', (payload) => {
    try {
      const agent = payload?.agent
      if (!agent) return
      const key = agentKey(agent)
      noteLiveness(store, 'turn-stopping-hit')

      // Consume the capture synchronously, together with the turn number it
      // belongs to. `agent/turn-stopping` does not fire for every turn — it is
      // skipped when the inbox still holds next-step input and never runs for an
      // aborted turn — so the buffer can outlive its turn. Judging a stale
      // previous-turn line would file the wrong content, so a capture from a
      // different turn is discarded instead of reused.
      const captured = turnBuffers.get(key) || {}
      turnBuffers.delete(key)
      const buffered = payload?.turn === undefined || captured.turn === undefined || captured.turn === payload.turn
        ? captured
        : {}

      // ---- explicit-intent reminders (cheap, unchanged from v2) --------
      void (async () => {
        const userText = buffered.userText || ''
        const intent = gateTurn({ userText })
        if (intent.trigger) await remindForIntent(agent, intent, userText, ctx, store)
      })().catch(() => {})

      // ---- Stage 2: asynchronous semantic judgement -------------------
      void (async () => {
        const state = await store.ensure()
        // Every early exit records WHY. Without this, "no candidate appeared"
        // is indistinguishable between a disabled judge, a turn that never met
        // the trigger, and a model call that failed — all three look identical
        // from the UI, which makes the chain impossible to debug locally.
        const skip = (reason, extra) => store.logTrace({
          at: new Date().toISOString(),
          ok: false,
          stage: 'skipped',
          reason,
          ...(extra || {}),
        })

        if (!state.config.judgeEnabled) return skip('judge-disabled')

        const messages = safeDeriveMessages(agent)
        const turn = summarizeTurn(messages)
        const userText = buffered.userText || turn.userText
        if (!userText) return skip('no-user-text')
        if (!buffered.userText) {
          // summarizeTurn's fallback is weaker than the pre-step capture; note it
          // so a wrong userText is traceable to the missed capture.
          await skip('user-text-fallback', { preview: userText.slice(0, 120) })
        }

        const verdict = gateTurn({ userText, assistantText: turn.assistantText, toolCalls: turn.toolCalls })
        if (!verdict.trigger) return skip('no-trigger', { preview: userText.slice(0, 120) })
        if (state.config.judgeSkipTrivialTurns && verdict.trigger === 'decision_closure') {
          // Only judge a convergence turn when real work happened.
          if (!(turn.toolCalls >= 2 && looksLikeConclusion(turn.assistantText))) {
            return skip('trivial-turn', { trigger: verdict.trigger, toolCalls: turn.toolCalls })
          }
        }

        const cwd = await agentCwd(ctx, agent)
        if (!cwd) return skip('no-cwd', { trigger: verdict.trigger })
        const projectRoot = await findProjectRoot(cwd)

        const judged = await scheduleJudge({
          agent,
          run: (signal) => judgeTurn({
            store,
            llm: ctx.llm,
            agent,
            turn: { ...turn, userText, trigger: verdict.trigger },
            projectPath: cwd,
            projectRoot,
            signal,
          }),
        })
        if (!judged) {
          return skip('judge-busy', { trigger: verdict.trigger })
        }
        if (!judged.worthy || !judged.judged) return

        const candidate = makeCandidate(judged.judged, {
          sessionId: agent?.session?.id || null,
          sessionTitle: readSessionTitle(ctx, agent),
          cwd,
          // The judge ran against `cwd`, but a project-scoped entry has to be
          // filed under the resolved root so AGENTS.md projection matches.
          projectPath: projectRoot,
          trigger: verdict.trigger,
        })
        await store.addCandidate(candidate)
      })().catch((error) => {
        void store.logTrace({
          at: new Date().toISOString(),
          ok: false,
          stage: 'error',
          reason: 'stage2-threw',
          detail: String(error && error.message ? error.message : error).slice(0, 300),
        })
      })
    } catch {
      // Never break turn teardown.
    }
  }))

  // ---- Tools --------------------------------------------------------------
  track(ctx.tools.register({
    name: 'user_standards_save',
    description: 'Save a durable user rule, project rule, user memory, or project memory. "记住 X" defaults to memory; "写入配置/规则/以后都/强制" saves a rule.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The content to save, as a clear standing statement.' },
        layer: { type: 'string', enum: ['rule', 'memory'], description: 'rule = always-injected hard constraint; memory = soft note retrieved on demand.' },
        scope: { type: 'string', enum: ['user', 'project'], description: 'user = all projects; project = the current project only.' },
        category: { type: 'string', enum: RULE_CATEGORIES, description: 'Category for rules.' },
        kind: { type: 'string', enum: MEMORY_KINDS, description: 'Kind for memories.' },
        reason: { type: 'string', description: 'Optional short context about why this was saved.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const text = normalizeText(scrubSecrets(input.text))
      if (!text) return '错误：内容为空，未保存。'
      if (isOnlyRedacted(text)) return '错误：内容只有密钥/令牌等敏感信息，脱敏后无可保存内容，未保存。'
      if (looksMachineGeneratedForTool(text)) {
        return '错误：这段内容看起来是系统通知或子代理汇报，不是用户要求保存的内容，已拒绝。请只保存提炼后的用户要求。'
      }

      const scope = input.scope === 'project' ? 'project' : 'user'
      let projectPath = null
      if (scope === 'project') {
        const cwd = await agentCwd(ctx, exec?.agent)
        projectPath = cwd ? await findProjectRoot(cwd) : null
        if (!projectPath) return '错误：无法确定当前项目路径，请改用 scope=user。'
      }

      const state = await store.ensure()
      const intent = gateTurn({ userText: text }).trigger
      const layer = input.layer === 'rule' || input.layer === 'memory'
        ? input.layer
        : intent === 'explicit'
          ? 'rule'
          : state.config.rememberDefault === 'rule' ? 'rule' : 'memory'

      const result = layer === 'rule'
        ? await store.saveRule(text, { scope, projectPath, category: input.category, reason: input.reason, source: 'agent' })
        : await store.saveMemory(text, { scope, projectPath, kind: input.kind, source: 'agent' })

      const where = scope === 'project' ? `当前项目（${projectPath}）` : '所有项目'
      if (result.status === 'duplicate') return `该${layer === 'rule' ? '规则' : '记忆'}已存在，未重复添加：「${result.entry.text}」`
      if (result.status === 'limit') return `已达数量上限（${layer === 'rule' ? LIMITS.ruleCount : LIMITS.memoryCount} 条），请先在设置中清理。`
      if (result.status !== 'created') return `保存失败：${result.status}`
      return layer === 'rule'
        ? `已保存为${where}的规则：「${result.entry.text}」。用户可在设置 → 用户习惯与规则中管理。`
        : `已保存为${where}的记忆：「${result.entry.text}」。其索引会出现在相关上下文中，完整内容可用 user_standards_recall 查询。`
    },
  }))

  track(ctx.tools.register({
    name: 'user_standards_recall',
    description: 'Recall full content of saved rules and memories relevant to a query. Use when the memory index hints at information related to the task.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to recall, e.g. "用户的语言偏好" or "code style".' },
        layer: { type: 'string', enum: ['any', 'rule', 'memory'], description: 'Restrict to one layer; defaults to any.' },
        limit: { type: 'number', description: 'Max entries to return (default 8, max 50).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          count: { type: 'number' },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                layer: { type: 'string' },
                scope: { type: 'string' },
                title: { type: 'string' },
                text: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const v = value || {}
        const list = (v.entries || []).map((e) => `- [${e.layer}/${e.scope}] ${e.title}: ${e.text}`)
        return [{ type: 'text', text: list.length ? `找到 ${v.count} 条：\n${list.join('\n')}` : '没有找到相关内容。' }]
      },
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const query = normalizeText(input.query, 500)
      const limit = Math.max(1, Math.min(50, Number(input.limit) || 8))

      const state = await store.ensure()
      const cwd = await agentCwd(ctx, exec?.agent)
      const root = cwd ? await findProjectRoot(cwd) : null

      const wantRules = input.layer !== 'memory'
      const wantMemories = input.layer !== 'rule'
      const picks = []
      // Tag each hit with the collection it came from: rules and memories are
      // separate arrays, so the layer is known here and nowhere else.
      if (wantRules) picks.push(...rank(query, store.visibleTo(state, 'rule', root), { limit }).map((e) => ({ ...e, layer: 'rule' })))
      if (wantMemories) picks.push(...rank(query, store.visibleTo(state, 'memory', root), { limit }).map((e) => ({ ...e, layer: 'memory' })))

      // Touch hit counters so future ranking can favour useful entries.
      const hitIds = new Set(picks.filter((p) => p.layer === 'memory').map((p) => p.id))
      if (hitIds.size) {
        void store.mutate((s) => {
          for (const m of s.memories) {
            if (!hitIds.has(m.id)) continue
            m.hitCount = (Number(m.hitCount) || 0) + 1
            m.lastRecallAt = new Date().toISOString()
          }
        }, { touchRules: false }).catch(() => {})
      }

      const entries = picks.map((e) => ({
        id: e.id,
        layer: e.layer,
        scope: e.scope,
        title: e.title,
        text: e.text,
        tags: e.tags || [],
      }))
      return { count: entries.length, entries }
    },
  }))

  track(ctx.tools.register({
    name: 'user_standards_review',
    description: 'List pending save candidates awaiting user review, or approve/reject one. Use when the user asks what is pending or says to save/discard a suggestion.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'approve', 'reject'], description: 'Defaults to list.' },
        id: { type: 'string', description: 'Candidate id for approve/reject.' },
        text: { type: 'string', description: 'Optional replacement statement when approving.' },
        layer: { type: 'string', enum: ['rule', 'memory'], description: 'Optional layer override when approving.' },
        scope: { type: 'string', enum: ['user', 'project'], description: 'Optional scope override when approving.' },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const action = input.action || 'list'
      const state = await store.ensure()

      if (action === 'list') {
        const pending = state.candidates.filter((c) => c.status === 'pending')
        if (!pending.length) return '当前没有待审核的候选项。'
        return `待审核 ${pending.length} 项：\n${pending.map((c) => `- ${c.id} [${c.layer}/${c.scope}] ${c.title} :: ${c.statement}（${c.rationale || '无理由'}）`).join('\n')}`
      }

      const id = normalizeText(input.id, 120)
      if (!id) return '错误：需要提供候选项 id。'
      if (action === 'reject') {
        const res = await store.resolveCandidate(id, 'rejected')
        return res.status === 'not-found' ? '未找到该候选项。' : '已忽略该候选项。'
      }

      const overrideScope = input.scope === 'project' ? 'project' : input.scope === 'user' ? 'user' : undefined
      let projectPath
      if (overrideScope === 'project') {
        const cwd = await agentCwd(ctx, exec?.agent)
        projectPath = cwd ? await findProjectRoot(cwd) : null
        if (!projectPath) return '错误：无法确定当前项目路径，请改用 scope=user。'
      }
      const res = await store.applyCandidate(id, {
        text: input.text,
        layer: input.layer,
        scope: overrideScope,
        projectPath,
      })
      if (res.status === 'not-found') return '未找到该候选项。'
      return `已保存为${res.entry?.scope === 'project' ? '当前项目' : '全局'}${input.layer === 'memory' ? '记忆' : '条目'}：「${res.entry?.text || ''}」`
    },
  }))

  // ---- Commands -----------------------------------------------------------
  try {
    track(ctx.commands.register({
      name: 'habit-save',
      description: 'Save text as a rule (default) or memory. Prefix with --memory to save as a memory.',
      input: { hint: '内容，例如：所有回复使用中文（--memory 存为记忆）' },
      async handler(invocation) {
        let raw = String(invocation?.rawInput || '').trim()
        let layer = 'rule'
        if (raw.startsWith('--memory')) { layer = 'memory'; raw = raw.slice('--memory'.length).trim() }
        else if (raw.startsWith('--rule')) { layer = 'rule'; raw = raw.slice('--rule'.length).trim() }
        const text = normalizeText(scrubSecrets(raw))
        if (!text) return { kind: 'error', text: '请在命令后输入要保存的内容。' }
        if (isOnlyRedacted(text)) return { kind: 'error', text: '内容只有密钥/令牌等敏感信息，未保存。' }
        const result = layer === 'memory'
          ? await store.saveMemory(text, { source: 'command' })
          : await store.saveRule(text, { source: 'command' })
        if (result.status === 'duplicate') return { kind: 'success', text: `已存在，未重复添加：「${text}」` }
        if (result.status !== 'created') return { kind: 'error', text: `保存失败：${result.status}` }
        return { kind: 'success', text: `已保存${layer === 'memory' ? '记忆' : '全局规则'}：「${text}」。` }
      },
    }))

    track(ctx.commands.register({
      name: 'habit-list',
      description: 'List saved rules, memories and pending candidates.',
      async handler() {
        const state = await store.publicState()
        const parts = []
        const activeRules = state.rules.filter((r) => r.status === 'active')
        const activeMemories = state.memories.filter((m) => m.status === 'active')
        if (activeRules.length) {
          parts.push(`规则（${activeRules.length}）：\n${activeRules.map((r, i) => `${i + 1}. [${r.scope}/${r.category}] ${r.text}`).join('\n')}`)
        }
        if (activeMemories.length) {
          parts.push(`记忆（${activeMemories.length}）：\n${activeMemories.map((m, i) => `${i + 1}. [${m.scope}] ${m.title}`).join('\n')}`)
        }
        if (state.stats.pendingCandidates) parts.push(`待审核候选：${state.stats.pendingCandidates} 项（在设置页审核）`)
        return { kind: 'success', text: parts.length ? parts.join('\n\n') : '当前没有已保存的规则或记忆。' }
      },
    }))

    track(ctx.commands.register({
      name: 'habit-review',
      description: 'Show pending save candidates awaiting review.',
      async handler() {
        const state = await store.ensure()
        const pending = state.candidates.filter((c) => c.status === 'pending')
        if (!pending.length) return { kind: 'success', text: '当前没有待审核的候选项。' }
        return {
          kind: 'success',
          text: `待审核 ${pending.length} 项：\n${pending.map((c) => `- [${c.layer}/${c.scope}] ${c.title} :: ${c.statement}`).join('\n')}`,
        }
      },
    }))
  } catch (err) {
    ctx.logger?.warn?.(`[user-standards] command registration skipped: ${err?.message || err}`)
  }

  // ---- HTTP bridge for the Client ----------------------------------------
  track(ctx.inject(['webServer'], (injected) => {
    const webServer = injected.webServer
    if (!webServer?.register) return () => {}

    const routes = []
    // One projection for both routes: the Client replaces its whole state from
    // the update response, so the enriched shape (decorated candidates, active
    // session, project list) must be identical on both paths — otherwise every
    // action would blank the review list it was just used from.
    const projectState = async (sessionId) => {
      const state = await store.publicState()
      const allPending = state.candidates
        .filter((c) => c.status === 'pending')
        .map((c) => decorateCandidate(c, state, ctx))
      // Strict match: a card belongs to exactly one conversation. `sessionId`
      // empty (the all-sessions view) yields none here and the Client reads
      // `pendingAll` instead, so a card can never fall back to the full backlog.
      const mine = sessionId ? allPending.filter((c) => c.sessionId === sessionId) : []
      return {
        ...state,
        pendingCandidates: mine,
        pendingAll: allPending,
        activeSession: { id: activeSessions.id || null, cwd: activeSessions.cwd || null },
      }
    }

    routes.push(webServer.register({
      kind: 'exact',
      path: '/dsh-user-standards/state',
      resource: async (req) => {
        const url = new URL(req?.url || '/', 'http://localhost')
        // `?all=1` is for the settings page, which must be able to reach
        // candidates filed by any session; the turn-tail card always wants
        // only the current one and passes `?sessionId=` explicitly.
        const all = url.searchParams.get('all') === '1'
        const asked = url.searchParams.get('sessionId') || ''
        // `activeSessions` is only a last resort for clients that cannot name
        // their session. It is one global slot overwritten by whichever session
        // last ran a step, so trusting it over an explicit id was how a card
        // from one project appeared in another.
        const sessionId = all ? '' : (asked || activeSessions.id || '')
        return json(await projectState(sessionId))
      },
    }))

    routes.push(webServer.register({
      kind: 'exact',
      path: '/dsh-user-standards/update',
      handler: async (req, res) => {
        try {
          const body = JSON.parse((await readRequestBody(req)) || '{}')
          const result = await handleClientAction({ body, store })
          const sessionId = body?.all ? '' : (body?.sessionId || activeSessions.id || '')
          nodeJson(res, 200, { ok: true, result, state: await projectState(sessionId) })
        } catch (err) {
          nodeJson(res, 400, { ok: false, error: err?.message || String(err) })
        }
      },
    }))

    return () => {
      for (const dispose of routes) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }))

  return () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch { /* ignore */ }
    }
  }
}

// ---- section helpers -------------------------------------------------------

function agentKey(agent) {
  try {
    return agent?.id || agent?.session?.id || 'anonymous'
  } catch {
    return 'anonymous'
  }
}

function safeDeriveMessages(agent) {
  try {
    const messages = agent?.session?.deriveMessages?.()
    return Array.isArray(messages) ? messages : []
  } catch {
    return []
  }
}

/** Active memories, tolerating a partially loaded store. */
function agentIdleMemories(state) {
  return (Array.isArray(state?.memories) ? state.memories : []).filter((m) => m?.status === 'active')
}

function memoryIndexLimit(config) {
  const n = Number(config?.memoryIndexMax)
  if (!Number.isFinite(n)) return 20
  return Math.max(0, Math.min(200, Math.floor(n)))
}

/**
 * Snapshot the source conversation's title for a candidate.
 *
 * The title lives in a log-backed projection (`sessionTitle` folds the session's
 * `session/title` events) and is only addressable through a live `Session`
 * object — a bare `sessionId` cannot be resolved later, and `SessionHeader` has
 * no title field. So the value has to be read HERE, while the agent still holds
 * its session, and stored on the candidate for display.
 *
 * Optional service: `ctx.get` is used instead of `inject` so the plugin keeps
 * working (showing a short session id) on a runtime without `sessionTitle`.
 * Never throws — a missing title must not cost a judgement.
 */
function readSessionTitle(ctx, agent) {
  try {
    const session = agent?.session
    if (!session) return null
    const service = ctx?.get?.('sessionTitle')
    if (!service || typeof service.get !== 'function') return null
    const snapshot = service.get(session)
    const title = snapshot && typeof snapshot.title === 'string' ? snapshot.title.trim() : ''
    return title || null
  } catch {
    return null
  }
}

/**
 * Record that a lifecycle listener actually ran. Kept separate from the gate's
 * skip reasons because it answers a different question: "did the runtime
 * deliver the event to this plugin at all?" Without it, a silently unsubscribed
 * listener and a gate that rejects everything look identical from the UI.
 * Throttled hard (5 min) so a long turn cannot cycle the buffer.
 */
const lastLiveness = new Map()
function noteLiveness(store, reason, extra) {
  const now = Date.now()
  const previous = lastLiveness.get(reason) || 0
  if (now - previous < 5 * 60 * 1000) return
  lastLiveness.set(reason, now)
  void store.logTrace({ at: new Date(now).toISOString(), ok: true, stage: 'listener', reason, ...(extra || {}) })
}

function looksLikeConclusion(text) {
  const s = String(text || '')
  return s.length >= 80 && /[。！？\n]/.test(s)
}

/** Tool-layer guard: reject content that is obviously not a user instruction. */
function looksMachineGeneratedForTool(text) {
  const s = String(text || '').trim()
  if (/^<system-reminder\b/i.test(s)) return true
  if (/^(background|subagent)\b.*\b(finished|completed|closing message)/i.test(s)) return true
  if (/^its closing message:/im.test(s)) return true
  if (/^\[?(model changed|memsearch)\]?/i.test(s)) return true
  return false
}

async function remindForIntent(agent, intent, userText, ctx, store) {
  const state = await store.ensure()
  if (!state.config.nudgesEnabled && intent.trigger !== 'explicit') return

  const candidate = buildSuggestion(intent, userText, state)
  if (!candidate) return

  const confirm = state.config.confirmOnNudge
  const layerHint = candidate.layer === 'rule' ? 'rule' : 'memory'
  const text = confirm
    ? `用户刚才的要求可能需要长期保存：「${candidate.text}」。请先询问用户是否保存为${candidate.layer === 'rule' ? '规则' : '记忆'}；确认后再调用 user_standards_save 工具（layer="${layerHint}"）。`
    : `用户刚才的要求可能需要长期保存：「${candidate.text}」。请调用 user_standards_save 工具（layer="${layerHint}"）保存，并简要告知用户。`

  try {
    agent.inject({
      id: `us-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: OUR_SOURCE },
    })
  } catch {
    // best-effort
  }
}

function buildSuggestion(intent, userText, state) {
  const text = normalizeText(scrubSecrets(stripRememberCue(userText)), LIMITS.statement)
  if (!text) return null
  if (intent.trigger === 'explicit') {
    const isRule = intent.intent === 'explicit-rule' || classifyIsRule(userText)
    return { text, layer: isRule ? 'rule' : (state.config.rememberDefault === 'rule' ? 'rule' : 'memory') }
  }
  if (intent.trigger === 'correction') {
    return { text, layer: 'memory' }
  }
  return null
}

function classifyIsRule(text) {
  return /写入配置|写进配置|写入规则|写进规则|加入规则|全局规则|以后都|从现在起|从今以后|永久|始终|一律|强制|always do|from now on|save (this )?as a rule/i.test(String(text || ''))
}

/** Drop the "记住：" style cue so the suggestion reads as a statement. */
function stripRememberCue(text) {
  return String(text || '')
    .replace(/^[\s\S]*?(?:请?记住|牢记|记得|remember(?:\s+that)?|keep in mind)\s*[：:]\s*/i, '')
    .replace(/^[\s\S]*?(?:请?记住|牢记|记得|remember(?:\s+that)?|keep in mind)[，,]\s*/i, '')
    .trim()
}

// ---- client actions --------------------------------------------------------

/**
 * Read the CURRENT title of a session id, for sessions that are still live.
 *
 * The title captured when the candidate was created is the durable snapshot, but
 * it is often empty at that moment: titles are folded from the session log, and
 * the provider that generates them may not have produced one yet when the turn
 * closes. Resolving again at projection time gives the settings page a real
 * title once the session has one, while a candidate whose session is already
 * closed keeps its snapshot.
 *
 * Optional on both hops: the plugin must keep working when `sessions` or
 * `sessionTitle` are absent. Never throws.
 */
function readTitleForSession(ctx, sessionId) {
  try {
    if (!sessionId) return null
    // `ctx.get` resolves without declaring a dependency, so the plugin still
    // activates on a runtime that has no session store.
    const sessions = ctx?.get?.('sessions')
    if (!sessions || typeof sessions.get !== 'function') return null
    const session = sessions.get(sessionId)
    if (!session) return null
    return readSessionTitle(ctx, { session })
  } catch {
    return null
  }
}

/**
 * Attach what the review card needs to render a decision: the statement, why
 * the judge proposed it, and — for update/supersede — the text it would replace
 * so the user can compare before confirming.
 */
function decorateCandidate(candidate, state, ctx) {
  const layer = candidate.layer === 'rule' ? 'rule' : 'memory'
  const pool = layer === 'rule' ? (state?.rules || []) : (state?.memories || [])
  const target = candidate.targetId ? pool.find((e) => e.id === candidate.targetId) : null
  return {
    ...candidate,
    // Snapshot first (it survives a closed session), live lookup second.
    sessionTitle: candidate.sessionTitle || readTitleForSession(ctx, candidate.sessionId) || null,
    layer,
    scope: candidate.scope === 'project' ? 'project' : 'user',
    // Pre-3.0.5 candidates carry no `projectPath`; resolving here keeps the
    // card's default in sync with what `applyCandidate` will store. The walk is
    // synchronous because this projection also runs inside a plain JSON route.
    resolvedProjectPath: candidate.projectPath
      || (candidate.cwd ? findProjectRootSync(candidate.cwd) : null),
    targetText: target?.text || null,
    targetTitle: target?.title || null,
    targetMissing: Boolean(candidate.targetId) && !target,
  }
}

async function handleClientAction({ body, store }) {
  const action = body?.action
  const layer = body?.layer === 'memory' ? 'memory' : 'rule'

  switch (action) {
    case 'add': {
      const text = normalizeText(scrubSecrets(body.text))
      if (!text) return { status: 'empty' }
      if (isOnlyRedacted(text)) return { status: 'secret-only' }
      const scope = body.scope === 'project' ? 'project' : 'user'
      // The settings page is global: project scope needs an explicit path.
      const projectPath = scope === 'project' ? normalizeText(body.projectPath, 500) : null
      if (scope === 'project' && !projectPath) return { status: 'no-project' }
      return layer === 'rule'
        ? store.saveRule(text, { scope, projectPath, category: body.category, source: 'settings' })
        : store.saveMemory(text, { scope, projectPath, kind: body.kind, source: 'settings' })
    }
    case 'update': {
      if (body.status) return store.mutate(() => ({ status: 'noop' }))
      return layer === 'rule'
        ? store.updateRule(body.id, body.text != null ? { text: body.text, title: body.title } : body.patch)
        : store.updateMemory(body.id, body.text != null ? { text: body.text, title: body.title } : body.patch)
    }
    case 'remove':
      return layer === 'rule' ? store.removeRule(body.id) : store.removeMemory(body.id)
    case 'archive':
      return store.archive(layer, body.id)
    case 'restore':
      return layer === 'rule'
        ? store.updateRule(body.id, { status: 'active' })
        : store.updateMemory(body.id, { status: 'active' })
    case 'promote':
      return store.promote(layer, body.id, body.targetLayer)
    case 'split':
      return store.split(layer, body.id, body.texts)
    case 'supersede':
      return store.supersede(layer, body.id, body.successorId)
    case 'config':
      return store.updateConfig(body.patch)
    case 'approve': {
      const scope = body.scope === 'project' ? 'project' : body.scope === 'user' ? 'user' : undefined
      return store.applyCandidate(body.id, {
        text: body.text,
        layer: body.layer,
        scope,
        projectPath: body.projectPath,
      })
    }
    case 'reject':
      return store.resolveCandidate(body.id, 'rejected')
    case 'recall': {
      const state = await store.ensure()
      const cwd = normalizeText(body.cwd, 500)
      const root = cwd ? await findProjectRoot(cwd) : null
      const picks = [
        ...rank(body.query || '', store.visibleTo(state, 'rule', root), { limit: 6 }).map((e) => ({ ...e, layer: 'rule' })),
        ...rank(body.query || '', store.visibleTo(state, 'memory', root), { limit: 6 }).map((e) => ({ ...e, layer: 'memory' })),
      ]
      return { status: 'ok', entries: picks }
    }
    default:
      return { status: 'unknown-action' }
  }
}

/** Exported for tests: the shipped default state shape. */
export const DEFAULT_STATE = defaultState
