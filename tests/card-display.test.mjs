/**
 * Review-card presentation tests for client.js.
 *
 * The card used to label `candidate.cwd` as "来源会话" (source session), so a
 * workspace path was displayed where a conversation was promised. client.js is a
 * browser bundle (`window.__ModuleLoader__`), so this file stands up a minimal
 * React-compatible shim, applies the real module to a fake slot context, and
 * walks the rendered tree — the assertions are on what a user would read.
 *
 * Run: node --test tests/card-display.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

// ---- a very small React -----------------------------------------------------

function createShim() {
  // Hook state must outlive a single render: the page loads asynchronously, so a
  // `setData` issued from a promise only becomes visible when the tree is rendered
  // again. State is therefore keyed by component path, like a real reconciler
  // keeping a fiber alive between renders.
  const store = new Map()
  let current = null

  const createElement = (type, props, ...children) => ({
    type,
    props: { ...(props || {}), children: children.length === 1 ? children[0] : children.length ? children : undefined },
  })

  const slot = () => {
    if (!current) throw new Error('hook outside a component')
    const key = `${current.path}#${current.cursor}`
    current.cursor += 1
    if (!store.has(key)) store.set(key, {})
    return store.get(key)
  }

  const useState = (initial) => {
    const cell = slot()
    if (!('value' in cell)) cell.value = typeof initial === 'function' ? initial() : initial
    const setState = (next) => {
      const value = typeof next === 'function' ? next(cell.value) : next
      if (!Object.is(value, cell.value)) cell.value = value
    }
    return [cell.value, setState]
  }

  const useEffect = (fn, deps) => {
    const cell = slot()
    const same = Array.isArray(deps) && Array.isArray(cell.deps)
      && deps.length === cell.deps.length
      && deps.every((d, i) => Object.is(d, cell.deps[i]))
    if (same) return
    cell.deps = deps
    fn()
  }

  const useMemo = (fn, deps) => {
    const cell = slot()
    const same = Array.isArray(deps) && Array.isArray(cell.deps)
      && deps.length === cell.deps.length
      && deps.every((d, i) => Object.is(d, cell.deps[i]))
    if (!same) { cell.deps = deps; cell.value = fn() }
    return cell.value
  }

  const useCallback = (fn, deps) => useMemo(() => fn, deps)
  const useRef = (initial) => useMemo(() => ({ current: initial }), [])

  const React = { createElement, useState, useEffect, useMemo, useCallback, useRef, Fragment: 'fragment' }

  /** Render one element tree. Call again after async work to pick up new state. */
  function render(element) {
    const previous = current
    current = { path: 'root', cursor: 0, index: 0 }
    try {
      return renderNode(element)
    } finally {
      current = previous
    }
  }

  function renderNode(node) {
    if (node == null || node === false || node === true) return null
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(renderNode).filter((n) => n != null)
    if (typeof node.type === 'function') {
      const outer = current
      const name = node.type.name || 'anonymous'
      const path = `${outer.path}/${name}[${outer.index}]`
      outer.index += 1
      current = { path, cursor: 0, index: 0 }
      try {
        return renderNode(node.type(node.props || {}))
      } finally {
        current = outer
      }
    }
    const props = node.props || {}
    return { tag: node.type, props, children: renderNode(props.children) }
  }

  return { React, render }
}

/** Collect every text fragment in a rendered tree, in document order. */
function texts(tree) {
  const out = []
  const walk = (node) => {
    if (node == null) return
    if (typeof node === 'string') { out.push(node); return }
    if (Array.isArray(node)) { node.forEach(walk); return }
    walk(node.children)
  }
  walk(tree)
  return out
}

/** Depth-first search for the first node whose props satisfy `match`. */
function find(tree, match) {
  let hit = null
  const walk = (node) => {
    if (hit || node == null) return
    if (typeof node === 'string' || Array.isArray(node)) {
      if (Array.isArray(node)) node.forEach(walk)
      return
    }
    if (match(node)) { hit = node; return }
    walk(node.children)
  }
  walk(tree)
  return hit
}

// ---- load the real client module -------------------------------------------

async function loadClient() {
  const { React, render } = createShim()
  const registrations = []
  const slots = new Map()
  // client.js polls with setInterval and listens for window focus; neither may
  // keep the test process alive, so timers are unref'd and listeners are stubs.
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = (...args) => {
    const handle = realSetInterval(...args)
    if (handle && typeof handle.unref === 'function') handle.unref()
    return handle
  }
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: {
      load({ factory }) {
        const exported = factory((name) => {
          if (name === 'react') return React
          throw new Error(`unexpected require(${name})`)
        })
        exported.apply({
          slots: {
            inject(name, callback) {
              slots.set(name, callback)
              callback()
              return () => {}
            },
            register(config, Component) {
              registrations.push({ config, Component })
              return () => {}
            },
          },
          /**
           * The client wraps every slot component as
           * `(props) => h(Component, { ...props, ctx })` (client.js:1183), so the
           * ctx handed to `apply` wins over any ctx passed to the component. The
           * locale has to be pinned HERE: `detectLang` (client.js:285) reads the
           * locale service first and only falls back to `navigator.language`,
           * which is `zh-CN` on a Chinese workstation but `en-US` on a stock
           * Linux runner — same code, different dictionary, four assertions that
           * have nothing to do with the card.
           */
          get(name) {
            return name === 'locale' ? { getLocale: () => ({ active: 'zh' }) } : undefined
          },
        })
      },
    },
  }
  // A fresh module instance per test keeps hook state from leaking between cases.
  await import(`../client.js?card=${Math.random()}`)

  const settings = registrations.find((r) => r.config.name === 'settings.section')
  assert.ok(settings, 'the settings section must be registered')

  const state = {
    version: 3,
    rules: [],
    memories: [],
    candidates: [],
    pendingAll: [],
    pendingCandidates: [],
    config: {},
    judgeLog: [],
    trace: [],
    stats: {},
    projects: [],
    agentsPath: '',
  }

  /**
   * Render the settings page with `pending` and open the pending tab.
   *
   * `load()` is async, so a single render returns the loading state. Settling
   * means: render, let the microtask queue drain, render again — repeated until
   * the tree stops changing and the pending list is actually on screen.
   */
  const renderPendingTab = async (pending) => {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ...state, pendingAll: pending }) })
    const props = { close() {}, ctx: { get() { return undefined } } }
    const settle = async (jsx) => {
      let tree = render(jsx)
      let before = JSON.stringify(texts(tree))
      for (let pass = 0; pass < 6; pass += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        tree = render(jsx)
        const after = JSON.stringify(texts(tree))
        if (after === before) break
        before = after
      }
      return tree
    }

    let tree = await settle(React.createElement(settings.Component, props))
    // The page opens on the rules tab; the pending list lives behind its tab.
    const tab = find(tree, (node) => typeof node.props.onClick === 'function'
      && texts(node).some((t) => t.startsWith('待审核')))
    if (tab) {
      await tab.props.onClick()
      tree = await settle(React.createElement(settings.Component, props))
    }
    return tree
  }

  return { renderPendingTab }
}

const candidate = (over) => ({
  id: 'cand-1',
  sessionId: 'session-c53280bb-cdea-496e-931b-44411c7c5316',
  sessionTitle: 'i2v 编排器分阶段落地计划',
  cwd: 'C:\\Users\\EDY\\Documents\\deepseek-harness\\default-workspace',
  projectPath: null,
  resolvedProjectPath: 'C:\\Users\\EDY\\Documents\\deepseek-harness\\default-workspace',
  action: 'create',
  layer: 'rule',
  scope: 'user',
  category: 'user',
  kind: 'context',
  title: '契约优先小步闭环',
  statement: '契约优先小步闭环。',
  tags: [],
  entities: [],
  confidence: 0.9,
  rationale: '用户明确了工作方式。',
  trigger: 'explicit',
  status: 'pending',
  ...over,
})

// ---- assertions -------------------------------------------------------------

test('the card shows the session title, not the working directory, as its source', async () => {
  const { renderPendingTab } = await loadClient()
  const tree = await renderPendingTab([candidate()])
  const shown = texts(tree)

  const sourceLine = shown.find((t) => t.startsWith('来源会话'))
  assert.ok(sourceLine, 'the card must label its source session')
  assert.match(sourceLine, /i2v 编排器分阶段落地计划/, 'the title is what "来源会话" shows')
  assert.ok(!sourceLine.includes('default-workspace'), 'a filesystem path must never be the source session')

  // The path is still available, but labelled for what it is.
  const locationLine = shown.find((t) => t.startsWith('工作目录'))
  assert.ok(locationLine, 'the working directory is shown under its own label')
  assert.match(locationLine, /default-workspace/)
})

test('a candidate without a title falls back to a usable short session id', async () => {
  const { renderPendingTab } = await loadClient()
  const tree = await renderPendingTab([candidate({ sessionTitle: null })])
  const shown = texts(tree)

  const sourceLine = shown.find((t) => t.startsWith('来源会话'))
  assert.ok(sourceLine, 'the source line is still rendered')
  // The id is `session-<uuid>`: slicing the raw string produced the literal
  // "session-", which identified nothing. The fallback must carry real entropy.
  assert.ok(!/\(session-\)/.test(sourceLine), 'the fallback must never render a bare "session-" prefix')
  assert.match(sourceLine, /未命名会话 \(c53280bb\)/, 'the first uuid group identifies the conversation')
  assert.ok(!sourceLine.includes('default-workspace'), 'the cwd is still not used as the source')
  assert.ok(sourceLine.length < 60, 'a short id prefix, not the full uuid')
})

test('a candidate with neither title nor session id shows no source line at all', async () => {
  const { renderPendingTab } = await loadClient()
  const tree = await renderPendingTab([candidate({ sessionTitle: null, sessionId: null })])
  const shown = texts(tree)

  // A label with nothing usable behind it is worse than no label.
  assert.ok(!shown.some((t) => t.startsWith('来源会话')), 'no empty 来源会话 line')
  assert.ok(!shown.some((t) => t.includes('未命名会话')), 'no untitled placeholder without an id')
})

test('project scope names the resolved project, never a bare cwd', async () => {
  const { renderPendingTab } = await loadClient()
  const tree = await renderPendingTab([candidate({
    scope: 'project',
    resolvedProjectPath: 'C:\\work\\my-repo',
    cwd: 'C:\\work\\my-repo\\packages\\app',
    projects: ['C:\\work\\my-repo'],
  })])
  const shown = texts(tree)

  const projectLine = shown.find((t) => t.startsWith('所属项目'))
  assert.ok(projectLine, 'a project-scoped candidate explains which project it lands in')
  assert.match(projectLine, /my-repo/)
  assert.ok(!projectLine.includes('packages'),
    'the resolved root is shown, not the nested working directory')
  // One path line only: the working directory sat right next to the project
  // root and repeated the same string in the common case.
  assert.ok(!shown.some((t) => t.startsWith('工作目录')), 'the cwd is not repeated beside the project root')
})

test('the card states each fact once: no pill duplicating an editable select', async () => {
  const { renderPendingTab } = await loadClient()
  const tree = await renderPendingTab([candidate({ layer: 'rule', scope: 'user' })])
  const shown = texts(tree)

  // The layer and scope appear as the selects' own options; a header pill
  // repeated them and went stale the moment the user switched the select.
  assert.equal(shown.filter((t) => t === '规则（始终注入）').length, 1, 'the layer is named once')
  assert.equal(shown.filter((t) => t === '全局（所有项目）').length, 1, 'the scope is named once')
  // The chosen project used to be echoed as "<label>: <name>" beside its own
  // select; that echo is gone, so no line starts with the project label.
  assert.ok(!shown.some((t) => /^选择项目:|^所属项目:/.test(t)), 'no echo of the selected project')
})
