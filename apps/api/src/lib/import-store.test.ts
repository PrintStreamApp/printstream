import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { meshToBinaryStl, parseStlMesh } from '@printstream/shared/three-mf'
import { sceneEditImportIds, type SceneEdit } from '@printstream/shared'
import { getStagedImport, heldTriangles, missingStagedImports, resolveSceneEditImports, stageImport } from './import-store.js'
import type { ImportedMesh } from './mesh-import.js'

/** A trivial single-triangle mesh with the given bounds, for staging tests. */
function mesh(maxX: number): ImportedMesh {
  return {
    positions: [0, 0, 0, maxX, 0, 0, 0, maxX, 0],
    indices: [0, 1, 2],
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: maxX, y: maxX, z: 0 } }
  }
}

test('stageImport summarizes a single-solid import as one part named after the import', () => {
  const summary = stageImport({ workspaceId: 't1', name: 'Widget', format: 'stl', mesh: mesh(10), normalize: 'object' })
  assert.equal(summary.parts.length, 1)
  assert.equal(summary.parts[0]?.name, 'Widget')
  assert.equal(summary.parts[0]?.triangleCount, 1)
  assert.equal(summary.triangleCount, 1)
})

test('stageImport reports retained source vertex colours without putting them in the summary', () => {
  const coloured = { ...mesh(10), triangleCornerColors: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255) }
  const summary = stageImport({ workspaceId: 't1', name: 'Coloured', format: 'obj', mesh: coloured, normalize: 'object' })
  assert.equal(summary.sourceColorMode, 'vertex')
  assert.equal('triangleCornerColors' in summary, false, 'large per-corner data stays in the staged record')
})

test('stageImport keeps a coloured model, its colours and its STL on one triangle list', () => {
  // The second triangle names one vertex twice, which the STL the editor reads back cannot hold.
  const coloured: ImportedMesh = {
    ...mesh(10),
    indices: [0, 1, 2, 1, 1, 2, 0, 2, 1],
    triangleCornerColors: Uint8Array.from({ length: 36 }, (_unused, at) => at % 4 === 3 ? 255 : Math.floor(at / 12)),
    sourceColorMode: 'material'
  }
  const summary = stageImport({ workspaceId: 't1', name: 'Coloured', format: '3mf', mesh: coloured, normalize: 'object' })
  assert.equal(summary.triangleCount, 2)
  const staged = getStagedImport(summary.importId, 't1')!.mesh
  assert.deepEqual([staged.triangleCornerColors?.length, staged.triangleCornerColors?.[0], staged.triangleCornerColors?.[12]], [24, 0, 2])
  assert.equal(parseStlMesh(meshToBinaryStl(staged)).indices.length, staged.indices.length)
})

test('stageImport summarizes a multi-solid import as one part per named solid', () => {
  const merged: ImportedMesh = {
    ...mesh(20),
    parts: [
      { name: 'Cylinder', mesh: mesh(10) },
      { name: 'Hole modifier 1', mesh: mesh(5) }
    ]
  }
  const summary = stageImport({ workspaceId: 't1', name: 'CHM Cylinder', format: 'step', mesh: merged, normalize: 'object' })
  assert.deepEqual(summary.parts.map((part) => part.name), ['Cylinder', 'Hole modifier 1'])
  assert.equal(summary.parts.length, 2)
})

// The store normalises a whole OBJECT to the editor's pivot convention (XY centre on the origin,
// lowest point at z = 0) so its `position` places its own centre and the rotate gizmo pivots there
// rather than at whatever point the file's exporter chose.
test('stageImport rebases an object import to the editor pivot', () => {
  const summary = stageImport({ workspaceId: 't1', name: 'Widget', format: 'stl', mesh: mesh(10), normalize: 'object' })
  assert.deepEqual(summary.bounds.min, { x: -5, y: -5, z: 0 })
  assert.deepEqual(summary.bounds.max, { x: 5, y: 5, z: 0 })
})

// And must NOT touch a PART. An added part is centred on every axis by `primitivePartSoup` and then
// placed by that single point inside its host (`addedPartDropPosition` drops a helper volume at the
// host's centre), so flooring its Z would bury it half its own height above where the user put it,
// invisibly, since a helper volume is translucent and never prints. Both shapes go through this one
// entry point and nothing about the bytes tells them apart, which is why the caller states it.
test('stageImport leaves a part import exactly as staged', () => {
  const summary = stageImport({ workspaceId: 't1', name: 'Blocker', format: 'stl', mesh: mesh(10), normalize: 'part' })
  assert.deepEqual(summary.bounds.min, { x: 0, y: 0, z: 0 })
  assert.deepEqual(summary.bounds.max, { x: 10, y: 10, z: 0 })
})

test('part mesh replacements resolve both their host and replacement imports', () => {
  const workspaceId = 'part-replacement'
  const host = stageImport({ workspaceId, name: 'Assembly', format: 'stl', mesh: mesh(10), normalize: 'object' })
  const replacement = stageImport({ workspaceId, name: 'Simplified', format: 'stl', mesh: mesh(5), normalize: 'part' })
  const imports = resolveSceneEditImports(workspaceId, {
    plates: [{ index: 1 }],
    instances: [{
      importId: host.importId,
      plateIndex: 1,
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      filamentId: null
    }],
    importPartMeshReplacements: [{
      importId: host.importId,
      partIndex: 0,
      meshImportId: replacement.importId
    }]
  })

  assert.deepEqual(new Set(imports.map((entry) => entry.importId)), new Set([host.importId, replacement.importId]))
})

/** An edit in which every kind of reference names an import of its own. */
test('an edit brings in every mesh the bake will ask for', () => {
  const workspaceId = 'every-reference'
  const stage = (name: string) => stageImport({ workspaceId, name, format: 'stl', mesh: mesh(10), normalize: 'part' }).importId
  const ids = { placed: stage('placed'), part: stage('part'), simplified: stage('simplified'), solid: stage('solid') }
  const edit = {
    plates: [{ index: 1 }],
    instances: [{ importId: ids.placed }],
    addedParts: [{ objectId: 1, meshImportId: ids.part }],
    partMeshReplacements: [{ objectId: 1, partIndex: 0, meshImportId: ids.simplified }],
    importPartMeshReplacements: [{ importId: ids.placed, partIndex: 0, meshImportId: ids.solid }]
  } as unknown as SceneEdit
  const resolved = resolveSceneEditImports(workspaceId, edit).map((entry) => entry.importId)
  assert.deepEqual(resolved.sort(), Object.values(ids).sort())
  assert.deepEqual(new Set(resolved), sceneEditImportIds(edit))
})

test('an import that was dropped can be put back under its own id, by its own workspace only', () => {
  const importId = randomUUID()
  assert.deepEqual(missingStagedImports([importId, importId], 'owner'), [importId])
  const restaged = stageImport({ workspaceId: 'owner', name: 'Widget', format: 'stl', mesh: mesh(10), normalize: 'part', importId })
  assert.equal(restaged.importId, importId)
  assert.deepEqual(missingStagedImports([importId], 'owner'), [])
  assert.deepEqual(missingStagedImports([importId], 'someone-else'), [importId])
  assert.throws(() => stageImport({ workspaceId: 'someone-else', name: 'Other', format: 'stl', mesh: mesh(5), normalize: 'part', importId }))
  assert.equal(getStagedImport(importId, 'owner')?.name, 'Widget')
})

test('an assembly counts for its solids as well as for the merged mesh', () => {
  assert.equal(heldTriangles(mesh(10)), 1)
  assert.equal(heldTriangles({ ...mesh(10), parts: [{ name: 'A', mesh: mesh(1) }, { name: 'B', mesh: mesh(2) }] }), 3)
  const lone = mesh(10)
  lone.parts = [{ name: 'Only', mesh: lone }]
  assert.equal(heldTriangles(lone), 1)
})
