import assert from 'node:assert/strict'
import test from 'node:test'
import { stripDynamicJsonImportAttributes } from './devJsonImportAttributes.js'

test('dynamic JSON imports lose their import attribute for the dev server', () => {
  const source = "const load = { 'ja-JP': () => import('./ja-JP.json', { with: { type: 'json' } }) }"
  assert.equal(stripDynamicJsonImportAttributes(source), "const load = { 'ja-JP': () => import('./ja-JP.json') }")
})

test('static imports and other dynamic imports are left alone', () => {
  assert.equal(stripDynamicJsonImportAttributes("import enUS from './en-US.json' with { type: 'json' }"), null)
  assert.equal(stripDynamicJsonImportAttributes("const view = () => import('./View.tsx')"), null)
})
