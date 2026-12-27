import assert from 'node:assert/strict'
import test from 'node:test'
import { hasThreeMfColors, parseThreeMfColorGroups, readThreeMfMeshColors } from './mesh-3mf-colors.js'
import { extractThreeMfImportMesh, type ThreeMfImportSource } from './mesh-extract.js'

const RESOURCES = `
  <basematerials id="1">
    <base name="Red" displaycolor="#FF0000FF"/>
    <base name="Blue" displaycolor="#0000FF"/>
  </basematerials>
  <m:colorgroup id="2"><m:color color="#00FF00"/><m:color color="#FFFFFF80"/></m:colorgroup>
  <m:compositematerials id="3" matid="1" matindices="0 1">
    <m:composite values="0.5 0.5"/>
    <m:composite values="1 0"/>
  </m:compositematerials>
  <m:texture2dgroup id="9" texid="8"><m:tex2coord u="0" v="0"/></m:texture2dgroup>
  <m:multiproperties id="4" pids="1 9 2">
    <m:multi pindices="0 0 1"/>
    <m:multi pindices="1 0"/>
  </m:multiproperties>`

test('the four kinds of 3MF colour resource resolve to one colour per entry', () => {
  const groups = parseThreeMfColorGroups([RESOURCES])
  assert.equal(hasThreeMfColors(groups), true)
  assert.deepEqual(groups.get(1), [[1, 0, 0], [0, 0, 1]])
  assert.deepEqual(groups.get(2), [[0, 1, 0], [1, 1, 1]])
  // Half red and half blue; then red alone.
  assert.deepEqual(groups.get(3), [[0.5, 0, 0.5], [1, 0, 0]])
  // The colour group is the top layer; the texture layer between has no colour and is skipped.
  // A missing index means the first entry.
  assert.deepEqual(groups.get(4), [[1, 1, 1], [0, 1, 0]])
  assert.equal(hasThreeMfColors(parseThreeMfColorGroups(['<resources/>'])), false)
})

test('a triangle takes its own property, else its object\'s, else grey', () => {
  const groups = parseThreeMfColorGroups([RESOURCES])
  const red = [255, 0, 0, 255]
  const blue = [0, 0, 255, 255]
  const grey = [128, 128, 128, 255]
  const read = (triangle: string | null, object: string) =>
    readThreeMfMeshColors(groups, 1, triangle === null ? null : [triangle], object)

  assert.deepEqual(Array.from(read(' v1="0" v2="1" v3="2" pid="1" p1="0" p2="1" p3="0"', ' id="5"').bytes), [...red, ...blue, ...red])
  // Missing p2 and p3 repeat p1.
  assert.deepEqual(Array.from(read(' v1="0" v2="1" v3="2" pid="1" p1="1"', ' id="5"').bytes), [...blue, ...blue, ...blue])
  // No property on the triangle: the object's colour, read without looking at the triangle at all.
  assert.deepEqual(read(null, ' id="5" pid="1" pindex="1"'), { bytes: Uint8Array.from([...blue, ...blue, ...blue]), hasColor: true })
  assert.deepEqual(read(null, ' id="5"'), { bytes: Uint8Array.from([...grey, ...grey, ...grey]), hasColor: false })
})

test('a triangle bound to a group without colour shows its object\'s colour', () => {
  // Group 9 is a texture group: BambuStudio falls back to the object's colour, not to grey.
  const groups = parseThreeMfColorGroups([RESOURCES])
  const onTexture = readThreeMfMeshColors(groups, 1, [' v1="0" v2="1" v3="2" pid="9" p1="0"'], ' id="5" pid="1" pindex="1"')
  assert.deepEqual(Array.from(onTexture.bytes.subarray(0, 4)), [0, 0, 255, 255])
  assert.equal(onTexture.hasColor, true)

  const nowhere = readThreeMfMeshColors(groups, 1, [' v1="0" v2="1" v3="2" pid="9" p1="0"'], ' id="5"')
  assert.deepEqual(Array.from(nowhere.bytes.subarray(0, 4)), [128, 128, 128, 255])
  assert.equal(nowhere.hasColor, false)
})

/** A one-file vanilla 3MF: two single-triangle objects, both placed. */
function vanillaSource(triangleAttrs: string): ThreeMfImportSource {
  const model = `<model unit="millimeter"><resources>${RESOURCES}
    <object id="10" type="model" name="Flag" pid="1" pindex="1"><mesh>
      <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"${triangleAttrs}/></triangles>
    </mesh></object>
    <object id="11" type="model" name="Pole"><mesh>
      <vertices><vertex x="20" y="0" z="0"/><vertex x="30" y="0" z="0"/><vertex x="20" y="10" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
    </mesh></object>
  </resources><build><item objectid="10"/><item objectid="11"/></build></model>`
  return {
    readEntryText: async (entryPath) => entryPath === '3D/3dmodel.model' ? model : null,
    readPlateIndexes: async () => { throw new Error('no Bambu metadata') },
    readScene: async () => { throw new Error('no Bambu metadata') }
  }
}

test('a standard 3MF brings its triangle colours along, part by part', async () => {
  const mesh = await extractThreeMfImportMesh(vanillaSource(' pid="2" p1="0"'))
  assert.equal(mesh.sourceColorMode, 'material')
  assert.equal(mesh.parts?.length, 2)
  // Green from the triangle's own property, then grey for the part without any.
  const colors = Array.from(mesh.triangleCornerColors ?? [])
  assert.deepEqual(colors.slice(0, 4), [0, 255, 0, 255])
  assert.deepEqual(colors.slice(12, 16), [128, 128, 128, 255])
  assert.equal(colors.length, mesh.indices.length * 4)
  assert.deepEqual(Array.from(mesh.parts?.[0]?.mesh.triangleCornerColors?.subarray(0, 4) ?? []), [0, 255, 0, 255])
})

test('a 3MF that already carries colour paint keeps its colours to itself', async () => {
  const mesh = await extractThreeMfImportMesh(vanillaSource(' paint_color="4"'))
  assert.equal(mesh.triangleCornerColors, undefined)
  assert.equal(mesh.sourceColorMode, undefined)
})

test('colour resources that no face uses do not make a model coloured', async () => {
  // The resources define colours, but neither object nor triangle refers to one. Opening the colour
  // dialog on an all-grey model, with nothing to match, is worse than importing it as it always was.
  const model = `<model unit="millimeter"><resources>${RESOURCES}
    <object id="10" type="model"><mesh>
      <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
    </mesh></object>
  </resources><build><item objectid="10"/></build></model>`
  const mesh = await extractThreeMfImportMesh({
    readEntryText: async (entryPath) => entryPath === '3D/3dmodel.model' ? model : null,
    readPlateIndexes: async () => { throw new Error('no Bambu metadata') },
    readScene: async () => { throw new Error('no Bambu metadata') }
  })
  assert.equal(mesh.triangleCornerColors, undefined)
  assert.equal(mesh.sourceColorMode, undefined)
})

test('a caller that only wants the shape gets no colours', async () => {
  const mesh = await extractThreeMfImportMesh(vanillaSource(' pid="2" p1="0"'), { sourceColors: false })
  assert.equal(mesh.triangleCornerColors, undefined)
  assert.equal(mesh.parts?.[0]?.mesh.triangleCornerColors, undefined)
})
