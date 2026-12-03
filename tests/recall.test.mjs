/**
 * Recall quality: the v2 substring scan made Chinese queries nearly
 * unmatchable. These tests pin the behaviour that actually matters.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, rank, findRelated, scoreEntry, WEIGHTS } from '../src/recall.js'
import { makeMemory, makeRule } from '../src/schema.js'

const mem = (text, extra = {}) => makeMemory(text, extra)

test('tokenize splits Chinese into bigrams and keeps Latin words', () => {
  const terms = tokenize('Chrome headless 无法启动')
  assert.ok(terms.includes('chrome'))
  assert.ok(terms.includes('headless'))
  assert.ok(terms.includes('无法'))
  assert.ok(terms.includes('法启'))
  // No junk cross-language bigrams such as "e无".
  assert.ok(!terms.some((t) => /[a-z][\u4e00-\u9fff]|[\u4e00-\u9fff][a-z]/.test(t)))
})

test('tokenize on an empty or punctuation-only query yields nothing', () => {
  assert.deepEqual(tokenize(''), [])
  assert.deepEqual(tokenize('   '), [])
})

test('a Chinese query finds a Chinese memory without spaces', () => {
  const entries = [
    mem('提交信息一律使用中文，不要用英文 summary。', { title: '提交信息语言' }),
    mem('Chrome headless 在沙箱里要完整访问权限才能截图。', { title: '截图链路' }),
  ]
  const hits = rank('提交信息要用中文吗', entries)
  assert.equal(hits.length, 1)
  assert.match(hits[0].text, /中文/)
})

test('an English query finds a Chinese memory through a shared product name', () => {
  const entries = [mem('Chrome headless 在沙箱里要完整访问权限才能截图。', { title: '截图链路' })]
  const hits = rank('chrome headless 截图', entries)
  assert.equal(hits.length, 1)
})

test('title and tags outweigh a chance body mention', () => {
  const byTitle = mem('与主题无关的正文。', { title: '深色主题' })
  const byBody = mem('正文里顺带提到一次深色主题。', { title: '其它' })
  const hits = rank('深色主题', [byTitle, byBody])
  assert.equal(hits[0].title, '深色主题')
  assert.ok(hits[0].score > hits[1].score)
})

test('WEIGHTS is title-heaviest and body-lightest', () => {
  assert.ok(WEIGHTS.title > WEIGHTS.statement)
  assert.equal(WEIGHTS.statement, 1)
})

test('inactive entries are excluded unless asked for', () => {
  const live = mem('部署前必须跑完整测试。', { title: '部署闸门' })
  const dead = { ...mem('部署前必须跑完整测试。', { title: '部署闸门' }), status: 'superseded' }
  assert.equal(rank('部署 测试', [live, dead]).length, 1)
  assert.equal(rank('部署 测试', [live, dead], { includeInactive: true }).length, 2)
})

test('a superseded entry never outranks its successor', () => {
  const dead = { ...mem('用方案甲。', { title: '方案' }), status: 'superseded' }
  const live = mem('用方案乙。', { title: '方案' })
  const hits = rank('方案', [dead, live])
  assert.equal(hits.length, 1)
  assert.match(hits[0].text, /乙/)
})

test('an empty query lists entries instead of returning none', () => {
  const entries = [mem('甲', { title: 'A' }), mem('乙', { title: 'B' })]
  assert.equal(rank('', entries).length, 2)
})

test('limit is clamped into a sane range', () => {
  const entries = Array.from({ length: 5 }, (_, i) => mem(`条目 ${i}`, { title: `T${i}` }))
  assert.equal(rank('', entries, { limit: 0 }).length, 1)
  assert.equal(rank('', entries, { limit: 4 }).length, 4)
  assert.equal(rank('', entries, { limit: 9999 }).length, 5)
})

test('usage history breaks a tie between equally relevant entries', () => {
  const cold = mem('同一条结论。', { title: '结论' })
  const warm = { ...mem('同一条结论。', { title: '结论' }), hitCount: 6 }
  const hits = rank('结论', [cold, warm])
  assert.equal(hits[0].hitCount, 6)
})

test('findRelated surfaces a near-duplicate above the threshold', () => {
  const existing = [mem('所有回复使用中文。', { title: '回复语言' })]
  const related = findRelated('所有回复都使用中文', existing)
  assert.equal(related.length, 1)
  assert.equal(related[0].title, '回复语言')
})

test('findRelated stays quiet for an unrelated statement', () => {
  const existing = [mem('所有回复使用中文。', { title: '回复语言' })]
  assert.deepEqual(findRelated('部署前必须跑完整测试', existing), [])
})

test('rules and memories are scored by the same function', () => {
  const rule = makeRule('禁止使用 any 类型。', { title: '类型约束', category: 'user' })
  assert.ok(scoreEntry(tokenize('any 类型'), rule) > 0)
})

test('score is zero rather than NaN for a malformed entry', () => {
  assert.equal(scoreEntry(tokenize('x'), {}), 0)
  assert.equal(scoreEntry([], mem('正文')), 0)
})
