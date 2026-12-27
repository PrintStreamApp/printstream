/** A new object that is a text keeps what it was typed from, on its only part, as BambuStudio writes it. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildEditedThreeMfDocuments, NEW_PROJECT_MODEL_SETTINGS_XML, NEW_PROJECT_MODEL_XML, type ImportedObjectInput
} from './bake-documents.js'
import { sceneEditSchema } from '../slicing.js'
import { defaultTextInfo, parseTextInfo } from './text-info.js'

const mesh = { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2], bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } } }
const at = { x: 0, y: 0, z: 0 }

test('the record is written inside the part of that object alone', () => {
  const textInfo = { ...defaultTextInfo('A & B', 'DejaVu Sans'), thickness: 3 }
  const place = (importId: string) => ({ importId, plateIndex: 1, position: at, rotation: at, scale: { x: 1, y: 1, z: 1 }, filamentId: 1 })
  const edit = sceneEditSchema.parse({
    plates: [{ index: 1 }], instances: [place('sign'), place('cube')], importTextInfos: [{ importId: 'sign', textInfo }]
  })
  const imports: ImportedObjectInput[] = [{ importId: 'sign', name: 'A & B', mesh }, { importId: 'cube', name: 'Cube', mesh }]
  const { modelSettingsXml } = buildEditedThreeMfDocuments(NEW_PROJECT_MODEL_XML, NEW_PROJECT_MODEL_SETTINGS_XML, null, edit, imports)

  const parts = [...modelSettingsXml.matchAll(/<part\b[\s\S]*?<\/part>/g)].map(([part]) => part)
  assert.equal(parts.length, 2)
  const record = /<text_info\b[^>]*\/>/.exec(parts[0]!)
  assert.ok(record)
  assert.deepEqual([parseTextInfo(record[0])?.text, parseTextInfo(record[0])?.thickness], ['A & B', 3])
  assert.doesNotMatch(parts[1]!, /text_info/)
})
