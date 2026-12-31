import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProcessConfig } from '@printstream/shared'
import { arrangeItemMaterials, type ArrangeMaterialSources } from './arrangeItemMaterials'
import { supportPaintKey, type EditorInstance, type EditorPlate, type EditorState } from './editorModel'
import { encodeWholeTriangleColorState } from './supportPaint'

function model(filamentId: number | null, parts: Array<{ filamentId: number | null; subtype?: string }>): EditorInstance {
  return {
    key: 'model', source: { kind: 'object' }, objectId: 7, filamentId,
    parts: parts.map((part, index) => ({
      entryPath: 'a.model', componentObjectId: index + 1, partIndex: index, filamentId: part.filamentId, subtype: part.subtype ?? null
    }))
  } as unknown as EditorInstance
}

function sources(extra: Partial<ArrangeMaterialSources> = {}): ArrangeMaterialSources {
  return {
    state: { plates: [{ instances: [] } as unknown as EditorPlate] } as EditorState,
    projectMaterials: [{ id: 1, label: 'PLA' }, { id: 2, label: 'ABS' }, { id: 3, label: 'PVA' }],
    sourceFilaments: [],
    sourcePaintByMesh: undefined,
    processSettings: null,
    ...extra
  }
}

const typesOf = (instance: EditorInstance, from: ArrangeMaterialSources = sources()): string[] =>
  arrangeItemMaterials(instance, from).map((material) => material.type).sort()

test('only the printed parts count: no modifier, and not the object when every part has its own', () => {
  assert.deepEqual(typesOf(model(2, [{ filamentId: 2 }, { filamentId: 1, subtype: 'modifier_part' }])), ['ABS'])
  assert.deepEqual(typesOf(model(1, [{ filamentId: 2 }])), ['ABS'])
  assert.deepEqual(typesOf(model(1, [{ filamentId: 2 }, { filamentId: null }])), ['ABS', 'PLA'], 'a part without one prints with the object\'s')
  assert.deepEqual(typesOf(model(null, [{ filamentId: null }])), ['PLA'], 'and without either with the first')
})

test('colours painted on a printed part count, from this session and from the opened file', () => {
  const instance = model(1, [{ filamentId: 1 }])
  const state = sources().state
  const painted = { ...state, colorPaint: { [supportPaintKey(7, 1)]: { 0: encodeWholeTriangleColorState(2)! } } }
  assert.deepEqual(typesOf(instance, sources({ state: painted })), ['ABS', 'PLA'])

  const sourcePaintByMesh = new Map([['a.model:1', new Set([2])]])
  assert.deepEqual(typesOf(instance, sources({ sourcePaintByMesh })), ['ABS', 'PLA'])
  // The file's paint names materials by the file's numbers.
  const replaced = { ...state, baseFilamentIds: { 2: 3 } }
  assert.deepEqual(typesOf(instance, sources({ state: replaced, sourcePaintByMesh })), ['PLA', 'PVA'])
})

test('a filament changed to a support material is no longer the type the file had', () => {
  const instance = model(1, [{ filamentId: 1 }])
  const typeOf = (label: string) => typesOf(instance, sources({
    projectMaterials: [{ id: 1, label }], sourceFilaments: [{ id: 1, filamentType: 'ABS' }]
  }))
  assert.deepEqual(typeOf('PLA-S'), ['PLA-S'])
  assert.deepEqual(typeOf('Bambu ABS'), ['ABS'], 'a product name still reads the file')
})

test('support filaments count where supports are on, the object\'s own settings first', () => {
  const instance = model(1, [{ filamentId: 1 }])
  const settings = (
    object: Record<string, string>, global: Record<string, string>, stored: Record<string, string> = {}
  ): ArrangeMaterialSources => sources({
    processSettings: { value: { 7: object }, globalOverrides: global, readProjectConfig: () => stored as ProcessConfig }
  })
  assert.deepEqual(typesOf(instance, settings({}, { support_interface_filament: '3' })), ['PLA'], 'supports are off')
  assert.deepEqual(typesOf(instance, settings({}, { enable_support: '1', support_interface_filament: '3' })), ['PLA', 'PVA'])
  assert.deepEqual(typesOf(instance, settings({ enable_support: '0' }, { enable_support: '1', support_filament: '2' })), ['PLA'])
  assert.deepEqual(typesOf(instance, settings({ support_filament: '0' }, { support_filament: '2' }, { enable_support: '1' })), ['PLA'], '0 is whatever is being printed')
  assert.deepEqual(typesOf(instance, settings({}, {}, { enable_support: '1', support_filament: '2' })), ['ABS', 'PLA'], 'from the process itself')
})

test('a filament chosen for walls or infill counts, the part\'s own setting first', () => {
  const instance = model(1, [{ filamentId: 1 }])
  const processSettings = { value: {}, globalOverrides: { wall_filament: '2' } }
  assert.deepEqual(typesOf(instance, sources({ processSettings })), ['ABS', 'PLA'])
  const state = { ...sources().state, partProcessOverrides: { '7:0': { wall_filament: '0' } } }
  assert.deepEqual(typesOf(instance, sources({ state, processSettings })), ['PLA'])
})
