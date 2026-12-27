/** Which file a mesh came from: read as BambuStudio writes it, and written so that it is read back. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildEditedThreeMfDocuments, NEW_PROJECT_MODEL_SETTINGS_XML, NEW_PROJECT_MODEL_XML, type ImportedObjectInput
} from './bake-documents.js'
import { sceneEditSchema } from '../slicing.js'
import { meshSourceMetadata, readMeshSource, type MeshSource } from './mesh-source.js'
import { prepareStagedImportMesh, stagedSourceOffset } from './mesh-staging.js'
import type { ImportedMesh } from './imported-mesh.js'

const studioPart = (extra = '') => `<part id="2" subtype="normal_part">
      <metadata key="name" value="lid.stl"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <metadata key="source_file" value="lid &amp; box.stl"/>
      <metadata key="source_object_id" value="0"/>
      <metadata key="source_volume_id" value="0"/>
      <metadata key="source_offset_x" value="128"/>
      <metadata key="source_offset_y" value="-3.5"/>
      <metadata key="source_offset_z" value="1e-05"/>
      ${extra}
    </part>`

test('a part saved by BambuStudio says where its file drew it', () => {
  assert.deepEqual(readMeshSource(studioPart()), { file: 'lid & box.stl', offset: { x: 128, y: -3.5, z: 0.00001 } })
})

test('a part converted from inches, and one with no file, say nothing that can be used', () => {
  assert.equal(readMeshSource(studioPart('<metadata key="source_in_inches" value="1"/>')), null)
  assert.equal(readMeshSource('<part id="1"><metadata key="source_offset_x" value="1"/></part>'), null)
})

test('the offset is written without an exponent or a negative zero', () => {
  const lines = meshSourceMetadata({ file: 'a"b.stl', offset: { x: -1e-9, y: 0.1 + 0.2, z: 5 } })
  assert.deepEqual(lines.slice(1).map((line) => /value="([^"]*)"/.exec(line)![1]), ['0', '0.3', '5'])
  assert.equal(readMeshSource(lines.join('\n'))?.file, 'a"b.stl')
})

const triangle = (): ImportedMesh => ({
  positions: [10, 0, 2, 20, 0, 2, 10, 10, 2], indices: [0, 1, 2],
  bounds: { min: { x: 10, y: 0, z: 2 }, max: { x: 20, y: 10, z: 2 } }
})

test('staging a whole object records how far it was moved, unless the file does not say where it was', () => {
  const mesh = triangle()
  prepareStagedImportMesh(mesh, 'object')
  assert.deepEqual(stagedSourceOffset(mesh), { sourceOffset: { x: 15, y: 5, z: 2 } })
  assert.deepEqual(stagedSourceOffset(triangle()), { sourceOffset: { x: 0, y: 0, z: 0 } })

  const unknown = { ...triangle(), sourceOffset: null }
  prepareStagedImportMesh(unknown, 'object')
  assert.deepEqual(stagedSourceOffset(unknown), {})
})

test('a save writes the record into the part it belongs to: a body, a solid and an added part', () => {
  const at = { x: 0, y: 0, z: 0 }
  const source = (file: string, x: number): MeshSource => ({ file, offset: { x, y: 0, z: 0 } })
  const place = (importId: string) => ({ importId, plateIndex: 1, position: at, rotation: at, scale: { x: 1, y: 1, z: 1 }, filamentId: 1 })
  const edit = sceneEditSchema.parse({
    plates: [{ index: 1 }],
    instances: [place('box'), place('assembly')],
    importMeshSources: [
      { importId: 'box', partIndex: 0, meshSource: source('box.stl', 1) },
      { importId: 'assembly', partIndex: 1, meshSource: source('all.step', 2) }
    ],
    addedParts: [{
      importId: 'box', meshImportId: 'tab', subtype: 'normal_part', name: 'Tab', matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      meshSource: source('tab.stl', 3)
    }]
  })
  const imports: ImportedObjectInput[] = [
    { importId: 'box', name: 'Box', mesh: triangle() },
    { importId: 'tab', name: 'Tab', mesh: triangle() },
    { importId: 'assembly', name: 'Both', mesh: triangle(), parts: [{ name: 'One', mesh: triangle() }, { name: 'Two', mesh: triangle() }] }
  ]
  const { modelSettingsXml } = buildEditedThreeMfDocuments(NEW_PROJECT_MODEL_XML, NEW_PROJECT_MODEL_SETTINGS_XML, null, edit, imports)

  const byName = new Map([...modelSettingsXml.matchAll(/<part\b[\s\S]*?<\/part>/g)]
    .map(([part]) => [/key="name" value="([^"]*)"/.exec(part)![1]!, readMeshSource(part)]))
  assert.deepEqual(Object.fromEntries(byName), {
    Box: source('box.stl', 1), Tab: source('tab.stl', 3), One: null, Two: source('all.step', 2)
  })
})
