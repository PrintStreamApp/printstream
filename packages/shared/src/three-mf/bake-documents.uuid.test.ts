/** Saving works on a site served over plain HTTP, where browsers leave out `crypto.randomUUID`. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildEditedThreeMfDocuments, NEW_PROJECT_MODEL_SETTINGS_XML, NEW_PROJECT_MODEL_XML, type ImportedObjectInput
} from './bake-documents.js'
import { sceneEditSchema } from '../slicing.js'

const mesh = { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2], bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } } }
const at = { x: 0, y: 0, z: 0 }

test('a project that needs ids gets them without crypto.randomUUID', () => {
  // BambuStudio projects declare the production extension, which asks for an id on every new element.
  const base = NEW_PROJECT_MODEL_XML.replace('<model ', '<model requiredextensions="p" ')
  assert.notEqual(base, NEW_PROJECT_MODEL_XML)
  const edit = sceneEditSchema.parse({
    plates: [{ index: 1 }],
    instances: [{ importId: 'cube', plateIndex: 1, position: at, rotation: at, scale: { x: 1, y: 1, z: 1 }, filamentId: 1 }]
  })
  const imports: ImportedObjectInput[] = [{ importId: 'cube', name: 'Cube', mesh }]

  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID')
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true })
  try {
    const { modelXml } = buildEditedThreeMfDocuments(base, NEW_PROJECT_MODEL_SETTINGS_XML, null, edit, imports)
    const ids = [...modelXml.matchAll(/p:UUID="([0-9a-f-]{36})"/g)].map(([, id]) => id)
    assert.ok(ids.length >= 2)
    assert.equal(new Set(ids).size, ids.length)
  } finally {
    if (original) Object.defineProperty(globalThis.crypto, 'randomUUID', original)
    else delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID
  }
})
