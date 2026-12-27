import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTrayColor, parseTrayColors, parseTrayOpacity } from './tray-colors.js'

test('parseTrayColor normalizes printer RGBA values and drops transparent/unset colors', () => {
  assert.equal(parseTrayColor('FFFFFFFF'), '#FFFFFF')
  assert.equal(parseTrayColor('ff6a13ff'), '#FF6A13')
  assert.equal(parseTrayColor('00000000'), null)
  assert.equal(parseTrayColor('000000'), null)
})

test('parseTrayColors keeps ordered unique multi-color palettes and falls back to the primary color', () => {
  assert.deepEqual(
    parseTrayColors(['FFFFFFFF', '9CDBD9FF', 'FFFFFFFF'], '#FFFFFF'),
    ['#FFFFFF', '#9CDBD9']
  )
  assert.deepEqual(parseTrayColors(null, '#00AE42'), ['#00AE42'])
  assert.deepEqual(parseTrayColors([], null), [])
})

test('only a translucent colour has an opacity', () => {
  assert.equal(parseTrayOpacity('FF6A1380'), 0.5)
  assert.equal(parseTrayOpacity('FF6A1301'), 0.01)
  for (const value of ['FF6A13FF', 'FF6A13', 'FF6A1300', '00000000', null]) assert.equal(parseTrayOpacity(value), undefined, String(value))
})
