import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SvgPartRecord } from '@printstream/shared/three-mf'
import type { EditorAddedPart, EditorInstance, EditorInstancePart, EditorState } from './editorModel'
import { standaloneArtwork } from './standaloneArtwork'

const record = (entryPath = '3D/logo.svg'): SvgPartRecord =>
  ({ entryPath, fileName: 'logo.svg', pieceIndex: 0, widthMm: 40, thickness: 2, includeBackground: false })
const saved = (partIndex: number, svgPart?: SvgPartRecord, subtype: string | null = 'normal_part') =>
  ({ partIndex, subtype, ...(svgPart ? { svgPart } : {}) }) as EditorInstancePart
const object = (parts: EditorInstancePart[], bodyRemoved = false) =>
  ({ source: { kind: 'object' }, objectId: 7, parts, bodyRemoved }) as unknown as EditorInstance
const withAdded = (...parts: Array<Partial<EditorAddedPart>>) =>
  ({ plates: [], addedParts: { 7: parts } }) as unknown as EditorState

test('an object that prints one artwork and nothing else is that artwork', () => {
  assert.deepEqual(standaloneArtwork(null, object([saved(3, record())])), { record: record(), hostId: 7, savedPartIndex: 3 })
  // One drawing can be several parts, saved and added alike, and aids do not count.
  const mixed = withAdded({ subtype: 'normal_part', svgPart: record() }, { subtype: 'support_blocker' })
  assert.equal(standaloneArtwork(mixed, object([saved(0, record()), saved(1, undefined, 'modifier_part')]))?.hostId, 7)
  assert.equal(standaloneArtwork(withAdded({ subtype: 'normal_part', svgPart: record() }), object([], true))?.savedPartIndex, null)
})

test('an object that prints anything else is not', () => {
  assert.equal(standaloneArtwork(null, null), null)
  assert.equal(standaloneArtwork(null, object([saved(0, record()), saved(1)])), null)
  assert.equal(standaloneArtwork(null, object([saved(0, record()), saved(1, record('3D/other.svg'))])), null)
  assert.equal(standaloneArtwork(null, object([saved(0, record(), 'negative_part')])), null)
  assert.equal(standaloneArtwork(withAdded({ subtype: 'normal_part', svgPart: record() }), object([])), null, 'a model with artwork on it')
})
