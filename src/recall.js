/**
 * Retrieval for memories and rules.
 *
 * The v2 recall split the query on whitespace, which makes Chinese queries
 * almost unmatchable (Chinese sentences have no spaces). This module scores
 * with character bigrams for CJK plus word tokens for Latin text, and weights
 * title > tags/entities > body. Zero dependencies, deterministic, fast enough
 * for a few hundred entries.
 *
 * Pure functions only — no I/O.
 */
import { normalize, normalizeStatus } from './schema.js'

const LATIN_WORD_RE = /[a-z0-9_$]+/g
const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g

export const WEIGHTS = { title: 3, tags: 2.5, entities: 2.5, statement: 1 }

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were',
  'it', 'this', 'that', 'my', 'me', 'i', 'you', 'we', 'our', 'be', 'as', 'at', 'by', 'do', 'does',
])

/**
 * Tokenize a query or document into comparable terms.
 * - Latin: lowercase word tokens (length >= 2, stopwords dropped)
 * - CJK: character bigrams (and single chars for 1-char runs)
 * - Mixed runs such as "Chrome headless 无法启动" keep both halves, so a
 *   Chinese query can still match an English product name and vice versa.
 */
export function tokenize(text) {
  const s = String(text || '').toLowerCase()
  if (!s) return []
  const terms = new Set()

  // Latin words and numbers anywhere in the string.
  for (const word of s.match(LATIN_WORD_RE) || []) {
    if (word.length >= 2 && !STOPWORDS.has(word)) terms.add(word)
  }

  // CJK runs -> bigrams. Splitting into maximal runs first keeps Latin out of
  // the bigrams (a mixed run would otherwise emit junk pairs like "e无").
  for (const run of s.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g) || []) {
    if (run.length === 1) terms.add(run)
    else for (let i = 0; i < run.length - 1; i += 1) terms.add(run.slice(i, i + 2))
  }

  return [...terms]
}

function fieldScore(queryTerms, text, weight) {
  if (!queryTerms.length) return 0
  const hay = normalize(text)
  if (!hay) return 0
  let hits = 0
  for (const term of queryTerms) if (hay.includes(term)) hits++
  if (!hits) return 0
  // Coverage matters more than raw count: a query matching all terms is best.
  return (hits / queryTerms.length) * weight
}

/**
 * Score one entry against a query.
 * Returns 0 when nothing matches, so callers can filter cheaply.
 */
export function scoreEntry(queryTerms, entry) {
  if (!queryTerms.length || !entry) return 0
  let score = fieldScore(queryTerms, entry.title, WEIGHTS.title)
  if (entry.tags?.length) score += fieldScore(queryTerms, entry.tags.join(' '), WEIGHTS.tags)
  if (entry.entities?.length) score += fieldScore(queryTerms, entry.entities.join(' '), WEIGHTS.entities)
  score += fieldScore(queryTerms, entry.text || entry.statement, WEIGHTS.statement)
  return score
}

function recencyBoost(entry, now) {
  const stamp = Date.parse(entry.updatedAt || entry.createdAt || '') || 0
  if (!stamp) return 0
  const days = Math.max(0, (now - stamp) / 86400000)
  // Gentle decay: 1.0 today, ~0.86 after a month.
  return Math.max(0, 0.15 * (1 - days / 180))
}

function usageBoost(entry) {
  const hits = Number(entry.hitCount) || 0
  return Math.min(0.25, hits * 0.03)
}

/**
 * Rank candidate entries by relevance.
 * @param {string} query
 * @param {Array<object>} entries
 * @param {{limit?:number, includeInactive?:boolean, now?:number, minScore?:number}} [options]
 */
export function rank(query, entries, options = {}) {
  const queryTerms = tokenize(query)
  const now = options.now ?? Date.now()
  const limit = Math.max(1, Math.min(200, Number.isFinite(Number(options.limit)) ? Number(options.limit) : 10))
  const minScore = Number.isFinite(Number(options.minScore)) ? Number(options.minScore) : 0
  const list = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && (options.includeInactive || normalizeStatus(e.status) === 'active'),
  )

  const scored = []
  for (const entry of list) {
    let score
    if (!queryTerms.length) {
      // Empty query = "most useful first" listing.
      score = 1
    } else {
      score = scoreEntry(queryTerms, entry)
      if (score <= 0) continue
    }
    score += recencyBoost(entry, now) + usageBoost(entry)
    if (score < minScore) continue
    scored.push({ entry, score })
  }

  scored.sort((a, b) => b.score - a.score
    || String(b.entry.updatedAt || '').localeCompare(String(a.entry.updatedAt || '')))

  return scored.slice(0, limit).map((s) => ({ ...s.entry, score: Number(s.score.toFixed(4)) }))
}

/**
 * Best duplicate / conflict matches for a statement about to be written.
 * Used by the judge so the same idea is not stored twice, and by the review
 * card to show "this would replace …".
 */
export function findRelated(statement, entries, options = {}) {
  const minScore = options.minScore ?? 1.2
  return rank(statement, entries, {
    ...options,
    minScore,
    limit: options.limit || 5,
  })
}
