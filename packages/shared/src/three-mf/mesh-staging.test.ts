import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImportedMesh } from './imported-mesh.js'
import { extractThreeMfImportMesh, type ThreeMfImportSource } from './mesh-extract.js'
import { parseGltfMesh } from './mesh-gltf.js'
import { parseObjMesh } from './mesh-obj.js'
import { prepareStagedImportMesh } from './mesh-staging.js'
import { mergeImportedMeshes, meshToBinaryStl, parseStlMesh } from './mesh-stl.js'
import { buildImportedColorPaint, quantizeTriangleCornerColors } from './source-color-paint.js'
import { sourceColorChannels } from './source-color-bytes.js'

/**
 * What the colour dialog and the viewport receive: the staged mesh read back from its binary STL.
 * The staged mesh, its colours and this must describe the same triangles, in the same order.
 */
function assertSameTrianglesAsStl(mesh: ImportedMesh): void {
  const fromStl = parseStlMesh(meshToBinaryStl(mesh))
  assert.equal(fromStl.indices.length, mesh.indices.length, 'the STL reader keeps every staged triangle')
  assert.equal(mesh.triangleCornerColors?.length, mesh.indices.length * 4, 'one colour per staged corner')

  const corner = (target: ImportedMesh, at: number) =>
    [0, 1, 2].map((axis) => Math.fround(target.positions[target.indices[at]! * 3 + axis]!))
  for (let at = 0; at < mesh.indices.length; at += 1) assert.deepEqual(corner(fromStl, at), corner(mesh, at))

  // The two calls that used to throw "Source colour labels do not match the mesh".
  const quantized = quantizeTriangleCornerColors(sourceColorChannels(mesh.triangleCornerColors!), 'auto')
  assert.doesNotThrow(() => buildImportedColorPaint(fromStl, quantized.labels, quantized.clusters.map((_cluster, index) => index + 1), 1))
}

const source = (xml: string): ThreeMfImportSource => ({
  readEntryText: async (entryPath) => entryPath === '3D/3dmodel.model' ? xml : null,
  readPlateIndexes: async () => { throw new Error('no Bambu metadata') },
  readScene: async () => { throw new Error('no Bambu metadata') }
})

/** A red tetrahedron with one more (green) triangle, and optionally one more vertex. */
function colouredTetrahedron(extraVertex: string, extraTriangle: string): ThreeMfImportSource {
  return source(`<model unit="millimeter"><resources>
    <m:colorgroup id="5"><m:color color="#FF0000"/><m:color color="#00FF00"/></m:colorgroup>
    <object id="1" type="model" pid="5" pindex="0"><mesh>
      <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/>${extraVertex}</vertices>
      <triangles>
        <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/>${extraTriangle}
        <triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/>
      </triangles>
    </mesh></object>
  </resources><build><item objectid="1"/></build></model>`)
}

const collapsingTriangles: Record<string, ThreeMfImportSource> = {
  'names one vertex twice': colouredTetrahedron('', '<triangle v1="1" v2="1" v3="3" pid="5" p1="1"/>'),
  'spans two vertices at one position': colouredTetrahedron('<vertex x="10" y="0" z="0"/>', '<triangle v1="1" v2="4" v3="3" pid="5" p1="1"/>'),
  'spans two vertices closer than an STL can tell apart': colouredTetrahedron('<vertex x="10.0000000001" y="0" z="0"/>', '<triangle v1="1" v2="4" v3="3" pid="5" p1="1"/>')
}

for (const [what, file] of Object.entries(collapsingTriangles)) {
  test(`a coloured 3MF whose triangle ${what} stages the triangles its STL keeps`, async () => {
    const mesh = await extractThreeMfImportMesh(file)
    assert.equal(mesh.indices.length / 3, 5, 'the file has five triangles')
    prepareStagedImportMesh(mesh, 'object')
    // The collapsed triangle sat in the MIDDLE, so the colours after it had to move up with theirs.
    assert.equal(mesh.indices.length / 3, 4)
    assert.deepEqual(Array.from(mesh.triangleCornerColors!.subarray(0, 3)), [255, 0, 0])
    assert.ok(!Array.from(mesh.triangleCornerColors!).some((_byte, at) => at % 4 === 1 && mesh.triangleCornerColors![at] === 255),
      'the green triangle is gone, with its colour')
    assertSameTrianglesAsStl(mesh)
  })
}

test('a coloured OBJ with two vertices closer than an STL can tell apart stages what its STL keeps', () => {
  const mesh = parseObjMesh(new TextEncoder().encode([
    'v 0 0 0 1 0 0', 'v 10 0 0 1 0 0', 'v 0 10 0 1 0 0', 'v 0 0 10 1 0 0', 'v 10.0000000001 0 0 0 1 0',
    'f 1 3 2', 'f 2 5 4', 'f 1 2 4', 'f 2 3 4', 'f 1 4 3'
  ].join('\n')))
  assert.equal(mesh.indices.length / 3, 5, 'the parser welds exact positions only, so it keeps the sliver')
  prepareStagedImportMesh(mesh, 'object')
  assert.equal(mesh.indices.length / 3, 4)
  assertSameTrianglesAsStl(mesh)
})

test('a coloured glTF with two vertices closer than an STL can tell apart stages what its STL keeps', () => {
  // Ten metres from the origin, two neighbouring 32-bit values are one value in millimetres.
  const near = 1 + 2 ** -23
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, near, 0, 0])
  const indices = new Uint16Array([0, 2, 1, 1, 4, 3, 0, 1, 3, 1, 2, 3, 0, 3, 2])
  const buffer = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)])
  const mesh = parseGltfMesh(new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [10, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 5, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 15, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength }
    ],
    buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${buffer.toString('base64')}` }]
  })))
  assert.equal(mesh.indices.length / 3, 5)
  // Staged as a part, which is not moved, so the two vertices stay where an STL merges them.
  prepareStagedImportMesh(mesh, 'part')
  assert.equal(mesh.indices.length / 3, 4)
  assertSameTrianglesAsStl(mesh)
})

test('a solid made only of collapsed triangles is left out, and the others keep their place', () => {
  const solid = (offset: number, height: number, red: number): ImportedMesh => ({
    positions: [offset, 0, 0, offset + 10, 0, 0, offset, height, 0],
    indices: [0, 1, 2],
    bounds: { min: { x: offset, y: 0, z: 0 }, max: { x: offset + 10, y: height, z: 0 } },
    triangleCornerColors: Uint8Array.from({ length: 12 }, (_unused, at) => at % 4 === 0 ? red : at % 4 === 3 ? 255 : 0),
    sourceColorMode: 'material'
  })
  const parts = [solid(0, 10, 10), solid(20, 1e-50, 20), solid(40, 10, 30)].map((mesh, index) => ({ name: `Solid ${index}`, mesh }))
  const mesh: ImportedMesh = { ...mergeImportedMeshes(parts.map((part) => part.mesh)), parts }
  prepareStagedImportMesh(mesh, 'part')
  assert.deepEqual(mesh.parts?.map((part) => part.name), ['Solid 0', 'Solid 2'])
  assert.deepEqual(mesh.parts?.map((part) => part.mesh.triangleCornerColors?.[0]), [10, 30])
  assert.deepEqual([mesh.triangleCornerColors?.[0], mesh.triangleCornerColors?.[12]], [10, 30])
  assertSameTrianglesAsStl(mesh)
})

test('a model without colours keeps every triangle its parser gave it', async () => {
  const plain = source(`<model unit="millimeter"><resources><object id="1" type="model"><mesh>
    <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
    <triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="1" v2="1" v3="2"/></triangles>
  </mesh></object></resources><build><item objectid="1"/></build></model>`)
  const mesh = await extractThreeMfImportMesh(plain)
  prepareStagedImportMesh(mesh, 'object')
  assert.equal(mesh.indices.length / 3, 2)
})
