#!/usr/bin/env node
/**
 * Run the whole test suite without relying on the shell, the CLI's glob parsing,
 * or child processes.
 *
 * Why this exists (each line is a failure that actually happened):
 *
 * - `node --test tests/` — a bare directory argument is not a filter, it is a
 *   single path to load. The CJS loader tried `require('…/tests')` and died with
 *   MODULE_NOT_FOUND before a single test body ran (`tests 1, pass 0, fail 1`).
 *   CI stayed red for a push while every local single-file run was green.
 * - `node --test tests/*.test.mjs` — works only when the *shell* expands the
 *   glob. bash does; `cmd.exe` does not and reports `Could not find
 *   'tests/card-display.test.mjs'`. A CI command that depends on the caller's
 *   shell is a command that breaks the day the image changes.
 * - `node --test` with no arguments — Node discovers `**\/*.test.mjs` itself and
 *   this also works, but a green run of zero tests looks exactly like a green run
 *   of all of them. A rename that stops files matching would pass silently.
 *
 * So: discover the files here with `fs`, run them in ONE process through the
 * `node:test` runtime API, and fail loudly when nothing ran.
 *
 * `isolation: 'none'` — the suite shares one process instead of one child per
 * file. Two reasons: the child-per-file launcher cannot start in restricted
 * sandboxes (`spawn EPERM`), and the tests already isolate themselves (each one
 * gets its own `mkdtemp` home and imports `index.js` with a fresh query string),
 * so process isolation buys nothing here.
 *
 * Usage: node scripts/run-tests.mjs [--verbose]
 */
import { readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const testDir = join(root, 'tests')
const verbose = process.argv.includes('--verbose')

/** Every `*.test.mjs` under `tests/`, recursively, in a stable order. */
function discover(dir) {
  const found = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.test.mjs')) found.push(full)
    }
  }
  walk(dir)
  return found.sort()
}

const files = discover(testDir)
if (files.length === 0) {
  console.error(`FAIL no test files found under ${relative(root, testDir)}`)
  console.error('A green run of zero tests is not a pass; check the discovery pattern.')
  process.exit(1)
}

console.log(`Running ${files.length} test files`)
for (const file of files) console.log(`  ${relative(root, file)}`)
console.log('')

const failures = []
let passed = 0

// `run()` returns an async-iterable event stream. Awaiting `'end'` instead of
// iterating leaves the stream unsettled and the process exits on an unsettled
// top-level await (exit 13) with no results printed.
const stream = run({ files, isolation: 'none', concurrency: 1 })

for await (const event of stream) {
  const type = event?.type || event?.name
  if (type === 'test:pass') {
    passed += 1
    if (verbose) console.log(`ok   ${event.data?.name || '?'}`)
  }
  if (type === 'test:fail') {
    const name = event.data?.name || '?'
    const error = event.data?.details?.error
    const where = event.data?.file ? relative(root, event.data.file) : ''
    failures.push({ name, where, error })
    console.log(`FAIL ${name}${where ? `  (${where})` : ''}`)
    if (error?.message) {
      for (const line of String(error.message).split('\n').slice(0, 6)) console.log(`     ${line}`)
    }
  }
}

console.log('')
if (failures.length > 0) {
  console.error(`${passed} passed, ${failures.length} failed`)
  process.exit(1)
}

console.log(`${passed} passed, 0 failed across ${files.length} files`)
