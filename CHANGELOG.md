# Changelog

All notable changes to this bundle are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project does not yet follow Semantic Versioning strictly; `3.0.0` marks the
purified-capture + semantic-judge + review-gate architecture change.

## How to read this file

The 3.x line was built as a **closed loop per release**, not as one large drop.
`3.0.0` shipped the architecture; `3.0.1`–`3.0.6` each closed exactly one defect
that real use exposed. Every entry below therefore names three things rather than
listing features: the **symptom** that was observed, the **root cause** found in
the source, and the **narrowest fix** that removed it — plus the test that now
fails if the defect returns. Where a fix was tempting but wrong (widening the
Stage 0 gate to capture more turns, adding a second write path for convenience),
the entry says what was deliberately *not* done.

## [Unreleased]

### Fixed
- **CI's `validate` job never ran a single test.** The step was
  `node --test tests/`, and a bare directory is not a test *filter* — the runner
  treats it as one file to load, so the CJS loader died with `MODULE_NOT_FOUND`
  before any test body executed (`tests 1, pass 0, fail 1`, exit 1). No product
  code was involved: the same tree passes 154/154, which is why every local
  single-file run was green while CI stayed red.
- **Then the replacement command only worked in some shells.** `node --test
  tests/*.test.mjs` depends on the *caller's* shell to expand the glob: bash does,
  `cmd.exe` does not (it reports `Could not find 'tests/card-display.test.mjs'`).
  Fixing CI by relying on a shell is borrowing against the next image change.
  Tests now run through `scripts/run-tests.mjs`, which discovers
  `tests/**/*.test.mjs` with `fs`, executes them in one process via the
  `node:test` runtime API, and **exits 1 when it finds zero tests** — that last
  point matters because plain `node --test` with no arguments discovers files
  itself but also exits 0 on an empty run, where "nothing ran" and "everything
  passed" are the same colour. `package.json`'s `test` script and the CI step both
  call it. `isolation: 'none'` keeps it in one process: the child-per-file
  launcher cannot start in restricted sandboxes, and the tests already isolate
  themselves with per-test `mkdtemp` homes.
- **`capture.test.mjs` flaked because it waited for the wrong thing.** The test
  polled until the `trace` array "stopped growing", on the assumption that a
  stable length meant the stage had finished. It had not: the stage writes a
  liveness beat (`turn-stopping-hit`) and only later, after several `await`s,
  writes the actual verdict, so the length plateaus at exactly 1 *between* those
  two writes and the poll returned one row too early — `AssertionError: the
  capture correctly stayed empty (trace: turn-stopping-hit)`, roughly one run in
  twenty. The first fix attempt (replacing a fixed 120 ms sleep with that
  growth check) had made the failure *rarer and more confusing* rather than
  removing it. The test now waits for a specific fact — a `skipped` row, a
  candidate, or a `judgeLog` entry, which are the stage's three terminal
  outcomes — instead of inferring completion from a side effect. Verified with
  60 consecutive runs of the file and 12 consecutive full-suite runs.
- **`card-display.test.mjs` read the host's language instead of pinning one.**
  The assertions quote Chinese copy, but `detectLang` (client.js:285) asks the
  locale service first and falls back to `navigator.language`. The test supplied
  neither, so on a Chinese workstation it found `zh-CN` and on the stock Linux
  runner it found `en-US` — the English dictionary rendered, and four assertions
  failed while reporting a bug that did not exist. The shim now answers
  `get('locale')` with `{ active: 'zh' }`. Note where it had to go: the plugin
  wraps every slot component as `(props) => h(Component, { ...props, ctx })`
  (client.js:1183), so a locale passed through the component props is discarded
  and the pin only takes effect on the `ctx` given to `apply`. Verified by
  forcing `navigator.language = 'en-US'` (4 failures before, 5/5 after) rather
  than by trusting one green local run.

## [3.0.6] — 2026-12-04

Tightens the review card: the source line is readable, the title is resolved live
when the snapshot is empty, and repeated rows are gone.

### Fixed
- **The id fallback rendered as "未命名会话 (session-)".** `sessionId` is
  `session-<uuid>`, so `String(id).slice(0, 8)` returned the *prefix*, not the
  uuid: the label named nothing at all. The prefix is stripped first and the first
  uuid group is shown (`未命名会话 (c53280bb)`), and a candidate with neither title
  nor id now renders no source line instead of an empty one.
- **Titles captured as empty stayed empty forever.** A candidate's title is
  snapshotted at creation, but titles are folded from the session log and the
  generator may not have produced one yet when the turn closes — the live
  candidates were all `sessionTitle: null` for exactly that reason. The projection
  now re-reads the title through `readTitleForSession()` (live `sessions.get(id)` →
  `sessionTitle.get()`), falling back to the snapshot, so an open conversation's
  card shows the real title as soon as one exists.

### Changed
- **The card states each fact once.** The header no longer repeats the layer and
  scope as pills — both are editable in the select row below, and the pills went
  stale as soon as the user switched a select. The header keeps the title, the
  confidence, and a replacement marker labelled by intent ("更新已有" /
  "替换旧条目") instead of printing the raw `action` enum.
- **One path line instead of two.** The chosen project was echoed a second time as
  `<label>: <name>` beside its own select, and a project-scoped card also printed
  the working directory next to the project root — the same string in the common
  case. A project candidate now shows `所属项目` only; a user candidate shows
  `工作目录` only; the blocking `projectRequired` hint still appears when no root is
  chosen.

### Added
- `tests/card-display.test.mjs` grew to 5 tests: the id fallback carries real
  entropy and never renders a bare `session-`, a candidate without id or title
  renders no source line, the layer/scope are named exactly once, and no echo of
  the selected project survives.

## [3.0.5] — 2026-12-04

Fixes the review card's "source session", which displayed a filesystem path, and
binds a project-scoped candidate to the *resolved* project root.

### Fixed
- **"来源会话" showed a working directory.** `CandidateCard` rendered
  `${t.pendingFrom}: ${candidate.cwd}`, so the footer promised a conversation and
  delivered `C:\...\default-workspace` or `D:\DSH-LG`. The candidate record never
  stored a title at all, so nothing else could have been displayed. Candidates now
  snapshot the title at creation time (`readSessionTitle()` reads the optional
  `sessionTitle` service through `ctx.get('sessionTitle')` — an optional service,
  not an injected dependency, so the plugin still activates without it), and the
  card shows the title, falling back to a shortened session id labelled
  "未命名会话" for older candidates. The working directory and the project path are
  rendered on their own labelled lines instead of impersonating a session.
- **A project candidate could be filed under a non-project directory.** The card
  defaulted its project path to `candidate.projectPath || candidate.cwd` (the
  first never existed), and `applyCandidate()` fell back to
  `path.resolve(overrides.projectPath || candidate.cwd || '')`. A cwd that is not
  a repository root — this workspace has no `.git` — produced an entry whose
  `projectPath` never satisfies `samePath()` in `renderManagedBlock()` or
  `visibleTo()`, so the rule was stored but never injected. New
  `resolveProjectPath()` walks up through the existing `findProjectRoot()` for
  both `saveRule()`/`saveMemory()` and `applyCandidate(`, and the candidate now
  carries a resolved `projectPath` plus a `resolvedProjectPath` in the projection
  so the picker offers the root, never a nested cwd.
- **`publicState().projects` offered candidate cwds as project roots.** The picker
  now unions `candidates.map(c => c.projectPath)`, so only real roots appear.

### Added
- `tests/candidate-context.test.mjs` (12 tests) covering the title snapshot, the
  `LIMITS.sessionTitle` clamp, pre-3.0.5 migration, project-root resolution from a
  nested cwd, and the approval write path.
- `tests/card-display.test.mjs` (3 tests) renders the real `client.js` through a
  small React shim and asserts on the text a user reads — that the source line is
  a title, that an untitled candidate falls back to a short id, and that the
  project line names the resolved root.
- `tests/isolation.test.mjs` gained a projection test for `sessionTitle` and
  `resolvedProjectPath`.

## [3.0.4] — 2026-12-04

Fixes the cross-session review card: a candidate filed in one conversation's
project showed up inside a different project's conversation.

### Fixed
- **A card belonged to whoever ran last, not to the conversation it sat in.**
  The Host resolved "the current session" from `activeSessions`, a single global
  slot that `noteActiveSession()` overwrites on every `agent/pre-step` of *any*
  session. Every open conversation therefore queried the session that most
  recently ran a step. The card now names its own conversation, and the session
  id comes from the slot's standard props: `conversation.chat.turnTail` is
  `scope: 'session'`, so its props include `sessionId` (`SessionStandardProps` in
  `@deepseek-ai/dsh-client-ui-session`). `TurnTailOwnerProps` itself carries only
  `{turn, seq, openFile}` — which is why the plugin had missed the id entirely.
- **A candidate with no session matched every session.** `pendingCandidates()`
  and the Host projection both read `(!sessionId || !c.sessionId || c.sessionId ===
  sessionId)`. That made an orphan candidate (filed when an agent had no session
  id) visible in every project forever, and made a query with no session id
  return the whole backlog. Both now match strictly, and an unknown session
  yields nothing — a card fails closed rather than showing a wrong suggestion.
- **The card and the settings page now read different fields.** The settings page
  is the all-sessions view and reads `pendingAll`; the card reads the strictly
  scoped `pendingCandidates`. Previously both read the loose list, so fixing one
  would have emptied the other.
- **One poll served every conversation.** The turn-tail poll was a single
  module-level cache keyed by nothing, so two open conversations rendered cards
  from the same snapshot. The cache is now keyed by session id: one interval per
  session, serving all of that session's mounted turns and stopping when its last
  one unmounts. Writes from the card also pin `sessionId`, so the projection it
  gets back stays scoped to itself.

### Added
- `tests/isolation.test.mjs` — five integration tests that drive the real
  `apply()` and call the HTTP bridge the way the card does: own-session only,
  orphan candidates unreachable, `?all=1` still reaches everything, an unknown
  session sees nothing, and switching sessions switches the card.

## [3.0.3] — 2026-12-03

Fixes the `user-text-fallback` that survived 3.0.2, and closes the lifecycle hole
that let a capture outlive its turn.

### Fixed
- **Capture read the wrong message list.** `agent/pre-step` looks like the natural
  place to read the human's words, but its `messages` are the batch *claimed from
  the inbox for one step*. The runtime claims only the queued turn message on a
  turn's **first** step (`dsh-agent-loop/src/inbox.ts` `claim()`), so every later
  step arrives with an empty batch and the capture found nothing — after which
  Stage 2 fell back to `summarizeTurn(session.deriveMessages())`, i.e. the whole
  session history, which can hand the judge a stale or unrelated user line. The
  capture now subscribes to `agent/inbox/claimed` (`{agent, message, turn}`,
  emitted before the claiming step is dispatched), which carries the same content
  *plus* the turn number the stop boundary reports. `agent/pre-step` stays as a
  backup and can no longer downgrade a claim that already belongs to the same turn.
- **A capture could leak into the next turn.** `turnBuffers.delete()` sat after the
  awaits of the detached Stage 2 block, but `agent/turn-stopping` is skipped when
  the inbox still holds next-step input and never fires for an aborted turn. The
  buffer is now read *and* deleted synchronously at listener entry, and a capture
  whose `turn` differs from the closing turn is discarded rather than reused.
- **A blank admitted message could win the capture.** `pickUserMessage` now also
  skips a message whose text is empty/whitespace, so a cleared steer or an
  attachment-only note cannot set the capture to `''` and force the fallback.
  This does not loosen Stage 0 — every candidate still clears `admitMessage`.

### Added
- Trace reason `claimed-hit` (`stage: 'listener'`, throttled to once per 5
  minutes) so a live profile can distinguish "the capture event never arrived"
  from "it arrived and the gate refused it".
- `stage: 'capture'` now records the empty batch too (`batch: 'empty' | 'rejected'`,
  plus `step`/`turn`), but only when the turn has no capture yet — an ordinary
  continuation step no longer buries the one case that matters.
- `tests/capture.test.mjs` — four integration tests over the real `apply()` that
  drive the inbox claim, the pre-step waterfall and the stop boundary together:
  a claim is captured without the fallback, a continuation step cannot erase it,
  a dropped stop boundary cannot leak it into the next turn, and a subagent claim
  is still refused.

## [3.0.2] — 2026-12-03

Real-machine acceptance round: long-entry splitting, and a diagnostic for the
turn whose user text the pre-step capture misses.

### Added
- **Splitting a long entry** (`store.split()` + the `split` bridge action +
  a per-row 拆分/Split editor). A long rule is not a style problem: the whole
  managed block is injected into every turn, so a 1.7 KB paragraph is paid on
  every request. Splitting archives the source, creates one active entry per
  piece with a `supersedes` back-pointer and `source: 'split'`, inherits scope,
  tags, category/kind, skips pieces that duplicate an existing active statement,
  and rewrites `AGENTS.md` only for rules. The editor separates pieces on a line
  containing only `---` rather than a blank line, because these entries are prose
  with blank lines inside them.
- `stage: 'capture'` trace reason `pre-step-no-user-message`, recording the
  message count, session origin/depth and the first three messages' source
  metadata — so a `user-text-fallback` can be attributed either to the Stage 0
  gate rejecting the human's line or to the line not being in that step's list.

## [3.0.1] — 2026-12-03

Fixes found during real-machine closed-loop testing of 3.0.0.

### Added
- **Skip diagnostics** (`state.trace`): every early exit of the Stage 2 chain now
  records why it stopped — `judge-disabled`, `no-user-text`,
  `user-text-fallback`, `no-trigger`, `trivial-turn`, `no-cwd`, `judge-busy`,
  `stage2-threw`. Without this, "no candidate appeared" was indistinguishable
  between disabled, never-triggered and model-failed. Kept in a bucket separate
  from `judgeLog` so routine skips cannot cycle real judgements out of their
  40-entry window, and de-duplicated per reason within 60s.
- `searchPlaceholder`, `statusFilter`, `filters.*`, `noMatch`, `clearSearch`
  strings in both locales.

### Changed
- The settings page gained a **search box and a status filter**
  (生效中/已失效/全部) over rules and memories; the tab captions count the rows
  the filter would actually render, and the empty state distinguishes "nothing
  stored yet" from "nothing matches".
- `publicState()` exposes `trace` alongside `judgeLog`.
- **Listener liveness markers** in `trace` (`stage: 'listener'`): `pre-step-hit`
  and `turn-stopping-hit`, throttled to once per 5 minutes per reason. They answer
  a question the skip reasons cannot — "did the runtime deliver this event to the
  plugin at all?" Without them an unsubscribed listener and a gate that rejects
  everything look identical from the UI.

### Fixed
- **The in-chat review card froze on its first candidate**: `local || shared`
  let a snapshot cached by the card's own write outlive every later poll, so new
  candidates never surfaced. It is now `shared || local`.
- **The card did not refresh on mount**: the shared 10s poll only started when
  no timer existed, so a card mounted by a new turn showed the previous turn's
  snapshot. Subscribing now refreshes immediately.
- **The judge was told every existing entry was a memory**: the prompt builder
  read a `__layer` field nothing ever set, so rules were presented as memories
  and the judge was biased against superseding one. Entries are now labelled with
  their real layer.
- **The pre-step capture could file a reminder as the user's words**: the
  listener inspected only `messages[0]`. It now takes the last message that
  passes the Stage 0 gate.
- **Recall lost its layer**: the tool guessed from id membership and the HTTP
  action dropped the field entirely, so the UI could not tell a rule from a
  memory. Both paths now label every entry.
- **State writes could be lost when two processes shared `$DSH_HOME`.** The
  atomic write used a fixed `${statePath}.tmp`, so a second writer could rename
  that temp file out from under the first: in real use this surfaced as
  `ENOENT: ... rename 'user-standards.json.tmp'`, recorded in the new `trace`
  bucket as `stage2-threw`. The temp name is now unique per process and write,
  the rename is retried on `EPERM`/`EACCES`/`EBUSY` (the Windows failure mode
  when another process holds the target open), and a direct write is the last
  resort — losing a write is worse than briefly losing atomicity. Covered by a
  regression test that runs two stores against one home.

## [3.0.0] — 2026-12-03

### Added
- **Stage 0 purification** (`src/gate.js`): only top-level human turns are
  considered. Rejects `session.header.origin === 'subagent'`,
  `delegationDepth > 0`, any `source.kind !== 'user'`, non-chat `source.form`
  (instructions/catalog/snapshot/notice/recall), baseline messages, and
  machine-generated text — by source metadata, not by regex blacklists. Secrets
  (`sk-`, `Bearer`, JWTs, long hex/base64 blobs, `password=…`) are scrubbed before
  anything is stored, and log-only secrets are refused outright.
- **Stage 2 semantic judge** (`src/judge.js`): after a turn closes, the trimmed
  turn context plus the already-related rules/memories go to `ctx.llm`, which
  returns a structured verdict — worth keeping or not, action
  `create`/`update`/`supersede`/`skip`, target id, layer, scope, title,
  statement, tags, confidence, rationale. Nothing is written to the store by the
  judge; the verdict only files a **candidate**. Runs from
  `agent.runMaintenance()` so it never blocks or wakes a turn, and degrades to a
  logged skip on any failure.
- **Judge model strategy**: defaults to scheme A (the session's own model at the
  lowest reasoning effort with a capped output); `judgeProvider`/`judgeModel`
  configure an optional dedicated model (scheme B). Empty or blank values fall
  back to A, so an unconfigured dedicated model never stalls the pipeline.
- **Candidate lifecycle** (`version: 3` state): `status` transitions
  `pending` → `applied`/`rejected`, per-session inbox, backlog cap, and the judge
  log shipping the last 40 verdicts for debugging.
- **Lifecycle + association fields** on rules and memories: `status`
  (`active`|`superseded`|`archived`), `supersedes`, `title`, `tags`, `entities`,
  `hits`, `lastRecallAt`, `source`, `evidence`.
- **Recall engine** (`src/recall.js`): CJK bigram + Latin word tokenization with
  weighted fields (title > tags/entities > statement), coverage scoring,
  recency and usage boosts. Inactive entries are excluded unless asked for.
- **Review gate UI**: a third "Pending" tab plus an in-chat review card showing
  the rationale, the editable distilled statement, layer/scope switching, a
  project picker, and a red/green before/after comparison when the candidate
  would supersede or update an existing entry.
- `user_standards_review` tool, `/habit-review` command, and archive/promote/
  supersede actions on the HTTP bridge.
- Unit tests (`tests/`) and an offline eval set covering positives, corrections,
  pitfall lessons, one-off-task negatives, and subagent negatives.

### Changed
- `AGENTS.md` projection now writes **only `status === 'active'` rules**, and
  re-renders a file only when its rule signature actually changed — memory
  writes no longer touch any `AGENTS.md`.
- The memory index injected per agent is a list of **titles only**; long text is
  never pasted into the prompt and is fetched with `user_standards_recall`.
- Duplicate detection compares a normalized statement key instead of a 120-char
  prefix, so whitespace and trailing punctuation no longer create twins.
- Both HTTP routes now return the same enriched projection (decorated
  candidates, active session, project list), so a Client action cannot blank the
  review list it was used from.
- The settings page now reviews **all sessions** (`?all=1`) while the in-chat
  card stays session-scoped, and it refreshes itself every 15s and on window
  focus. Archived entries can be restored, deleting asks for confirmation, and
  the judge panel gained a `judgeSkipTrivialTurns` toggle. A half-typed config
  draft is no longer overwritten by an unrelated write, and every action maps
  its result status to a truthful message instead of assuming success.

### Fixed
- **Cross-project bleed**: the `AGENTS.md` renderer ignored the project path, so
  every project received every project's rules.
- **Subagent contamination**: a subagent's closing report could be saved as a
  global rule; the inbox listener never inspected the message source.
- **No conflict handling**: contradicting memories coexisted forever; the judge
  now proposes `supersede`, and the store links both directions.
- **Broken repeat detection**: every observation had `count: 1`, so the
  threshold could never fire; the counter now increments per real human turn.
- **Global nudge pool**: suggestions were shared across projects; candidates are
  now filtered by session and by project root.
- Startup reconciliation (`boot()`): a migrated or drifted store re-renders its
  managed blocks at load instead of waiting for the next write.
- An empty store no longer creates placeholder `AGENTS.md` files.
- `healthcheck.mjs` used a hardcoded port (`61098`) and asserted
  `version === 2`; it now reads `DSH_WEB_URL` and accepts `version >= 3`.

## [2.0.0] — 2026-11-18

### Added
- **Memory layer** as a peer to rules: "记住 X" notes are stored in
  `$DSH_HOME/user-standards.json` and surfaced as a short per-project index via
  dynamic system-prompt context; full content is fetched on demand with the new
  `user_standards_recall` tool.
- **Scope field** (`user` | `project`) on both rules and memories. Project scope
  resolves to the nearest `.git` root and writes a managed block into that
  project's `AGENTS.md`.
- Per-agent memory index: `agent.ctx.systemPrompt.context()` with a text function
  evaluates the index for each session's own working directory.
- Settings page tabs for **Rules** / **Memories**, plus `rememberDefault` and
  `memoryIndexMax` config keys.
- State migration from v1 (`version: 1` → `version: 2`, rules gain `scope`).

### Changed
- `user_standards_save` gained `layer` (rule|memory) and `scope` (user|project)
  parameters; auto-detects layer from the user's wording.
- Nudge labels are chosen by **intent** (explicit request vs repeated
  correction), not by the resulting storage layer.
- Project paths are normalized through `.git` detection everywhere (save,
  recall, index) so an entry cannot be written to one path and looked up under
  another.
- Settings-page additions are always global; project-scoped entries must be
  created in-session where the working directory is known.

### Fixed
- Stale managed block: removing the last project rule left its `AGENTS.md` block
  injected forever. Every ever-managed project path is now re-rendered.
- `memoryIndexMax: 0` was coerced back to `20`; explicit finite-number clamping
  now allows 0 (disables the index).
- Config persistence accepted `{action:'config', patch:{...}}` only; the UI now
  uses that shape.
- Detail-page metadata: `meta.detail` now points to `docs/DETAIL.md` /
  `docs/DETAIL.zh.md` instead of inline prose, fixing the Plugin Manager
  "详细介绍文件无效" error.
- Nudge chip was consumed by the agent before the user could see it; agent
  notification and user-facing claiming are now separate flags.

## [1.0.0] — 2026-11-18

### Added
- Initial bundle: rules-only, user-global scope, AGENTS.md managed block.
- Settings page (`settings.section`), conservative correction nudges
  (`agent/turn-stopping` + `conversation.chat.turnTail`), and the
  `user_standards_save` tool.
- `/habit-save` and `/habit-list` slash commands.
- Same-origin HTTP bridge (`/dsh-user-standards/state|suggestion|update`) shared
  by the settings UI, tools and commands.
