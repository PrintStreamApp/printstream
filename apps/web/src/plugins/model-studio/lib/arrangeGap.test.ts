import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrangeGap } from './arrangeGap'
import type { EditorInstance } from './editorModel'

const model = (objectId: number) => ({ key: String(objectId), objectId, source: { kind: 'object' } }) as EditorInstance
const settings = (project: Record<string, string>, own: Record<string, Record<string, string>> = {}, process: Record<string, string> = {}) =>
  ({ value: own, globalOverrides: project, readProjectConfig: () => process })

test('the automatic gap makes room for supports', () => {
  const models = [model(1), model(2)]
  assert.equal(arrangeGap(models, null, 0), 6)
  assert.equal(arrangeGap(models, settings({}, {}, { enable_support: '0', support_type: 'tree(auto)' }), 0), 6)
  assert.equal(arrangeGap(models, settings({ enable_support: '1' }, {}, { support_type: 'tree(auto)' }), 0), 24)
  assert.equal(arrangeGap(models, settings({ enable_support: '1', support_type: 'normal(auto)' }), 0), 12)
  assert.equal(arrangeGap(models, settings({ enable_support: '1' }), 0), 12, 'no type stated is a normal one')
  assert.equal(arrangeGap(models, settings({}, { 2: { enable_support: '1', support_type: 'normal(manual)' } }), 0), 6, 'only one of two')
  assert.equal(arrangeGap(models, settings({}, { 2: { enable_support: '1', support_type: 'tree(manual)' } }), 0), 24, 'one tree sets the plate')
})

test('a gap the user chose is kept whatever the supports', () => {
  assert.equal(arrangeGap([model(1)], settings({ enable_support: '1', support_type: 'tree(auto)' }), 3), 3)
})
