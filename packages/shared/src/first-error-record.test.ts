import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { firstErrorRecord } from './first-error-record.js'

const schema = firstErrorRecord(z.string().regex(/^\d+$/), z.string().trim().max(4))

test('accepts what a record accepts, and applies the value schema', () => {
  assert.deepEqual(schema.parse({ 1: ' a ', 2: 'b' }), { 1: 'a', 2: 'b' })
  assert.deepEqual(schema.parse({}), {})
  assert.equal(schema.safeParse(['a']).success, false)
  assert.equal(schema.safeParse(null).success, false)
})

test('reports only the first bad entry, at its own path', () => {
  const wrong = z.object({ map: schema }).safeParse({ map: { 1: 'a', 2: 5, 3: 6, 4: 7 } })
  assert.deepEqual(wrong.error?.issues.map((issue) => [issue.code, issue.path]), [['invalid_type', ['map', '2']]])

  const badKey = schema.safeParse({ one: 'a', two: 'b' })
  assert.deepEqual(badKey.error?.issues.map((issue) => issue.path), [['one']])
})
