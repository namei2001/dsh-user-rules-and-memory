/**
 * Stage 0 (purification) + Stage 1 (wide-recall gating).
 *
 * v2 guessed "is this a system notice?" with regex blacklists and listened to
 * every inbox insert, so a subagent's 2000-character closing report could be
 * saved as a global rule. Purification now trusts the runtime's own labels:
 * the session header (origin / delegationDepth) and the message source kind.
 *
 * Stage 1 is deliberately WIDE: it only decides whether a turn is worth the
 * async judge's attention. It is cheap, synchronous and has no side effects.
 *
 * Pure functions only — no I/O.
 */

// Explicit instruction to persist something. Strong: skip the judge's doubt.
export const EXPLICIT_RULE_RE = /写入配置|写进配置|写入规则|写进规则|加入规则|加进规则|写进习惯|全局规则|项目规则|以后都|从现在开始|从现在起|从今以后|从此以后|永久(记住|生效)|始终(遵守|使用|保持)|一律|强制(要求|执行|使用)|always\s+(do|use|respond)|from now on|save (this )?as a rule/i

// "remember" without a rule keyword → memory by default.
export const EXPLICIT_REMEMBER_RE = /记住|牢记|记得|别忘|别忘了|帮我记|记一下|记下来|remember (this|that)|keep in mind|take a note/i

export const CORRECTION_RE = /不对|不是这样|不是这个意思|应该是|改成|换个|别再|不要再|别这样|又错|错了|我说过|我提过|上次说|重复(了|出现)|你又|again|instead|actually|no[, ]|don['’]t|i (said|told)|not what i/i

// Words that make a turn look like substantive work rather than small talk.
const SUBSTANTIVE_RE = /排查|定位|根因|报错|异常|失败|崩溃|超时|修复|修复了|方案|架构|设计|决定|结论|取舍|权衡|踩坑|坑|坑点|注意|原因|因为|所以|验证|复现|回归|重构|优化|debug|root cause|because|therefore|decided|tradeoff|pitfall|gotcha|workaround|fix(ed)?|broke|regress/i

/** Strip characters that should never travel to a model or a file. */
export function scrubSecrets(text) {
  let s = String(text || '')
  // Provider-style keys and bearer tokens.
  s = s.replace(/\b(sk|pk|rk|api|key|token|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/gi, '[redacted]')
  s = s.replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [redacted]')
  s = s.replace(/\beyJ[A-Za-z0-9._-]{10,}\b/g, '[redacted-jwt]')
  // Long opaque blobs.
  s = s.replace(/\b[A-Fa-f0-9]{40,}\b/g, '[redacted-hash]')
  s = s.replace(/\b[A-Za-z0-9+/]{60,}={0,2}\b/g, '[redacted-blob]')
  // Common assignment shapes.
  s = s.replace(/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*\S+/gi, '$1=[redacted]')
  return s
}

/** True when scrubbing left nothing but redaction placeholders. */
export function isOnlyRedacted(text) {
  const stripped = String(text || '')
    // An assignment whose value was redacted leaves only the key behind, so
    // drop the key too: "password=[redacted]" is still a secret-only note.
    .replace(/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*/gi, '')
    .replace(/\[redacted(-jwt|-hash|-blob)?\]/gi, '')
    .replace(/Bearer\s*/gi, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
  return stripped.length === 0
}

/**
 * Is this text obviously NOT something a user asked to remember?
 * Replaces v2's brittle blacklist; it now only catches content that proves it
 * is machine-generated, after the authoritative source-kind filter has run.
 */
export function looksMachineGenerated(text) {
  const s = String(text || '').trim()
  if (!s) return true
  if (/^<system-reminder\b/i.test(s)) return true
  if (/^<[a-z-]+[\s>]/i.test(s) && /<\/[a-z-]+>$/i.test(s)) return true
  if (/^(background (job|subagent|task)\b)/i.test(s)) return true
  if (/^background subagent\b/i.test(s)) return true
  if (/^(agent|subagent)\s+\S+\s+(finished|completed|sent a message)/i.test(s)) return true
  if (/^its closing message:/im.test(s)) return true
  if (/^\[?(memsearch|model changed)\]?/i.test(s)) return true
  if (/^\[model changed:/i.test(s)) return true
  return false
}

/**
 * Stage 0: may this message be observed at all?
 * @param {{session?:object, message?:object}} input
 * @returns {{ok:boolean, reason?:string}}
 */
export function admitMessage({ session, message } = {}) {
  const header = session?.header || {}

  // The runtime labels subagent sessions authoritatively.
  if (header.origin === 'subagent') return { ok: false, reason: 'subagent-session' }
  if (Number(header.delegationDepth) > 0) return { ok: false, reason: 'delegation-depth' }

  const sourceKind = message?.source?.kind
  if (sourceKind !== 'user') return { ok: false, reason: `source:${sourceKind || 'none'}` }
  // Baseline instruction files and other synthetic user-role input are not the human.
  const form = message?.source?.form
  if (form && form !== 'chat' && form !== 'message') return { ok: false, reason: `form:${form}` }
  if (message?.source?.baseline) return { ok: false, reason: 'baseline' }

  const text = messageText(message)
  if (!text) return { ok: false, reason: 'empty' }
  if (looksMachineGenerated(text)) return { ok: false, reason: 'machine-generated' }

  return { ok: true }
}

/** Concatenate the text blocks of a message. */
export function messageText(message) {
  try {
    const blocks = message?.content
    if (typeof blocks === 'string') return blocks
    if (!Array.isArray(blocks)) return ''
    return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text).join('\n').trim()
  } catch {
    return ''
  }
}

/**
 * Pick the human's message out of a step's message list.
 *
 * A step's messages do not necessarily start with the human's line: injected
 * reminders, queued follow-ups and tool results can appear before it. Taking
 * index 0 filed a reminder as "what the user asked" — the last admissible
 * message is the one the user actually just typed.
 *
 * A message can also PASS the source gate while carrying no text at all (an
 * empty steer, an attachment-only note). Picking it blanked the capture and
 * silently pushed the whole turn onto the weaker `summarizeTurn` fallback, so
 * admission here additionally requires real text. This does not loosen Stage 0:
 * every candidate still has to clear `admitMessage`.
 *
 * @param {{session?: object, messages?: unknown[]}} input
 * @returns {unknown|null}
 */
export function pickUserMessage({ session, messages } = {}) {
  const list = Array.isArray(messages) ? messages : []
  let picked = null
  for (const message of list) {
    if (!admitMessage({ session, message }).ok) continue
    if (!messageText(message).trim()) continue
    picked = message
  }
  return picked
}

/**
 * Stage 1: which trigger (if any) makes this turn worth judging?
 * @returns {null | 'explicit-rule' | 'explicit-remember' | 'correction' | 'decision_closure'}
 */
export function classifyIntent(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  if (EXPLICIT_RULE_RE.test(s)) return 'explicit-rule'
  if (EXPLICIT_REMEMBER_RE.test(s)) return 'explicit-remember'
  if (CORRECTION_RE.test(s)) return 'correction'
  return null
}

/**
 * Does this turn look substantive enough to have produced a durable lesson?
 * Used only for the decision-closure trigger, and only to decide whether to
 * spend one judge call — the judge still decides worthiness.
 *
 * Deliberately keyword-driven rather than length-driven: a dense two-line
 * conclusion ("根因是 X，所以先修 Y") is exactly the kind of lesson worth
 * keeping, and a length floor silently rejected those.
 */
export function looksSubstantive(text) {
  const s = String(text || '').trim()
  return s.length >= 12 && SUBSTANTIVE_RE.test(s)
}

/**
 * Stage 1 decision.
 * @param {{userText:string, assistantText?:string, toolCalls?:number, explicit?:boolean}} turn
 * @returns {{trigger:null|'explicit'|'correction'|'decision_closure', confidenceInTrigger:number}}
 */
export function gateTurn(turn = {}) {
  const userText = String(turn.userText || '')
  const assistantText = String(turn.assistantText || '')
  const toolCalls = Number(turn.toolCalls) || 0

  const intent = classifyIntent(userText)
  if (intent === 'explicit-rule' || intent === 'explicit-remember') {
    return { trigger: 'explicit', intent, confidenceInTrigger: 1 }
  }
  if (intent === 'correction') {
    return { trigger: 'correction', intent, confidenceInTrigger: 0.8 }
  }

  // Decision closure: real work happened and both sides contributed substance.
  // "Substantive" is judged by vocabulary, not by length — see looksSubstantive.
  const worked = toolCalls >= 2 || looksSubstantive(userText)
  const concluded = looksSubstantive(assistantText)
  if (worked && concluded) {
    return { trigger: 'decision_closure', confidenceInTrigger: 0.45 }
  }

  return { trigger: null, confidenceInTrigger: 0 }
}

/**
 * Build the compact transcript handed to the judge (~1500 tokens max).
 * Keeps the user's own words and the assistant's conclusions, drops tool noise.
 */
export function buildJudgeContext(turn = {}, budget = 6000) {
  const userText = scrubSecrets(String(turn.userText || '')).trim()
  const assistantText = scrubSecrets(String(turn.assistantText || '')).trim()

  const userPart = userText.length > budget * 0.4
    ? `${userText.slice(0, Math.floor(budget * 0.4))}\n…`
    : userText
  const remain = Math.max(400, budget - userPart.length - 200)
  const assistantPart = assistantText.length > remain
    // The END of a long answer usually carries the conclusion.
    ? `…\n${assistantText.slice(-remain)}`
    : assistantText

  return [
    '<turn>',
    `用户 / User:\n${userPart || '(none)'}`,
    '',
    `助手 / Assistant:\n${assistantPart || '(none)'}`,
    '</turn>',
  ].join('\n')
}
