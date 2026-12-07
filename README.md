# DSH User Standards · 用户习惯与规则

[![CI](https://github.com/namei2001/dsh-user-rules-and-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/namei2001/dsh-user-rules-and-memory/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![Version](https://img.shields.io/badge/version-3.0.6-green.svg)](CHANGELOG.md)

> English &nbsp;·&nbsp; [中文](README.zh.md)

A cross-project user-standards plugin for DeepSeek Harness (DSH 0.2.2-rc.3+).

**Rules are hard constraints, injected every session. Memories are soft notes — only an index is injected, and the full text is retrieved on demand. Both can be global (all projects) or project-scoped. A semantic judge decides what deserves to last, and nothing is written until you approve it.**

![Rules are always injected; memories inject only an index and are fetched on demand via recall](docs/preview.svg?v=3)

---

## Why it exists

DSH itself has **no** user-habit / memory configuration: no `MEMORY.md` / `SOUL.md` / `USER.md`, and no automatic memory (memory is only an optional, default-off third-party MCP). But it does provide two reliable mechanisms:

1. User-global and project-level `AGENTS.md` / `CLAUDE.md` instruction chains, injected automatically every session (65,536-byte budget per chain);
2. Per-agent scoped system-prompt context that can be evaluated dynamically at each assembly.

This plugin **reuses** those two mechanisms and adds a lightweight memory index plus a `recall` tool — it does not reimplement prompt injection, nor does it touch the profile's `cordis.patch.yml`.

Mainstream agents (Claude Code / Cursor / WorkBuddy / Windsurf) all strictly separate *memory* from *rules*. This plugin follows that mature design and fills the gap DSH was missing.

## Features at a glance

### Two layers × two scopes

| | **Rules (hard constraints)** | **Memories (soft notes)** |
|---|---|---|
| **Global (user)** | `$DSH_HOME/AGENTS.md`, injected into **all** projects | Global memory store; lightweight index injected globally |
| **Project** | `<project-root>/AGENTS.md`, injected for that project only | Project memory; index visible only for that project |

- **Rules** — explicit constraints. Triggered by wording like "write to config / from now on / always / make it a rule / mandatory"; always injected.
- **Memories** — implicit notes. Triggered by "remember X / remember this / save this"; only a one-line index is injected, and the agent fetches full content via `user_standards_recall` when relevant, saving context budget.

### Three core capabilities

1. **Proactive configuration** — manage rules, memories and the pending-review inbox in three tabs under **Settings → User standards**, including scope, category, the judge model, thresholds, defaults, and the memory-index size.
2. **Semantic judgement, not regex guessing** — when a turn closes, a trimmed snapshot of the turn plus the already-related rules/memories goes to a language model, which returns a structured verdict (worth keeping, action, layer, scope, title, statement, tags, confidence, rationale). The verdict only files a **candidate**; the review card shows the rationale, lets you edit the distilled statement, switch rule/memory and global/project, and — when the candidate would replace an entry — shows a red/green before/after comparison. One-off tasks, small talk and subagent chatter are rejected at the gate before a model is ever called.
3. **Instant saving** — "remember X" saves as a memory by default; "write to config / rule / from now on" saves immediately as a rule. Manual saving is also available via tool or slash command.

### What is judged, and what is never judged

| Layer | Trigger | Storage | Injection |
|---|---|---|---|
| **Rule** | "write to config / from now on / always / mandatory", an accepted candidate | `AGENTS.md` managed block | Whole text, every session |
| **Memory** | "remember X", an accepted candidate | `user-standards.json` | Title-only index; full text via `user_standards_recall` |

Stage 0 rejects, by source metadata rather than by guessing at the text: any session whose header says `origin: 'subagent'` or `delegationDepth > 0`, any message whose `source.kind` is not `user`, non-chat source forms (instructions/catalog/snapshot/notice/recall), baseline seeds, and machine-generated text. Secrets (`sk-`, `Bearer`, JWTs, long hashes/blobs, `password=…`) are scrubbed before storage, and text that is *only* a secret is refused.

### Tools and commands

| Entry | Description |
|---|---|
| `user_standards_save` | Params: `text`, `layer` (rule\|memory), `scope` (user\|project), `category`, `kind`, `reason`; infers layer from wording |
| `user_standards_recall` | Params: `query`, `layer` (any\|rule\|memory), `limit`; mixed Chinese/English ranking with title/tag weighting |
| `user_standards_review` | Params: `action` (list\|approve\|reject), `id`, `text`, `layer`, `scope`; manages the pending inbox |
| `/habit-save <text>` | Saves as a rule by default; add `--memory` to save as a memory |
| `/habit-list` | Lists all rules and memories |
| `/habit-review` | Lists pending candidates awaiting review |

> Entries added from the global settings page default to `user` scope; the review card can bind a project scope explicitly.

## Installation

From this project directory, install it as a local bundle through the plugin manager:

```
plugin_manager install_bundle { target: "<absolute path to this directory>" }
```

Do not hand-edit the profile's `cordis.patch.yml`. Once enabled:

- a **User standards** entry appears in Settings;
- a save-reminder chip appears at the bottom of conversations;
- global rules are injected into **every** project automatically.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `judgeEnabled` | `true` | Run the semantic judge after qualifying turns |
| `judgeProvider` / `judgeModel` | *(empty)* | Dedicated judge model (scheme B). Empty → reuse the session model at the lowest reasoning effort (scheme A) |
| `judgeSensitivity` | `balanced` | `conservative` (+0.15 confidence floor) / `balanced` / `aggressive` (−0.20) |
| `judgeConfidenceThreshold` | `0.65` | Minimum confidence for a candidate to be filed (0–1) |
| `judgeSkipTrivialTurns` | `true` | Skip turns that produced no tool calls and no conclusion |
| `nudgesEnabled` | `true` | Master switch for repeated-correction reminders |
| `repeatThreshold` | `2` | How many times the same correction occurs before suggesting a save (1–10) |
| `cooldownMinutes` | `30` | Minimum interval between two reminders (0–1440) |
| `confirmOnNudge` | `true` | Ask for confirmation before saving an inferred suggestion |
| `autoSaveOnExplicit` | `true` | Treat an explicit "remember" as direct save authorization |
| `rememberDefault` | `memory` | "Remember X" saves as `memory` or `rule` |
| `memoryIndexMax` | `20` | Max number of memory-index lines always injected (0 = disable index) |

## How it works

1. **Structured state**: `$DSH_HOME/user-standards.json` (v3, migrated from v1/v2 automatically) stores rules, memories, candidates, the judge log, and config.
2. **Stage 0 gate**: `agent/pre-step` and the save tools only admit top-level human turns (`message.source.kind === 'user'`, no `header.origin === 'subagent'`); everything else is dropped with a reason.
3. **Stage 2 judge**: at `agent/turn-stopping`, the turn is summarized and gated; a qualifying turn is handed to `agent.runMaintenance()` so the model call runs in the true idle phase without blocking or waking a turn. Failures are logged and skipped — the conversation never waits on it.
4. **Candidates**: the verdict becomes a `pending` candidate bound to its session and project. Nothing touches `AGENTS.md` or the memory store until it is approved.
5. **Rule rendering**: written into a managed block in `AGENTS.md` — `<!-- BEGIN DSH USER STANDARDS ... -->` … `<!-- END DSH USER STANDARDS -->`; only **active** rules, only this plugin's block, and only when that file's rule signature actually changed.
6. **Automatic injection**: `dsh-agent-instructions` injects `AGENTS.md`; the project root is located by walking up to the nearest `.git`.
7. **Memory index**: `agent.ctx.systemPrompt.context()` evaluates a title-only index against each session's working directory.
8. **Single backend**: the settings page, tools, and commands share one Host store via a same-origin HTTP bridge (`/dsh-user-standards/state|update`), and both routes return the same enriched projection. The settings page reviews every session (`?all=1`); the in-chat card asks for its own `?sessionId=` and gets a strictly scoped list.

## Session isolation

The in-chat card belongs to exactly one conversation. The `conversation.chat.turnTail` slot is `scope: 'session'`, so its standard props carry `sessionId` — the card sends that id and renders only candidates filed under it. It does **not** rely on the Host's "active session", which is a single global slot that whichever session last ran a step overwrites; using that was how a card from one project surfaced in another.

Two consequences worth knowing:

- A candidate filed by an agent that had no session id matches nobody and therefore never appears in a conversation. It stays visible in the settings page, where the all-sessions view lists every pending candidate.
- Card polling is keyed by session id, so two open conversations keep separate caches and separate 10-second timers; each stops when its last mounted turn unmounts.

## Reviewing candidates

Nothing the judge proposes is written until you approve it. The **Pending** tab (and the in-chat card) shows, for each candidate:

- the **rationale** the judge gave, and its confidence;
- an **editable** statement — the distillation is a draft, not a verdict;
- the **layer** (rule / memory) and **scope** (user / project) it will be saved as, plus a project picker when the scope is `project`;
- a red/green **before → after** comparison when the proposal would update or supersede an existing entry.

### Where a candidate says it came from

The footer labels three different things instead of conflating them:

- **来源会话 / From session** — the conversation's title. It is snapshotted from the `sessionTitle` service when the candidate is created, and re-read through `sessions.get(id)` at projection time when the snapshot is empty (titles are folded from the session log, so one may not exist yet when the turn closes). A candidate with no snapshot falls back to the **first uuid group of its session id** (e.g. `Untitled session (c53280bb)`) — never a bare `session-` prefix — and a candidate with neither title nor id shows no source line at all. A filesystem path is never used as a session.
- **工作目录 / Working directory** — the turn's raw `cwd`, which is context, not identity. Shown only for `user`-scoped candidates.
- **所属项目 / Project** — the *resolved* project root a `project`-scoped entry will be written to. It is produced by `resolveProjectPath()`, which walks up through `findProjectRoot()` looking for `.git`, so a candidate captured in `repo/packages/app` lands in `repo/AGENTS.md`. The picker offers resolved roots only. Shown only for `project`-scoped candidates, never alongside the working directory.

Every fact appears once: the layer and scope are expressed only by their selects (no duplicate header pills that could disagree after a switch), and the chosen project is not echoed beside its own picker.

Rejecting a candidate is permanent for that turn; approving it is the only path that writes. Archived entries can be restored later, and deleting asks for confirmation first.

The settings page lists every session's candidates and has a **search box** (title, text and tags) plus a **status filter** (active / inactive / all), so a long history stays navigable. It refreshes on its own every 15 seconds and whenever the window regains focus.

### Splitting a long entry

Every rule in the managed block is injected on every turn, so a paragraph-sized rule is paid for on every request and dilutes attention. The **拆分 / Split** action on a row turns one long entry into several shorter ones:

- separate the pieces with a line containing only `---` (a blank line would over-split prose that already contains blank lines);
- the original is **archived**, never deleted, and each piece keeps `supersedes` pointing back at it;
- scope, tags and category (or memory kind) carry over; a piece identical to an existing active statement is skipped;
- for rules the managed `AGENTS.md` block is re-rendered, so the old long paragraph stops being injected immediately.

## Diagnosing "why did nothing get saved?"

`GET /dsh-user-standards/state` returns a `trace` bucket alongside `judgeLog`. Every early exit of the Stage 2 chain records its reason — `judge-disabled`, `no-user-text`, `no-trigger`, `trivial-turn`, `no-cwd`, `judge-busy`, `stage2-threw` — plus a throttled `pre-step-hit` / `turn-stopping-hit` liveness marker. That distinguishes "the runtime never delivered the event" (wiring) from "the gate rejected this turn" (logic) from "the model call failed" (see `judgeLog`). Skips live in a separate bucket from real judgements and are de-duplicated per reason within 60 seconds.

## FAQ

**Q: Why doesn't "remember X" write straight into AGENTS.md?**
A: That's a memory (soft note), not a rule (hard constraint). Dumping everything into AGENTS.md burns the 65,536-byte injection budget and dilutes attention. Memories inject only a one-line index; the agent retrieves the full text with `user_standards_recall` when needed. If you really want a hard constraint, say "from now on / mandatory / write to config".

**Q: How do I add project-specific content?**
A: Ask the agent to save it in-session with `scope: project`, or approve a candidate in the review card with scope set to "project" and pick the path. The plugin walks up to the nearest `.git` as the project root and writes the rule into that project's `AGENTS.md`.

**Q: Does the judge call a model on every turn?**
A: No. Stage 0 discards anything that is not a real top-level human turn, and the gate only escalates explicit instructions, corrections, or turns where real work concluded (tool calls ≥ 2 or a substantive conclusion). `judgeSkipTrivialTurns` keeps small talk out, and the call runs in the idle phase, so the conversation never waits on it.

**Q: What if the judge model is unavailable?**
A: The verdict is logged and skipped; nothing is written and the conversation is unaffected. An empty `judgeProvider`/`judgeModel` is not an error — it falls back to the session model at the lowest reasoning effort. It never stalls because a dedicated model is unconfigured.

**Q: After removing the last project rule, does it linger in AGENTS.md?**
A: No. The plugin tracks every project path it has ever managed and re-renders an empty block on deletion, so deleted rules never remain injected.

## Project structure

```text
dsh-user-standards/
├── .github/workflows/ci.yml    # CI: syntax + unit tests + health check
├── docs/
│   ├── DETAIL.md               # Plugin detail page (English, single image)
│   ├── DETAIL.zh.md            # Plugin detail page (Chinese, single image)
│   └── preview.svg             # Feature diagram (760×400)
├── scripts/healthcheck.mjs     # Manifest / locale / docs + live /state health check
├── src/
│   ├── schema.js               # State shape, limits, migration v1/v2 → v3
│   ├── gate.js                 # Stage 0 purification, secret scrubbing, turn gating
│   ├── recall.js               # CJK-bigram + Latin tokenizer and weighted ranking
│   ├── store.js                # Persistence, AGENTS.md projection, candidates
│   └── judge.js                # Stage 2 semantic judge (ctx.llm, idle-phase)
├── tests/
│   ├── manifest.test.mjs       # Static manifest / locale / docs tests
│   ├── stage0-gate.test.mjs    # Purification, intent, secret scrubbing
│   ├── store.test.mjs          # Projection, lifecycle, supersede, migration
│   ├── recall.test.mjs         # Mixed-language ranking
│   ├── judge.test.mjs          # Judge contract, degradation, scheduling
│   ├── eval-set.mjs            # Offline case corpus (positive/negative/subagent)
│   ├── eval.test.mjs           # Runs the corpus through the gate
│   ├── capture.test.mjs        # Inbox-claim capture chain, turn lifecycle
│   ├── isolation.test.mjs      # Cross-session review-card isolation (HTTP bridge)
│   ├── candidate-context.test.mjs # Session-title snapshot, project-root resolution
│   └── card-display.test.mjs   # Review-card text, rendered through a React shim
├── .env.example                # Env var template (no real secrets)
├── .gitignore
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE                     # MIT
├── README.md                   # This document (English, primary)
├── README.zh.md                # This document (Chinese)
├── client.js                   # Client half: three-tab settings page + review card
├── index.js                    # Host half: composition root (tools/commands/routes)
├── cordis.patch.yml            # Bundle insert declaration
├── icon.svg                    # Plugin icon (36×36)
├── locale/{en,zh}.json
└── package.json                # Bundle manifest and dsh config
```

> Note: this is a JS bundle, not a Python package, so it uses the JS equivalent of a `pyproject.toml` / `src/` layout — `package.json` plays the role of `pyproject.toml`, `index.js` + `client.js` are the entry points over `src/`, with tests in `tests/` and scripts in `scripts/`.

## Development

```powershell
# Syntax check (using the session's Electron-as-node)
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE --check index.js
& $env:DSH_NODE_EXECUTABLE --check client.js

# Unit tests. Always use the bundled runner — it discovers tests/**/*.test.mjs
# itself, runs them in ONE process, and fails when zero tests are found.
& $env:DSH_NODE_EXECUTABLE scripts/run-tests.mjs
# npm test and CI run exactly this.
#
# Why not `node --test`: every shortcut broke in a way that looked like a
# product failure rather than a command-line failure.
#   node --test tests/         a directory is taken as ONE file to load: the run
#                              dies in the CJS loader before any test executes
#                              (`tests 1, pass 0, fail 1`)
#   node --test tests/*.mjs    works only if the *shell* expands the glob;
#                              bash does, cmd.exe does not
#   node --test                discovers files itself, but a run of zero tests
#                              exits 0 and is indistinguishable from a pass
#
# In an agent sandbox that blocks piped child stdio, the runner's own process is
# enough (it spawns nothing), so this is the only form that works everywhere.

# Health check (writes result to scripts/healthcheck.out.txt)
& $env:DSH_NODE_EXECUTABLE scripts/healthcheck.mjs
```

After changes, reload the bundle: set `plugin_manager set_bundle` to `enabled:false`, then `enabled:true`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## How the 3.0 line was built

3.0.0 was an architecture change, not a finished product: rules, memories and a review gate in one release left the *evidence chain* and the *review card* unproven. Every release after it closed one observed defect end to end — reproduce on the real machine, find the root cause in the source, fix the smallest surface, then lock it with a test that fails without the fix. The table records which question each release answered; the reasoning behind each one is in [CHANGELOG.md](CHANGELOG.md).

| Release | Observed problem | Root cause found | What it converged to |
|---|---|---|---|
| 3.0.0 | Nothing existed below 3.0 | Regex guessing stood in for judgement | Purified capture + async semantic judge + candidate review; nothing is written unapproved |
| 3.0.1 | "No candidate appeared" was undiagnosable; the chip froze on its first suggestion; a real `ENOENT` on `user-standards.json` | Seven silent early-exits; the card preferred its own stale snapshot over the shared poll; two processes sharing one fixed `.tmp` name | A `trace` bucket naming every skip and every liveness beat; poll order corrected; per-write temp names with retry |
| 3.0.2 | A 1.7 KB rule was paid on every request | No way to shrink a long entry | Split into linked short pieces, original archived, `AGENTS.md` re-rendered |
| 3.0.3 | `user-text-fallback` survived 3.0.2 | `agent/pre-step` carries the per-*step* inbox batch, not the turn's message — continuation steps arrive empty, so the judge silently judged whole-session history instead | Capture from `agent/inbox/claimed`, which also carries the turn number; buffer read *and* cleared synchronously |
| 3.0.4 | A card from one project's conversation appeared in another project | Three independent leaks: a global `activeSessions`, a null-tolerant filter, one unkeyed poll cache | The card names its own `sessionId`; filters match strictly; one poll per session; settings keeps the all-session view |
| 3.0.5 | "来源会话" printed a filesystem path; project scope could file under a non-root directory | Candidates never stored a title; the default path was a raw `cwd` that `samePath()` never matches | Title snapshotted at creation; one `resolveProjectPath()` used by save *and* approval; existing entries still unbound rather than silently mis-bound |
| 3.0.6 | The fallback read `未命名会话 (session-)`; titles stayed empty; the card repeated its own facts | `slice(0, 8)` took the `session-` prefix; a title folded from the log can lag the turn; layer/scope and project path each rendered twice | Prefix stripped, real uuid group shown; live title lookup behind the snapshot; header pills and the duplicated path line removed |

Two things did **not** change across all six releases, and both are load-bearing: the Stage 0 gate never loosened (no fix was allowed to buy a capture by accepting a subagent or system message), and the write path never multiplied — every approval still goes through the single `applyCandidate()`.

## Changelog & License

See [CHANGELOG.md](CHANGELOG.md). Current version: **3.0.6** (purified capture + semantic judge + review gate). Licensed under [MIT](LICENSE).
