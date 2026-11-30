import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileNameInlineMinWidth } from './fileNameFit'

test('a short file name stays beside the title only when all of it fits', () => {
  // `max-content` is the browser's own measure, so a name that fits whole is never moved down.
  assert.equal(fileNameInlineMinWidth('Best Shot Go'), 'max-content')
  assert.equal(fileNameInlineMinWidth('ゴルフ練習キット'), 'max-content')
  assert.equal(fileNameInlineMinWidth('Benchy'), 'max-content')
})

test('a long file name needs room for a clear majority of its characters', () => {
  // 30 Latin characters: two thirds is 20, at about 0.55em each.
  assert.equal(fileNameInlineMinWidth('a'.repeat(30)), '11em')
  // 18 wide characters: two thirds is 12, at about 1em each.
  assert.equal(fileNameInlineMinWidth('練'.repeat(18)), '12em')
  // Just past the short-name limit, the limit itself still applies.
  assert.equal(fileNameInlineMinWidth('a'.repeat(13)), '6.6em')
})
