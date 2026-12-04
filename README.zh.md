# DSH 用户习惯与规则 · User Standards

[![CI](https://github.com/namei2001/dsh-user-rules-and-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/namei2001/dsh-user-rules-and-memory/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![Version](https://img.shields.io/badge/version-3.0.6-green.svg)](CHANGELOG.md)

> [English](README.md) &nbsp;·&nbsp; 中文

一个用于 DeepSeek Harness（DSH 0.2.2-rc.3+）的跨项目用户习惯与规则插件。

**规则是强约束，每次会话都注入；记忆是软参考，只注入索引、按需检索。两者都可以是全局（所有项目）或项目专属。由语义评判器判断什么值得长期沉淀，且任何写入都要你确认后才落盘。**

![功能预览：左侧规则卡片、右侧记忆卡片、底部作用域标签](docs/preview.svg?v=3)

---

## 为什么需要它

DSH 本身**没有**用户习惯 / 记忆配置：没有 `MEMORY.md` / `SOUL.md` / `USER.md`，也没有自动记忆（记忆只是默认关闭的第三方 MCP）。但它提供了两条可靠的机制：

1. 用户全局与项目级 `AGENTS.md` / `CLAUDE.md` 指令链，每次会话自动注入（每条链 65,536 字节预算）；
2. 每 Agent 作用域的系统提示上下文，可在每次组装时动态求值。

本插件**复用**这两条机制，再加一个轻量记忆索引与 `recall` 工具——不自行实现提示注入，也不改 profile 的 `cordis.patch.yml`。

主流 Agent（Claude Code / Cursor / WorkBuddy / Windsurf）都把「记忆」与「规则」严格分开；本插件沿用这套成熟设计，并针对 DSH 补齐了它缺少的那一环。

## 功能一览

### 两层 × 两作用域

| | **规则（强约束）** | **记忆（软参考）** |
|---|---|---|
| **全局 user** | `$DSH_HOME/AGENTS.md`，注入**所有**项目 | 全局记忆库；轻量索引全局注入 |
| **项目 project** | `<项目根>/AGENTS.md`，仅该项目注入 | 项目记忆；索引仅该项目可见 |

- **规则**：显式约束。由「写入配置 / 写进习惯 / 加入规则 / 以后都 / 从现在起 / 强制 / always do / from now on」等措辞触发，始终注入。
- **记忆**：隐式笔记。由「记住 X / 记得 / remember this / save this」触发；只注入一行索引，完整内容由 Agent 用 `user_standards_recall` 按需查询，节省上下文预算。

### 三项核心能力

1. **主动配置**——「设置 → 用户习惯与规则」分「规则 / 记忆 / 待审核」三栏管理，含作用域、分类、评判模型、阈值、默认值、记忆索引条数。
2. **语义评判，而非正则猜测**——回合结束时，把裁剪后的回合快照与已相关的规则/记忆一起交给语言模型，返回结构化裁决（是否值得沉淀、动作、层次、作用域、标题、提炼陈述、标签、置信度、理由）。裁决只生成**候选**；审核卡片展示理由，允许编辑提炼陈述、切换规则/记忆与全局/项目，若该候选会取代既有条目则展示红色旧值 / 绿色新值对照。一次性任务、闲聊、子代理汇报在门控阶段就被拦下，根本不会调用模型。
3. **即时保存**——「记住 X」默认存为记忆；「写入配置 / 规则 / 以后都」立即存为规则。可通过工具或斜杠命令手动保存。

### 评判什么，什么永远不被评判

| 层次 | 触发 | 存储 | 注入方式 |
|---|---|---|---|
| **规则** | 「写入配置 / 以后都 / 强制」，或候选被批准 | `AGENTS.md` 托管块 | 每会话注入全文 |
| **记忆** | 「记住 X」，或候选被批准 | `user-standards.json` | 只注入标题索引；全文用 `user_standards_recall` 取回 |

Stage 0 依据来源元数据（而不是猜测文本）拒绝：会话头声明 `origin: 'subagent'` 或 `delegationDepth > 0`、`source.kind` 不是 `user`、非聊天来源形态（instructions/catalog/snapshot/notice/recall）、baseline 种子消息，以及机器生成文本。密钥（`sk-`、`Bearer`、JWT、长哈希/长串、`password=…`）在入库前被脱敏，且「只有密钥」的文本直接拒收。

### 工具与命令

| 入口 | 说明 |
|---|---|
| `user_standards_save` | 参数：`text`、`layer`（rule\|memory）、`scope`（user\|project）、`category`、`kind`、`reason`；自动从措辞推断 layer |
| `user_standards_recall` | 参数：`query`、`layer`（any\|rule\|memory）、`limit`；中英混合检索，标题/标签加权 |
| `user_standards_review` | 参数：`action`（list\|approve\|reject）、`id`、`text`、`layer`、`scope`；管理待审核收件箱 |
| `/habit-save <内容>` | 默认存为规则；加 `--memory` 存为记忆 |
| `/habit-list` | 列出全部规则与记忆 |
| `/habit-review` | 列出待审核候选 |

> 全局设置页添加的内容默认 `user` 作用域；审核卡片可显式指定项目作用域。

## 安装

在本项目目录执行（通过插件管理器安装为本地 bundle）：

```
plugin_manager install_bundle { target: "<本目录的绝对路径>" }
```

不要手动编辑 profile 的 `cordis.patch.yml`。插件启用后：

- 「设置」页会多出 **用户习惯与规则** 入口；
- 会话底部会出现保存提醒 chip；
- 全局规则自动注入到**每一个**项目的会话。

## 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `judgeEnabled` | `true` | 对符合条件的回合运行语义评判器 |
| `judgeProvider` / `judgeModel` | *(空)* | 专用评判模型（方案 B）。留空则复用当前会话模型的最低推理强度（方案 A） |
| `judgeSensitivity` | `balanced` | `conservative`（阈值 +0.15）/ `balanced` / `aggressive`（−0.20） |
| `judgeConfidenceThreshold` | `0.65` | 生成候选所需的最低置信度（0–1） |
| `judgeSkipTrivialTurns` | `true` | 跳过既无工具调用也无结论的回合 |
| `nudgesEnabled` | `true` | 重复纠正提醒总开关 |
| `repeatThreshold` | `2` | 同一纠正出现几次后给出保存建议（1–10） |
| `cooldownMinutes` | `30` | 两次提醒之间的最小间隔（0–1440） |
| `confirmOnNudge` | `true` | 保存推断出的建议前二次确认 |
| `autoSaveOnExplicit` | `true` | 把显式「记住」视为直接保存授权 |
| `rememberDefault` | `memory` | 「记住 X」默认存为 `memory` 或 `rule` |
| `memoryIndexMax` | `20` | 始终注入的记忆索引条数上限（0 = 禁用索引） |

## 工作原理

1. **结构化状态**：`$DSH_HOME/user-standards.json`（v3，自动从 v1/v2 迁移）保存规则、记忆、候选、评判日志与配置。
2. **Stage 0 门控**：`agent/pre-step` 与保存工具只接受顶层人类回合（`message.source.kind === 'user'`，且 `header.origin !== 'subagent'`），其余按来源直接丢弃并记录原因。
3. **Stage 2 评判**：在 `agent/turn-stopping` 汇总并门控该回合；符合条件的回合交给 `agent.runMaintenance()`，在真正的空闲阶段调用模型——既不阻塞、也不会唤醒回合。失败只记录并跳过，对话永不等待它。
4. **候选**：裁决变成绑定该会话与项目的 `pending` 候选。在它被批准之前，`AGENTS.md` 与记忆库都不会被触碰。
5. **规则渲染**：写入 `AGENTS.md` 的托管块 `<!-- BEGIN DSH USER STANDARDS ... -->` … `<!-- END DSH USER STANDARDS -->`；只写 `active` 规则、只重写本插件的块，且仅当该文件的规则签名确实变化时才重写。
6. **自动注入**：`dsh-agent-instructions` 负责注入 `AGENTS.md`；项目根通过向上查找 `.git` 定位。
7. **记忆索引**：`agent.ctx.systemPrompt.context()` 按会话工作目录动态求值，只注入标题索引。
8. **统一后端**：设置页、工具、命令共用同一 Host store，通过同源 HTTP 桥（`/dsh-user-standards/state|update`）通信，两个路由返回同一份投影。设置页审核**所有会话**（`?all=1`），对话内的卡片带上自己的 `?sessionId=`，拿到的是严格隔离的列表。

## 会话隔离

对话内的卡片只属于一个会话。`conversation.chat.turnTail` 槽位是 `scope: 'session'`，因此标准 props 里带有 `sessionId` —— 卡片带上它，只渲染归属于该会话的候选。它**不**依赖 Host 的"当前会话"：那是一个全局槽位，任何会话跑完一步都会覆盖它，正是"某项目的卡片串到别的项目"的成因。

两个值得知道的推论：

- 由没有会话 id 的 agent 记下的候选不属于任何会话，因此不会出现在对话卡片里；它仍然可以在设置页的全会话视图中看到。
- 卡片的轮询按会话 id 分别缓存，两个打开着的会话各自持有独立的快照与 10 秒计时器，各自在最后一个挂载的回合卸载时停止。

## 审核候选

评判器提出的内容在你批准之前一律不落盘。**待审核**标签页（以及对话内的卡片）会展示每条候选的：

- 评判器给出的**推荐理由**与置信度；
- **可编辑**的陈述——提炼结果只是草稿，不是判决；
- 将要保存的**层级**（规则 / 记忆）与**作用域**（用户 / 项目），作用域为 `project` 时可选择项目路径；
- 若该提案会更新或取代已有条目，则提供红色**旧**、绿色**新**的前后对比。

### 候选的「来源」到底指什么

卡片底部把三件不同的事分开标注，不再混为一谈：

- **来源会话**——该会话的标题。生成候选时会从 `sessionTitle` 服务快照保存，投影时若快照为空还会用 `sessions.get(id)` 再读一次（标题是从会话日志折叠出来的，回合结束那一刻可能还没生成）。旧候选没有快照时回退为**会话 ID 的首个 uuid 段**（如 `未命名会话 (c53280bb)`），绝不出现只有 `session-` 前缀的残缺值；既无标题也无 ID 时整行不显示。文件系统路径永远不会被当成会话。
- **工作目录**——该回合原始的 `cwd`，属于上下文，不是身份。仅当作用域为 `user` 时展示。
- **所属项目**——`project` 作用域最终会写入的项目根路径；由 `resolveProjectPath()` 经 `findProjectRoot()` 向上查找 `.git` 得到，因此在 `repo/packages/app` 里产生的候选会落到 `repo/AGENTS.md`。选择器只提供解析后的项目根。仅当作用域为 `project` 时展示，不再与工作目录同时出现。

卡片上每类信息只出现一次：层级与作用域只由下拉框表达（不再在头部重复徽标，避免切换后徽标与下拉不一致），选择器旁也不再复述已选项目。

拒绝只影响这一次提案且不可撤销；批准是唯一会真正写盘的路径。已归档的条目之后可以恢复，删除前会先确认。

设置页展示所有会话的候选，并提供**搜索框**（标题、正文、标签）与**状态筛选**（生效中 / 已失效 / 全部），历史很长也能翻得动。页面每 15 秒自动刷新，窗口重新获得焦点时也会刷新。

### 拆分长条目

托管块里的每条规则都会在每一轮被注入，所以一段长文每轮都要付费、还会稀释注意力。条目行上的**拆分**按钮把一条长条目切成若干条短条目：

- 用单独一行的 `---` 分隔各段（用空行会把本身含空行的正文过度切开）；
- 原条目会被**归档**而不是删除，每个碎片都带 `supersedes` 指回它；
- 作用域、标签、分类（或记忆类型）会继承下来；与现有生效条目完全相同的碎片会被跳过；
- 规则拆分后会立即重写托管 `AGENTS.md` 块，因此原来的长段落会马上停止注入。

## 排查「为什么什么都没保存？」

`GET /dsh-user-standards/state` 除 `judgeLog` 外还返回一个 `trace` 桶。Stage 2 链路的每个提前退出都会记录原因——`judge-disabled`、`no-user-text`、`no-trigger`、`trivial-turn`、`no-cwd`、`judge-busy`、`stage2-threw`——另有按 5 分钟节流的 `pre-step-hit` / `turn-stopping-hit` 存活标记。这样就能区分「事件根本没送达插件」（接线问题）、「闸门判定本轮不值得记」（逻辑问题）和「模型调用失败」（看 `judgeLog`）。跳过记录与真实评判分桶存放，并按原因在 60 秒内去重。

## 常见问题

**Q：「记住 X」为什么不直接写进 AGENTS.md？**
A：这是记忆（软参考），不是规则（强约束）。全部塞进 AGENTS.md 会烧掉 65,536 字节注入预算并稀释注意力。记忆只注入一行索引，Agent 需要时用 `user_standards_recall` 取全文。若确实要强约束，说「以后都 / 强制 / 写入配置」即可。

**Q：项目专属内容怎么加？**
A：在会话中让 Agent 指定 `scope: project` 保存，或在审核卡片里把作用域切到「项目」并选择路径。插件会向上找 `.git` 作为项目根，把规则写进该项目的 `AGENTS.md`。

**Q：评判器每个回合都会调模型吗？**
A：不会。Stage 0 先丢掉所有非顶层人类回合；门控只升级显式指令、纠偏、以及确有结论的回合（工具调用 ≥ 2 或结论实质）。`judgeSkipTrivialTurns` 挡掉闲聊，且调用发生在空闲阶段，对话不会等它。

**Q：评判模型不可用会怎样？**
A：记录后跳过，不写任何东西，也不影响对话。`judgeProvider` / `judgeModel` 留空不算错误——自动回落到会话模型的最低推理强度，绝不会因为「没配专用模型」而停摆。

**Q：删除最后一条项目规则后，AGENTS.md 里还留着吗？**
A：不会。插件记录所有曾托管过的项目路径，删除后重新渲染为空块，不会残留已删除的规则。

## 项目结构

```text
dsh-user-standards/
├── .github/workflows/ci.yml    # CI：语法检查 + 单元测试 + 健康检查
├── docs/
│   ├── DETAIL.md               # 插件详情页（英文，单图）
│   ├── DETAIL.zh.md            # 插件详情页（中文，单图）
│   └── preview.svg             # 功能预览图（760×400）
├── scripts/healthcheck.mjs     # 清单 / 本地化 / 文档 + 在线 /state 健康检查
├── src/
│   ├── schema.js               # 状态结构、限额、v1/v2 → v3 迁移
│   ├── gate.js                 # Stage 0 净化、密钥脱敏、回合门控
│   ├── recall.js               # 中英分词（CJK bigram + 拉丁词）与加权排序
│   ├── store.js                # 持久化、AGENTS.md 投影、候选生命周期
│   └── judge.js                # Stage 2 语义评判（ctx.llm，空闲阶段）
├── tests/
│   ├── manifest.test.mjs       # 静态清单 / 本地化 / 文档测试
│   ├── stage0-gate.test.mjs    # 净化、意图、密钥脱敏
│   ├── store.test.mjs          # 投影、生命周期、取代、迁移
│   ├── recall.test.mjs         # 中英混合排序
│   ├── judge.test.mjs          # 评判契约、降级、调度
│   ├── eval-set.mjs            # 离线用例集（正例/负例/子代理）
│   ├── eval.test.mjs           # 用门控跑完整个用例集
│   ├── capture.test.mjs        # inbox 领取采集链路与回合生命周期
│   ├── isolation.test.mjs      # 跨会话审核卡隔离（走 HTTP 桥）
│   ├── candidate-context.test.mjs # 会话标题快照与项目根解析
│   └── card-display.test.mjs   # 审核卡文案（用 React 垫片渲染真实 client.js）
├── .env.example                # 环境变量模板（无真实密钥）
├── .gitignore
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE                     # MIT
├── README.md                   # 本文档（英文，主版本）
├── README.zh.md                # 本文档（中文）
├── client.js                   # Client 半：三栏设置页 + 审核卡片
├── index.js                    # Host 半：组合根（工具/命令/路由）
├── cordis.patch.yml            # bundle 插入声明
├── icon.svg                    # 插件图标（36×36）
├── locale/{en,zh}.json
└── package.json                # bundle 清单与 dsh 配置
```

> 说明：这是一个 JS bundle 而非 Python 包，因此采用与 `pyproject.toml` / `src/` layout 等价的 JS 布局——`package.json` 承担 `pyproject.toml` 的角色，`index.js` + `client.js` 是 `src/` 之上的入口，测试在 `tests/`，脚本在 `scripts/`。

## 开发

```powershell
# 语法检查（使用会话提供的 Electron-as-node）
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE --check index.js
& $env:DSH_NODE_EXECUTABLE --check client.js

# 单元测试。在普通终端或 CI 里，要给 runner 真实文件路径：
#   node --test tests/*.test.mjs
# 不要用 `node --test tests/`——裸目录会被当成「一个文件」，测试一个都不会跑，
# 先死在 CJS loader 里。
# 本 Agent 沙箱禁止 runner spawn 子进程（`Error: spawn EPERM`），所以改为逐个文件直接运行。
& $env:DSH_NODE_EXECUTABLE tests/stage0-gate.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/store.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/recall.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/judge.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/eval.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/manifest.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/capture.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/isolation.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/candidate-context.test.mjs
& $env:DSH_NODE_EXECUTABLE tests/card-display.test.mjs

# 健康检查（结果写入 scripts/healthcheck.out.txt）
& $env:DSH_NODE_EXECUTABLE scripts/healthcheck.mjs
```

改动后重载 bundle：`plugin_manager set_bundle` 依次设为 `enabled:false`、`enabled:true`。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 3.0 这条线是怎么走过来的

3.0.0 是一次架构更换，不是一个完成品：规则、记忆与审核卡点在同一版里落地，留下的「证据链」与「审核卡」都还没有被真实回合验证过。此后每一个版本只闭合一个已观测到的缺陷，走的是同一条路——在本机复现 → 回到源码找根因 → 只改最小面积 → 用一个「去掉修复就会失败」的测试锁住它。下表记录每个版本回答了哪个问题；每一轮的具体推理见 [CHANGELOG.md](CHANGELOG.md)。

| 版本 | 观测到的问题 | 定位到的根因 | 收敛到什么 |
|---|---|---|---|
| 3.0.0 | 3.0 之前并不存在 | 用正则猜测代替了语义判断 | 净化采集 + 异步语义评判 + 候选审核；未经批准不写入任何内容 |
| 3.0.1 | 「为什么什么都没生成」无从诊断；提示卡冻结在第一条；真实出现 `user-standards.json` 的 `ENOENT` | 七处静默提前退出；卡片优先用了自己那份陈旧快照而不是共享轮询；两个进程共用同一个固定 `.tmp` 名 | 新增 `trace` 桶记录每次跳过与每次存活心跳；修正轮询顺序；临时文件名按进程/写入唯一并带重试 |
| 3.0.2 | 1.7 KB 的规则每次请求都在付费 | 长条目没有任何收敛手段 | 拆成互相 `supersedes` 的短条目，原条目归档，`AGENTS.md` 立即重渲染 |
| 3.0.3 | `user-text-fallback` 在 3.0.2 后依然存在 | `agent/pre-step` 携带的是**单步**的 inbox 批次而非本回合消息，续步批次为空，于是评判器实际在读整段会话历史 | 改为从 `agent/inbox/claimed` 采集（它同时携带回合号）；缓冲区在监听器入口同步读取并清空 |
| 3.0.4 | 一个项目会话里产生的卡片出现在其他项目会话 | 三处独立泄漏：全局 `activeSessions`、容忍 null 的过滤条件、未按会话分键的轮询缓存 | 卡片自带 `sessionId`；过滤严格相等；每个会话一个轮询；设置页仍保留全量视图 |
| 3.0.5 | 「来源会话」打印出文件系统路径；项目作用域可能写到非根目录 | 候选从未保存标题；默认路径是 `samePath()` 永远匹配不上的原始 `cwd` | 创建时快照标题；`saveRule` 与审批共用同一个 `resolveProjectPath()`；旧候选宁可「未绑定」也不默默绑错 |
| 3.0.6 | 兜底显示成 `未命名会话 (session-)`；标题一直是空的；卡片重复陈述自己 | `slice(0, 8)` 取到的是 `session-` 前缀；从日志折叠出的标题可能晚于回合结束；层级/作用域与项目路径各渲染了两次 | 先剥前缀再取真实 uuid 段；快照之后补一次实时标题读取；删掉头部徽标与重复的路径行 |

有两点在六个版本里**一次都没有让步**，且都是承重的：Stage 0 闸门从未放宽（任何修复都不允许靠接受子代理或系统消息来换取采集成功率），写入路径也从未分叉（每一次批准仍然只经过唯一的 `applyCandidate()`）。

## 变更记录与许可证

见 [CHANGELOG.md](CHANGELOG.md)。当前版本：**3.0.6**（净化采集 + 语义评判 + 审核卡点）。许可证：[MIT](LICENSE)。
