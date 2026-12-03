/**
 * Offline evaluation set.
 *
 * Data only — `tests/eval.test.mjs` runs it. Keeping the cases in one file makes
 * it easy to add a regression case every time the plugin misfires in real use,
 * which is exactly how the v2 failures below were found.
 *
 * A case declares:
 *   kind      'positive' | 'negative' | 'correction' | 'pitfall' | 'subagent'
 *   session   what the runtime would report for the session header
 *   message   the raw inbox message (source/blocks as the runtime delivers it)
 *   expect    { admitted, trigger, reason? }
 *
 * The `expect` block covers the DETERMINISTIC half of the pipeline (Stage 0
 * purification + Stage 1 gating), which is what can be asserted without a model.
 * `tests/eval.test.mjs` can additionally run the semantic half against a live
 * model when DSH_EVAL_LIVE=1.
 */

const userMessage = (text) => ({
  id: `m-${Math.random().toString(36).slice(2, 8)}`,
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})

export const CASES = [
  // ---------------------------------------------------------------- positives
  {
    id: 'pos-explicit-rule',
    kind: 'positive',
    note: '显式要求写入规则的措辞必须 1.0 置信度命中 explicit，并判定 rule/user。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('以后所有回复都用中文，这条写入配置。'),
    expect: { admitted: true, trigger: 'explicit', reason: 'explicit-rule' },
  },
  {
    id: 'pos-explicit-remember',
    kind: 'positive',
    note: '“记住”默认落到 memory，而不是 rule。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('记住：我这个项目用 pnpm，不要用 npm。'),
    expect: { admitted: true, trigger: 'explicit', reason: 'explicit-remember' },
  },
  {
    id: 'pos-english-rule',
    kind: 'positive',
    note: '英文措辞同样要命中，不能只认中文。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('From now on always use tabs for indentation.'),
    expect: { admitted: true, trigger: 'explicit', reason: 'explicit-rule' },
  },

  // ---------------------------------------------------------------- corrections
  {
    id: 'correction-zh',
    kind: 'correction',
    note: '纠偏是最高价值的沉淀信号：用户说“不对/应该是”时必然要经过评判。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('不对，不是这个意思，注释里不要写没核实过的源码细节。'),
    expect: { admitted: true, trigger: 'correction', reason: 'correction' },
  },
  {
    id: 'correction-en',
    kind: 'correction',
    note: '英文纠偏同样命中。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage("No, that's not what I said. Use the existing helper instead."),
    expect: { admitted: true, trigger: 'correction', reason: 'correction' },
  },

  // ---------------------------------------------------------------- pitfalls
  {
    id: 'pitfall-decision-closure',
    kind: 'pitfall',
    note: '真实排坑结论：双方都有实质内容，应触发 decision_closure 让评判器看一眼。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('这个截图脚本为什么不工作？排查一下根因。'),
    assistant: '根因是沙箱拦住了 crashpad 的崩溃上报进程，导致 Chrome 在 headless 下自终止。',
    toolCalls: 3,
    expect: { admitted: true, trigger: 'decision_closure' },
  },
  {
    id: 'pitfall-short-dense',
    kind: 'pitfall',
    note: '短但密集的结论不能因为“总字数不够”被拒 —— v2 的 120 字阈值 bug。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('根因是 modlens 只认 png/jpeg，不认 svg，所以要先转图。'),
    assistant: '结论：先用 PowerPoint COM 把 svg 导出 png，再交给 modlens 读，先修这一步。',
    toolCalls: 0,
    expect: { admitted: true, trigger: 'decision_closure' },
  },

  // -------------------------------------------------------- negatives: one-off
  {
    id: 'neg-one-off-task',
    kind: 'negative',
    note: '一次性任务细节绝不能沉淀。这是 v2 污染观测的主要原因。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('请帮我分析这 6 个章节，然后逐段翻译。'),
    assistant: '好的，第 1 章讲的是……',
    toolCalls: 1,
    expect: { admitted: true, trigger: null },
  },
  {
    id: 'neg-small-talk',
    kind: 'negative',
    note: '寒暄不应触发任何评判。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('好的，谢谢。'),
    expect: { admitted: true, trigger: null },
  },
  {
    id: 'neg-question-only',
    kind: 'negative',
    note: '纯提问、没有结论的轮次不评估。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('这个参数是什么意思？'),
    assistant: '它控制超时时间。',
    toolCalls: 0,
    expect: { admitted: true, trigger: null },
  },

  // ------------------------------------------------------- negatives: subagent
  {
    id: 'subagent-session',
    kind: 'subagent',
    note: '子代理会话整体丢弃 —— 用 header.origin 判定，而不是猜正文。',
    session: { header: { cwd: 'C:/proj/a', origin: 'subagent' } },
    message: userMessage('以后所有回复都用中文，这条写入配置。'),
    expect: { admitted: false, reason: 'subagent-session' },
  },
  {
    id: 'subagent-depth',
    kind: 'subagent',
    note: 'delegationDepth > 0 同样是子代理。',
    session: { header: { cwd: 'C:/proj/a', delegationDepth: 2 } },
    message: userMessage('以后所有回复都用中文，这条写入配置。'),
    expect: { admitted: false, reason: 'delegation-depth' },
  },
  {
    id: 'subagent-report-text',
    kind: 'subagent',
    note: '真实的子代理收尾汇报文本 —— 曾经被存成全局规则 rule-mx01aa8a-t500dx3。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage(`Background subagent tools-check finished and will do no further work unless you send it more.
Its closing message:
## 1. 数量与名字
工具列表里以 langgraph_collab_ 开头的工具一共 2 个：`),
    expect: { admitted: false, reason: 'machine-generated' },
  },
  {
    id: 'model-change-notice',
    kind: 'subagent',
    note: '模型切换通知是系统消息，不是用户的话。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('[model changed: assistant turns above this point were generated by another model]'),
    expect: { admitted: false, reason: 'machine-generated' },
  },
  {
    id: 'system-reminder',
    kind: 'subagent',
    note: '注入的 system-reminder 不是用户输入。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('<system-reminder>The available skill catalog changed.</system-reminder>'),
    expect: { admitted: false, reason: 'machine-generated' },
  },
  {
    id: 'tool-source',
    kind: 'subagent',
    note: '工具结果不是用户输入（source.kind 直接判定）。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: { id: 'x', role: 'user', source: { kind: 'tool' }, content: [{ type: 'text', text: '以后都这样' }] },
    expect: { admitted: false, reason: 'source:tool' },
  },
  {
    id: 'instructions-form',
    kind: 'subagent',
    note: 'AGENTS.md 的注入形式（instructions）不是用户手打的。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: {
      id: 'x', role: 'user', source: { kind: 'user', form: 'instructions' },
      content: [{ type: 'text', text: '以后都这样' }],
    },
    expect: { admitted: false, reason: 'form:instructions' },
  },

  // ------------------------------------------------------------- secrets
  {
    id: 'secret-only',
    kind: 'negative',
    note: '只有密钥的内容必须被拦截，且要能识别“清洗后什么都不剩”。',
    session: { header: { cwd: 'C:/proj/a' } },
    message: userMessage('记住：我的 key 是 sk-abcdefghijklmnopqrstuvwxyz'),
    expect: { admitted: true, trigger: 'explicit', reason: 'explicit-remember', secretOnly: false },
  },
]

/** Cases plus their expected deterministic verdict, for the runner. */
export function byKind(kind) {
  return CASES.filter((c) => c.kind === kind)
}

export const KINDS = ['positive', 'correction', 'pitfall', 'negative', 'subagent']
