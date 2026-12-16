import assert from 'node:assert/strict'
import test from 'node:test'
import { exceedsJsonLimits, type JsonLimits } from './json-limits.js'

const exceeds = (document: string, limits: Partial<JsonLimits>): boolean => exceedsJsonLimits(Buffer.from(document), {
  maxArrayItems: 1_000,
  maxObjectEntries: 1_000,
  maxContainers: 1_000,
  ...limits
})

test('counts array items, object entries and containers separately', () => {
  const document = JSON.stringify({ ids: [1, 2, 3], nested: { a: [4], b: { c: 5 } } })
  assert.equal(exceeds(document, { maxArrayItems: 4, maxObjectEntries: 5, maxContainers: 5 }), false)
  assert.equal(exceeds(document, { maxArrayItems: 3 }), true)
  assert.equal(exceeds(document, { maxObjectEntries: 4 }), true)
  assert.equal(exceeds(document, { maxContainers: 4 }), true)
})

test('counts across all arrays, not for each one', () => {
  assert.equal(exceeds('[[1,2],[3,4],[5,6]]', { maxArrayItems: 9 }), false)
  assert.equal(exceeds('[[1,2],[3,4],[5,6]]', { maxArrayItems: 8 }), true)
})

test('ignores punctuation inside strings', () => {
  const document = JSON.stringify({ text: ',[{"\\",[[,,', 'key,[\\"': '\\', other: '造形、[キュー],' })
  assert.equal(exceeds(document, { maxArrayItems: 0, maxObjectEntries: 3, maxContainers: 1 }), false)
})

test('refuses nesting no real document reaches', () => {
  const nested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth)
  assert.equal(exceeds(nested(200), {}), false)
  assert.equal(exceeds(nested(300), {}), true)
})

test('reads invalid documents to their end without failing', () => {
  for (const document of ['', ']]]]', '"unterminated', '"\\', '{"a":']) assert.equal(exceeds(document, {}), false)
})
