import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import opentype from 'opentype.js'
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import type { TextInfo } from '@printstream/shared/three-mf'
import { worldFaceNormal } from '../editorGeometry'
import { commitHostedText } from './editorHostedTextCommit'
import {
  addedPartHostId, decomposeInstanceTransform, instanceFromStagedImport, seedEmptyEditorState,
  type EditorAddedPart, type EditorInstance, type EditorState
} from './editorModel'
import type { EditorImportStore } from './editorImportStore'
import { poseGroupFromInstance } from './editorObjectPose'
import { addedPartMatrix, resolveEditorTextSession } from './editorTextSession'
import { textInfoForTool } from './textAuthoring'
import { buildTextSoup } from './textGeometry'
import { buildTextPlacement, withTextRebuildContext } from './textPlacement'
import { suggestUp } from './textSurfaceProjection'
import { textGeometryOptions, type TextToolValue } from './textToolValue'
import { createThreeMfMatrix, threeMfTransformFromMatrix } from './threeMfScene'

function staged(importId: string): StagedImport {
  const bounds = { min: { x: -1, y: -1, z: 0 }, max: { x: 1, y: 1, z: 2 } }
  return {
    importId, name: importId, format: 'stl', triangleCount: 12, bounds,
    parts: [{ name: importId, triangleCount: 12, bounds, subtype: null }]
  }
}

test('hosted text stages before creating a part and reuses unchanged geometry', async () => {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged('host'))
  state.plates[0]!.instances.push(instance)
  const hostId = addedPartHostId(instance)!
  const group = new THREE.Group()
  const soup = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const face = { id: 'dejavu-sans', family: 'DejaVu Sans', bold: false, italic: false }
  const value: TextToolValue = {
    text: 'A', family: face.family, bold: false, italic: false,
    fontSize: 10, thickness: 2, textGap: 0, rotateAngle: 0,
    embeddedDepth: 0.5, surfaceMode: 'surface', operation: 'normal_part'
  }
  let stageCount = 0
  const store = {
    stageFile: async () => {
      assert.equal(state.addedParts?.[hostId]?.length ?? 0, 0)
      stageCount += 1
      return staged(`text-${stageCount}`)
    }
  } as unknown as EditorImportStore
  let editingPartKey: string | null = null
  let selectedKey: string | null = null
  let refreshes = 0
  const options = {
    stateRef: { current: state }, instance, group, hostId,
    pointed: null, promotingRef: { current: null }, value,
    buildPlacement: async () => ({
      face, soup, position: new THREE.Vector3(), rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1), rotor: group
    }),
    importStore: store,
    setEditingPartKey: (key: string | null) => { editingPartKey = key },
    setEditingHost: () => {},
    selectAddedPart: (_id: number, key: string) => { selectedKey = key },
    clearSelectedPart: () => {},
    setState: () => {},
    refreshAddedPartMeshes: () => { refreshes += 1 },
    regenerateThumbnail: () => {}
  }

  await commitHostedText({ ...options, editingPartKey: null })
  assert.equal(stageCount, 1)
  assert.equal(state.addedParts?.[hostId]?.length, 1)
  assert.equal(state.addedParts?.[hostId]?.[0]?.importId, 'text-1')
  assert.equal(selectedKey, editingPartKey)

  await commitHostedText({ ...options, editingPartKey, value: { ...value, text: 'B' } })
  assert.equal(stageCount, 1)
  assert.equal(state.addedParts?.[hostId]?.length, 1)
  assert.equal(state.addedParts?.[hostId]?.[0]?.name, 'B')
  assert.equal(state.addedParts?.[hostId]?.[0]?.importId, 'text-1')
  assert.equal(refreshes, 2)
})

test('first edit promotes a baked text part while retaining its saved placement', async () => {
  let state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged('host'))
  const transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 20, 30]
  instance.parts.push({
    entryPath: '3D/Objects/object_1.model', componentObjectId: 5, partIndex: 0,
    transform, filamentId: 1, name: 'Saved text', color: null, subtype: null
  })
  state.plates[0]!.instances.push(instance)
  const hostId = addedPartHostId(instance)!
  const group = new THREE.Group()
  const face = { id: 'dejavu-sans', family: 'DejaVu Sans', bold: false, italic: false }
  const value: TextToolValue = {
    text: 'Edited', family: face.family, bold: false, italic: false,
    fontSize: 10, thickness: 2, textGap: 0, rotateAngle: 0,
    embeddedDepth: 0.5, surfaceMode: 'surface', operation: 'normal_part'
  }
  const promotingRef = { current: { hostId, partIndex: 0, transform } }
  const store = {
    stageFile: async () => staged('replacement')
  } as unknown as EditorImportStore

  await commitHostedText({
    stateRef: { current: state }, instance, group, hostId,
    editingPartKey: null, pointed: null, promotingRef, value,
    buildPlacement: async () => ({
      face,
      soup: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      position: new THREE.Vector3(), rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1), rotor: group
    }),
    importStore: store,
    setEditingPartKey: () => {},
    setEditingHost: () => {},
    selectAddedPart: () => {},
    clearSelectedPart: () => {},
    setState: (next) => { state = typeof next === 'function' ? next(state)! : next! },
    refreshAddedPartMeshes: () => {},
    regenerateThumbnail: () => {}
  })

  assert.equal(promotingRef.current, null)
  assert.deepEqual(state.addedParts?.[hostId]?.[0]?.position.toArray(), [10, 20, 30])
  assert.deepEqual(state.removedParts?.[hostId], [0])
  assert.equal(state.plates[0]?.instances[0]?.parts.length, 0)
})

// ---- Rebuilds of saved text, against the real placement builder ----

const FONT_PATH = path.resolve(import.meta.dirname, '../../../../public/fonts/text-tool/dejavu-sans-bold.ttf')
const BOLD_FACE = { id: 'dejavu-sans-bold', family: 'DejaVu Sans', bold: true, italic: false }
const BASE_VALUE: TextToolValue = {
  text: 'Hi', family: 'DejaVu Sans', bold: true, italic: false, fontSize: 8, thickness: 2, textGap: 0,
  rotateAngle: 0, embeddedDepth: 0, surfaceMode: 'horizontal', operation: 'normal_part'
}

async function boldFont() {
  const bytes = await readFile(FONT_PATH)
  return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

/** A 60 x 60 x 20 block centred on its own origin, as the triangles it draws. */
function blockGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(60, 60, 20).toNonIndexed()
}

type HostPlacement = Partial<Pick<EditorInstance, 'position' | 'rotation' | 'scale' | 'exactMatrix'>>

interface TextScene {
  group: THREE.Group
  rotor: THREE.Group
  instance: EditorInstance
  state: EditorState
  hostId: number
}

/**
 * A host as the editor mounts it (group = position and scale, rotor = rotation) with one saved
 * text part under it: `partSoup` drawn at `partTransform`, carrying `textInfo`.
 */
function sceneWithSavedText(options: {
  host?: HostPlacement
  hostGeometry?: THREE.BufferGeometry | null
  partTransform: number[]
  partSoup: Float32Array
  subtype: string | null
  textInfo: TextInfo
}): TextScene {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged('host'))
  if (options.host?.position) instance.position.copy(options.host.position)
  if (options.host?.rotation) instance.rotation.copy(options.host.rotation)
  if (options.host?.scale) instance.scale.copy(options.host.scale)
  if (options.host?.exactMatrix) instance.exactMatrix = [...options.host.exactMatrix]
  instance.parts = [
    {
      entryPath: '3D/Objects/object_1.model', componentObjectId: 1, partIndex: 0,
      transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], filamentId: 1, name: 'Body', color: null, subtype: null
    },
    {
      entryPath: '3D/Objects/object_1.model', componentObjectId: 2, partIndex: 1,
      transform: options.partTransform, filamentId: 1, name: 'Text', color: null,
      subtype: options.subtype, textInfo: options.textInfo
    }
  ]
  state.plates[0]!.instances.push(instance)

  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  poseGroupFromInstance(group, instance)
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  if (options.hostGeometry !== null) {
    const body = new THREE.Group()
    body.userData.partRef = { componentObjectId: 1, partIndex: 0 }
    body.add(new THREE.Mesh(options.hostGeometry ?? blockGeometry(), material))
    rotor.add(body)
  }
  const textGroup = new THREE.Group()
  textGroup.userData.partRef = { componentObjectId: 2, partIndex: 1 }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(options.partSoup.slice(), 3))
  const textMesh = new THREE.Mesh(geometry, material)
  // Only a Join is printed geometry; the editor draws every other subtype as a helper volume.
  if (options.subtype && options.subtype !== 'normal_part') textMesh.userData.isHelperVolume = true
  textGroup.add(textMesh)
  textGroup.applyMatrix4(createThreeMfMatrix(options.partTransform))
  rotor.add(textGroup)
  group.updateMatrixWorld(true)
  return { group, rotor, instance, state, hostId: addedPartHostId(instance)! }
}

/** Open the Text tool on the scene's saved text and run one rebuild, as the editor does. */
async function reeditSavedText(scene: TextScene, change: (value: TextToolValue) => TextToolValue = (value) => value) {
  const font = await boldFont()
  const session = resolveEditorTextSession({
    current: BASE_VALUE, selectedInstance: null, added: null,
    baked: {
      part: scene.instance.parts.find((part) => part.partIndex === 1)!,
      instance: scene.instance, hostId: scene.hostId, partIndex: 1
    }
  })
  if (session.kind !== 'baked') throw new Error('expected a baked session')
  const value = change(session.value)
  await commitHostedText({
    stateRef: { current: scene.state }, instance: scene.instance, group: scene.group, hostId: scene.hostId,
    editingPartKey: null, pointed: null, value,
    promotingRef: {
      current: {
        hostId: session.hostId, partIndex: session.partIndex,
        transform: session.transform, studioAngle: session.studioAngle
      }
    },
    buildPlacement: async (group, anchor, normal) => buildTextPlacement(group, value, BOLD_FACE, font, anchor, normal),
    importStore: { stageFile: async () => staged('rebuilt') } as unknown as EditorImportStore,
    setEditingPartKey: () => {}, setEditingHost: () => {}, selectAddedPart: () => {},
    clearSelectedPart: () => {}, setState: () => {}, refreshAddedPartMeshes: () => {}, regenerateThumbnail: () => {}
  })
  const part = scene.state.addedParts?.[scene.hostId]?.[0]
  if (!part?.soup) throw new Error('the rebuild added no part')
  return { session, value, part, plateSoup: onPlate(part.soup, scene.rotor, addedPartMatrix(part)) }
}

/** A soup moved by a part's transform and its host's rotor onto the plate. */
function onPlate(soup: Float32Array, rotor: THREE.Object3D, partMatrix: THREE.Matrix4): Float32Array {
  rotor.updateWorldMatrix(true, false)
  const matrix = new THREE.Matrix4().copy(rotor.matrixWorld).multiply(partMatrix)
  const out = new Float32Array(soup.length)
  const vertex = new THREE.Vector3()
  for (let i = 0; i < soup.length; i += 3) {
    vertex.set(soup[i]!, soup[i + 1]!, soup[i + 2]!).applyMatrix4(matrix)
    out.set([vertex.x, vertex.y, vertex.z], i)
  }
  return out
}

/** Largest distance any coordinate moved between two soups of the same triangles. */
function largestMove(a: Float32Array, b: Float32Array): number {
  assert.equal(a.length, b.length, 'the two soups are not the same triangles')
  let move = 0
  for (let i = 0; i < a.length; i += 1) move = Math.max(move, Math.abs(a[i]! - b[i]!))
  return move
}

function extent(soup: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < soup.length; i += 1) {
    min[i % 3] = Math.min(min[i % 3]!, soup[i]!)
    max[i % 3] = Math.max(max[i % 3]!, soup[i]!)
  }
  return { min, max }
}

/** BambuStudio's text frame: Z the surface normal, Y the suggested up, turned about Z by the angle. */
function studioFrame(normal: THREE.Vector3, position: THREE.Vector3, degrees: number): THREE.Matrix4 {
  const up = suggestUp(normal)
  const y = new THREE.Vector3(up.x, up.y, up.z)
  const x = new THREE.Vector3().crossVectors(y, normal)
  return new THREE.Matrix4().makeBasis(x, y, normal).setPosition(position)
    .multiply(new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(degrees)))
}

/** The record BambuStudio writes: its `font_index` is always -1. */
function studioRecord(value: TextToolValue, surfaceType: TextInfo['surfaceType']): TextInfo {
  return { ...textInfoForTool(value, BOLD_FACE, { standalone: false }), fontIndex: -1, surfaceType }
}

/** A text mesh as BambuStudio builds it: upright in its frame, from `low` to `low + thickness`. */
async function studioMesh(value: TextToolValue, low: number): Promise<Float32Array> {
  const soup = buildTextSoup(await boldFont(), textGeometryOptions({ ...value, rotateAngle: 0 }))
  for (let i = 2; i < soup.length; i += 3) soup[i] = soup[i]! + value.thickness / 2 + low
  return soup
}

test('flat BambuStudio text rebuilt without a drag stays turned as it was, on its surface', async () => {
  const cases = [
    { name: 'top face at 30 degrees', normal: new THREE.Vector3(0, 0, 1), point: new THREE.Vector3(0, 0, 10), angle: 30 },
    { name: 'side wall', normal: new THREE.Vector3(1, 0, 0), point: new THREE.Vector3(30, 0, 0), angle: 0 },
    { name: 'side wall at -75 degrees', normal: new THREE.Vector3(1, 0, 0), point: new THREE.Vector3(30, 2, 3), angle: -75 }
  ]
  for (const entry of cases) {
    const value = { ...BASE_VALUE, rotateAngle: entry.angle }
    const frame = studioFrame(entry.normal, entry.point, entry.angle)
    const mesh = await studioMesh(value, 0)
    const scene = sceneWithSavedText({
      partTransform: threeMfTransformFromMatrix(frame), partSoup: mesh,
      subtype: 'normal_part', textInfo: studioRecord(value, 'horizontal')
    })
    const { plateSoup, part } = await reeditSavedText(scene)
    // The angle used to be applied twice (30 degrees became 60), a wall text laid flat on the
    // plate, and the mesh sat half its thickness into the surface.
    assert.ok(largestMove(plateSoup, onPlate(mesh, scene.rotor, frame)) < 1e-4, entry.name)
    assert.ok(part.textInfo!.fontIndex >= 0, 'the rebuilt record is ours')
  }
})

test('a rebuilt flat BambuStudio text turns by the change in its angle only', async () => {
  const value = { ...BASE_VALUE, rotateAngle: 30, horizontalAlign: 'left' as const }
  const frame = studioFrame(new THREE.Vector3(1, 0, 0), new THREE.Vector3(30, 0, 0), 30)
  const scene = sceneWithSavedText({
    partTransform: threeMfTransformFromMatrix(frame), partSoup: await studioMesh(value, 0),
    subtype: 'normal_part', textInfo: studioRecord(value, 'horizontal')
  })
  const { plateSoup } = await reeditSavedText(scene, (opened) => ({ ...opened, rotateAngle: 45 }))
  const turned = studioFrame(new THREE.Vector3(1, 0, 0), new THREE.Vector3(30, 0, 0), 45)
  assert.ok(largestMove(plateSoup, onPlate(await studioMesh(value, 0), scene.rotor, turned)) < 1e-4)
})

test('surface BambuStudio text rebuilt without a drag stays on its wall, sunk as it was', async () => {
  const value = { ...BASE_VALUE, rotateAngle: 30, surfaceMode: 'surface' as const, operation: 'modifier_part' as const }
  const frame = studioFrame(new THREE.Vector3(1, 0, 0), new THREE.Vector3(30, 2, 3), 30)
  // Studio sinks every type but a Join: the mesh reaches from its thickness below the surface to it.
  const mesh = await studioMesh(value, -value.thickness)
  const scene = sceneWithSavedText({
    partTransform: threeMfTransformFromMatrix(frame), partSoup: mesh,
    subtype: 'modifier_part', textInfo: studioRecord(value, 'surface')
  })
  const { plateSoup } = await reeditSavedText(scene)
  const before = extent(onPlate(mesh, scene.rotor, frame))
  const after = extent(plateSoup)
  // On the wall and in it, not standing on edge through it; and no wider or taller than it was,
  // which a text turned a second time would be.
  for (const axis of [0, 1, 2]) {
    assert.ok(Math.abs(after.min[axis]! - before.min[axis]!) < 0.05, `axis ${axis} min ${after.min[axis]}`)
    assert.ok(Math.abs(after.max[axis]! - before.max[axis]!) < 0.05, `axis ${axis} max ${after.max[axis]}`)
  }
})

test('a BambuStudio text object that is its own host is rebuilt standing on the bed', async () => {
  // Studio's text object is one printed volume with a record and an identity matrix, from the bed
  // up. There is no other surface to place it on, and it used to drop half its thickness.
  const value = { ...BASE_VALUE, surfaceMode: 'surface' as const }
  const mesh = await studioMesh(value, 0)
  const scene = sceneWithSavedText({
    host: { position: new THREE.Vector3(100, 100, 0) }, hostGeometry: null,
    partTransform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], partSoup: mesh,
    subtype: 'normal_part', textInfo: studioRecord(value, 'surface')
  })
  scene.instance.parts.shift()
  const { plateSoup } = await reeditSavedText(scene)
  assert.ok(largestMove(plateSoup, onPlate(mesh, scene.rotor, new THREE.Matrix4())) < 1e-4)
})

test('our own saved text is rebuilt exactly where it was, several lines included', async () => {
  const hosts = [
    {},
    { position: new THREE.Vector3(40, 30, 0), rotation: new THREE.Euler(0.3, 0.2, 0.9), scale: new THREE.Vector3(2, 2, 2) },
    { rotation: new THREE.Euler(0, 0, 0.5), scale: new THREE.Vector3(-1, 1, 1) }
  ]
  const font = await boldFont()
  for (const host of hosts) {
    for (const surfaceMode of ['horizontal', 'surface', 'surfaceHorizontal'] as const) {
      for (const text of ['Hi', 'Hi\nyou']) {
        for (const where of ['top', 'wall'] as const) {
          const value = { ...BASE_VALUE, text, surfaceMode, rotateAngle: 30, embeddedDepth: 0.4, textGap: 0.3 }
          // Author it on an empty host, as a first session does, then save and reopen.
          const blank = sceneWithSavedText({
            host, partTransform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], partSoup: new Float32Array(0),
            subtype: 'modifier_part', textInfo: textInfoForTool(value, BOLD_FACE, { standalone: false })
          })
          const local = where === 'top' ? new THREE.Vector3(3, 4, 10) : new THREE.Vector3(30, 4, 2)
          const facing = where === 'top' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)
          const point = local.applyMatrix4(blank.rotor.matrixWorld)
          const normal = worldFaceNormal(blank.rotor, facing)
          const authored = buildTextPlacement(blank.group, value, BOLD_FACE, font, point, normal)
          assert.ok(authored)
          const savedMatrix = addedPartMatrix(authored)
          const scene = sceneWithSavedText({
            host, partTransform: threeMfTransformFromMatrix(savedMatrix), partSoup: authored.soup,
            subtype: 'normal_part', textInfo: textInfoForTool(value, BOLD_FACE, { standalone: false })
          })
          const { plateSoup } = await reeditSavedText(scene)
          const label = `${JSON.stringify(host)} ${surfaceMode} ${JSON.stringify(text)} ${where}`
          // A saved Join text is printed geometry. Its own old letters used to be among the
          // surfaces the rebuild projected onto, and two lines moved by up to 26 mm.
          assert.ok(largestMove(plateSoup, onPlate(authored.soup, scene.rotor, savedMatrix)) < 1e-3, label)
        }
      }
    }
  }
})

test('a modifier text keeps the seat it was saved with when its form is edited', async () => {
  const font = await boldFont()
  const value = { ...BASE_VALUE, surfaceMode: 'surface' as const, operation: 'modifier_part' as const }
  const point = new THREE.Vector3(3, 4, 10)
  for (const seat of ['raised', 'sunk'] as const) {
    const blank = sceneWithSavedText({
      partTransform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], partSoup: new Float32Array(0),
      subtype: 'modifier_part', textInfo: textInfoForTool(value, BOLD_FACE, { standalone: false })
    })
    // Raised is how modifier text was built before it was sunk like a cut; both are in files.
    const authored = await withTextRebuildContext(blank.group, { textPartIndices: new Set(), modifierSeat: seat },
      async () => buildTextPlacement(blank.group, value, BOLD_FACE, font, point))
    assert.ok(authored)
    const savedMatrix = addedPartMatrix(authored)
    const scene = sceneWithSavedText({
      partTransform: threeMfTransformFromMatrix(savedMatrix), partSoup: authored.soup,
      subtype: 'modifier_part', textInfo: textInfoForTool(value, BOLD_FACE, { standalone: false })
    })
    const { plateSoup } = await reeditSavedText(scene)
    assert.ok(largestMove(plateSoup, onPlate(authored.soup, scene.rotor, savedMatrix)) < 1e-3, seat)
    assert.ok(Math.abs(extent(plateSoup).min[2]! - (seat === 'raised' ? 10 : 8)) < 1e-3, seat)
  }
})

test('a scaled text keeps its scale until the rebuild lands, then loses it with the new mesh', async () => {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged('host'))
  state.plates[0]!.instances.push(instance)
  const hostId = addedPartHostId(instance)!
  const oldSoup = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const newSoup = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0])
  const flat = { ...BASE_VALUE, fontSize: 8 }
  const part: EditorAddedPart = {
    key: 'text', importId: 'old', subtype: 'normal_part', name: 'Hi', filamentId: 1,
    position: new THREE.Vector3(0, 0, 11), rotation: new THREE.Euler(), scale: new THREE.Vector3(2, 2, 2),
    soup: oldSoup, textInfo: textInfoForTool(flat, BOLD_FACE, { standalone: false })
  }
  state.addedParts = { [hostId]: [part] }
  const group = new THREE.Group()
  // The panel value after opening: the 2x folded into size and thickness.
  const absorbed = { ...flat, fontSize: 16, thickness: 4 }
  const placement = {
    face: BOLD_FACE, soup: newSoup, position: new THREE.Vector3(9, 9, 9), rotation: new THREE.Euler(),
    scale: new THREE.Vector3(1, 1, 1), rotor: group
  }
  const options = {
    stateRef: { current: state }, instance, group, hostId, editingPartKey: 'text', pointed: null,
    promotingRef: { current: null }, value: absorbed,
    importStore: { stageFile: async () => staged('new') } as unknown as EditorImportStore,
    setEditingPartKey: () => {}, setEditingHost: () => {}, selectAddedPart: () => {},
    clearSelectedPart: () => {}, setState: () => {}, refreshAddedPartMeshes: () => {}, regenerateThumbnail: () => {}
  }

  // No font, no text, nothing to build: the commit returns having changed nothing.
  await commitHostedText({ ...options, buildPlacement: async () => null })
  assert.deepEqual(part.scale.toArray(), [2, 2, 2])
  assert.equal(part.soup, oldSoup)

  // A build that throws, or geometry the store refuses, likewise leaves the text at its full size.
  await assert.rejects(commitHostedText({
    ...options, buildPlacement: async () => { throw new Error('font fetch failed') }
  }))
  await assert.rejects(commitHostedText({
    ...options, buildPlacement: async () => placement,
    importStore: { stageFile: async () => { throw new Error('refused') } } as unknown as EditorImportStore
  }))
  assert.deepEqual(part.scale.toArray(), [2, 2, 2])
  assert.equal(part.soup, oldSoup)
  assert.equal(part.textInfo!.fontSize, 8)

  // The rebuild that lands takes the scale out in the same step as it puts the larger mesh in.
  await commitHostedText({ ...options, buildPlacement: async () => placement })
  assert.deepEqual(part.scale.toArray(), [1, 1, 1])
  assert.equal(part.soup, newSoup)
  assert.equal(part.textInfo!.fontSize, 16)
  assert.deepEqual(part.position.toArray(), [0, 0, 11], 'a form edit moved the text')
})

/** Put `value` on the block in `host` at a point of it, then save and reopen it. */
async function savedOwnText(options: {
  host?: HostPlacement
  value: TextToolValue
  point: THREE.Vector3
  facing: THREE.Vector3
  /** The normal on the plate the build is given, from the mounted host. Absent means the true one. */
  normalOnPlate?: (rotor: THREE.Object3D) => THREE.Vector3
}): Promise<{ scene: TextScene; plateSoup: Float32Array }> {
  const { host, value } = options
  const textInfo = textInfoForTool(value, BOLD_FACE, { standalone: false })
  const blank = sceneWithSavedText({
    host, partTransform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], partSoup: new Float32Array(0),
    subtype: 'modifier_part', textInfo
  })
  const built = buildTextPlacement(
    blank.group, value, BOLD_FACE, await boldFont(), options.point.clone().applyMatrix4(blank.rotor.matrixWorld),
    options.normalOnPlate?.(blank.rotor) ?? worldFaceNormal(blank.rotor, options.facing)
  )
  if (!built) throw new Error('nothing was built')
  const matrix = addedPartMatrix(built)
  const scene = sceneWithSavedText({
    host, partTransform: threeMfTransformFromMatrix(matrix), partSoup: built.soup, subtype: value.operation, textInfo
  })
  return { scene, plateSoup: onPlate(built.soup, scene.rotor, matrix) }
}

const TURNED_AND_DOUBLED = { rotation: new THREE.Euler(0, 0, 0.5), scale: new THREE.Vector3(2, 2, 2) }

test('changing operation, depth or placement without a drag lands where a new text would', async () => {
  const changes: Array<[Partial<TextToolValue>, Partial<TextToolValue>]> = [
    // A flat Cut left standing on the surface removes nothing, and a modifier there modifies nothing.
    [{}, { operation: 'negative_part' }],
    [{}, { operation: 'modifier_part' }],
    [{ operation: 'negative_part' }, { operation: 'normal_part' }],
    [{ surfaceMode: 'surface' }, { operation: 'modifier_part' }],
    // Grown from its middle, half of a thicker text would go into the model.
    [{}, { thickness: 5 }],
    [{}, { embeddedDepth: 0.5 }],
    // The two kinds of mesh sit under different transforms: mixed up, the text came out at half or
    // twice its size on this host, and turned with it.
    [{}, { surfaceMode: 'surface' }],
    [{ surfaceMode: 'surface' }, { surfaceMode: 'horizontal' }],
    [{ surfaceMode: 'surface' }, { surfaceMode: 'horizontal', operation: 'negative_part' }]
  ]
  for (const host of [{}, TURNED_AND_DOUBLED]) {
    for (const [from, to] of changes) {
      const spot = { host, point: new THREE.Vector3(3, 4, 10), facing: new THREE.Vector3(0, 0, 1) }
      const before = { ...BASE_VALUE, ...from }
      const { scene } = await savedOwnText({ ...spot, value: before })
      const { plateSoup } = await reeditSavedText(scene, (value) => ({ ...value, ...to }))
      const fresh = await savedOwnText({ ...spot, value: { ...before, ...to } })
      const label = `${JSON.stringify(host)} ${JSON.stringify(from)} to ${JSON.stringify(to)}`
      assert.ok(largestMove(plateSoup, fresh.plateSoup) < 1e-3, label)
    }
  }
})

/** Stretched to twice its depth, then turned on the bed: only an exact matrix says that. */
const STRETCHED_THEN_TURNED = (() => {
  const exactMatrix = threeMfTransformFromMatrix(
    new THREE.Matrix4().makeRotationZ(0.5).multiply(new THREE.Matrix4().makeScale(1, 2, 1))
  )
  return { ...decomposeInstanceTransform(exactMatrix), exactMatrix }
})()

test('flat text on a host that was stretched and then turned has its own size, and keeps it when edited', async () => {
  const spot = { point: new THREE.Vector3(3, 4, 10), facing: new THREE.Vector3(0, 0, 1) }
  const size = ({ plateSoup }: { plateSoup: Float32Array }) => {
    const { min, max } = extent(plateSoup)
    return max.map((value, axis) => value - min[axis]!)
  }
  const onPlainHost = await savedOwnText({ ...spot, value: BASE_VALUE })
  const saved = await savedOwnText({ ...spot, host: STRETCHED_THEN_TURNED, value: BASE_VALUE })
  size(saved).forEach((value, axis) => assert.ok(Math.abs(value - size(onPlainHost)[axis]!) < 1e-3, `axis ${axis}: ${value}`))

  const rebuilt = await reeditSavedText(saved.scene)
  assert.equal(rebuilt.session.absorbedScale, false, 'the host has the scale, not the text')
  assert.ok(largestMove(rebuilt.plateSoup, saved.plateSoup) < 1e-3)
})

test('flat text stays where it is when its host is turned after it was added, also when edited', async () => {
  const stretched = { scale: new THREE.Vector3(1, 2, 1) }
  const { scene } = await savedOwnText({
    host: stretched, value: BASE_VALUE, point: new THREE.Vector3(3, 4, 10), facing: new THREE.Vector3(0, 0, 1)
  })
  const part = scene.instance.parts[1]!
  const soup = (scene.rotor.children.at(-1)!.children[0] as THREE.Mesh).geometry.getAttribute('position').array as Float32Array
  const turned = sceneWithSavedText({
    host: STRETCHED_THEN_TURNED, partTransform: part.transform, partSoup: soup, subtype: part.subtype, textInfo: part.textInfo!
  })
  const standing = onPlate(soup, turned.rotor, createThreeMfMatrix(part.transform))
  const { session, plateSoup } = await reeditSavedText(turned)
  assert.equal(session.absorbedScale, false)
  assert.ok(largestMove(plateSoup, standing) < 1e-3, 'it turned with the model, at its own size')
})

test('turned flat BambuStudio text stays where it is when its host is stretched and then turned', async () => {
  const value = { ...BASE_VALUE, text: 'Wide', rotateAngle: 90 }
  // Studio counters the host's scale in the part's matrix; the turn of the host came afterwards.
  const frame = new THREE.Matrix4().makeScale(1, 1 / 2, 1)
    .multiply(studioFrame(new THREE.Vector3(0, 0, 1), new THREE.Vector3(3, 4, 10), 90))
  const mesh = await studioMesh(value, 0)
  const scene = sceneWithSavedText({
    host: STRETCHED_THEN_TURNED, partTransform: threeMfTransformFromMatrix(frame), partSoup: mesh,
    subtype: 'normal_part', textInfo: studioRecord(value, 'horizontal')
  })
  const { plateSoup } = await reeditSavedText(scene)
  const move = largestMove(plateSoup, onPlate(mesh, scene.rotor, frame))
  assert.ok(move < 1e-3, `it moved by ${move} mm`)
})

test('text a released version made on an unevenly scaled host keeps its turn', async () => {
  const host = { rotation: new THREE.Euler(0.3, 0.2, 0.9), scale: new THREE.Vector3(2, 1, 0.5) }
  const facing = new THREE.Vector3(0, 0, 1)
  for (const surfaceMode of ['surface', 'surfaceHorizontal'] as const) {
    // Released versions carried the face normal to the plate as a direction; the true one is square
    // to the face. Both kinds of text are in use, and a rebuild must turn neither into the other.
    for (const released of [true, false]) {
      const { scene, plateSoup: before } = await savedOwnText({
        host, value: { ...BASE_VALUE, surfaceMode, rotateAngle: 30 }, point: new THREE.Vector3(3, 4, 10), facing,
        ...(released
          ? { normalOnPlate: (rotor: THREE.Object3D) => facing.clone().transformDirection(rotor.matrixWorld) }
          : {})
      })
      const { plateSoup } = await reeditSavedText(scene)
      assert.ok(largestMove(plateSoup, before) < 1e-3, `${surfaceMode} released ${released}`)
    }
  }
})

test('BambuStudio text on a scaled object keeps its place and size', async () => {
  const value = { ...BASE_VALUE, rotateAngle: 30 }
  for (const surfaceType of ['horizontal', 'surface'] as const) {
    for (const made of ['before the object was scaled', 'after']) {
      const host = { position: new THREE.Vector3(40, 30, 0), scale: new THREE.Vector3(2, 2, 2) }
      // Made first, the text doubled with its object. Made after, its matrix undoes the doubling.
      const size = made === 'after' ? 0.5 : 1
      const frame = studioFrame(new THREE.Vector3(1, 0, 0), new THREE.Vector3(30, 2, 3), 30)
        .multiply(new THREE.Matrix4().makeScale(size, size, size))
      const mesh = await studioMesh(value, 0)
      const scene = sceneWithSavedText({
        host, partTransform: threeMfTransformFromMatrix(frame), partSoup: mesh,
        subtype: 'normal_part', textInfo: studioRecord(value, surfaceType)
      })
      const { plateSoup } = await reeditSavedText(scene)
      const before = extent(onPlate(mesh, scene.rotor, frame))
      const after = extent(plateSoup)
      for (const axis of [0, 1, 2]) {
        const off = Math.max(Math.abs(after.min[axis]! - before.min[axis]!), Math.abs(after.max[axis]! - before.max[axis]!))
        // Wrapped letters are spaced by their advances, so their ends differ by a side bearing.
        assert.ok(off < (surfaceType === 'surface' ? 0.1 : 1e-3), `${surfaceType}, ${made}: axis ${axis} off by ${off}`)
      }
    }
  }
})

test('flat BambuStudio text scaled by itself on an unevenly scaled object keeps its shape', async () => {
  const value = { ...BASE_VALUE, rotateAngle: 30 }
  const host = { scale: new THREE.Vector3(2, 1, 0.5) }
  // On the plate an upright frame scaled 1.5x; under this host that is a sheared matrix.
  const onPlateFrame = studioFrame(new THREE.Vector3(0, 0, 1), new THREE.Vector3(6, 4, 5), 30)
    .multiply(new THREE.Matrix4().makeScale(1.5, 1.5, 1.5))
  const frame = new THREE.Matrix4().makeScale(0.5, 1, 2).multiply(onPlateFrame)
  const mesh = await studioMesh(value, 0)
  const scene = sceneWithSavedText({
    host, partTransform: threeMfTransformFromMatrix(frame), partSoup: mesh,
    subtype: 'normal_part', textInfo: studioRecord(value, 'horizontal')
  })
  const { plateSoup } = await reeditSavedText(scene)
  assert.ok(largestMove(plateSoup, onPlate(mesh, scene.rotor, frame)) < 1e-3)
})

test('a sunk BambuStudio text keeps its whole height above the surface', async () => {
  // Studio's letters are the thickness PLUS the sink depth: 0.5 in, and all of 2 out.
  const value = { ...BASE_VALUE, embeddedDepth: 0.5 }
  const mesh = await studioMesh({ ...value, thickness: 2.5 }, -0.5)
  for (const surfaceType of ['horizontal', 'surface'] as const) {
    const scene = sceneWithSavedText({
      partTransform: threeMfTransformFromMatrix(studioFrame(new THREE.Vector3(0, 0, 1), new THREE.Vector3(3, 4, 10), 0)),
      partSoup: mesh, subtype: 'normal_part', textInfo: studioRecord(value, surfaceType)
    })
    const { min, max } = extent((await reeditSavedText(scene)).plateSoup)
    assert.ok(Math.abs(min[2]! - 9.5) < 1e-3 && Math.abs(max[2]! - 12) < 1e-3, `${surfaceType}: ${min[2]} to ${max[2]}`)
  }
})

/** A session-added text on an empty host, and the commit options that edit it. */
function addedTextSession(scale: number) {
  const state = seedEmptyEditorState()
  const instance = instanceFromStagedImport(staged('host'))
  state.plates[0]!.instances.push(instance)
  const hostId = addedPartHostId(instance)!
  const part: EditorAddedPart = {
    key: 'text', importId: 'old', subtype: 'normal_part', name: 'Hi', filamentId: 1,
    position: new THREE.Vector3(0, 0, 11), rotation: new THREE.Euler(), scale: new THREE.Vector3(scale, scale, scale),
    soup: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), textInfo: textInfoForTool(BASE_VALUE, BOLD_FACE, { standalone: false })
  }
  state.addedParts = { [hostId]: [part] }
  const group = new THREE.Group()
  const options = {
    stateRef: { current: state }, instance, group, hostId, editingPartKey: 'text', pointed: null,
    promotingRef: { current: null },
    importStore: { stageFile: async () => staged('new') } as unknown as EditorImportStore,
    setEditingPartKey: () => {}, setEditingHost: () => {}, selectAddedPart: () => {},
    clearSelectedPart: () => {}, setState: () => {}, refreshAddedPartMeshes: () => {}, regenerateThumbnail: () => {}
  }
  const placement = (size: number) => ({
    face: BOLD_FACE, soup: new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0]), position: new THREE.Vector3(),
    rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1), rotor: group
  })
  return { part, options, placement }
}

test('two rebuilds in flight take a gizmo scale out once', async () => {
  // Typing faster than a font loads: both start on the part at 2x, and the second lands on a part
  // the first has already taken the 2x out of.
  const { part, options, placement } = addedTextSession(2)
  const absorbed = { ...BASE_VALUE, fontSize: 16, thickness: 4 }
  await Promise.all([
    commitHostedText({ ...options, value: absorbed, buildPlacement: async () => placement(2) }),
    commitHostedText({ ...options, value: { ...absorbed, text: 'Ho' }, buildPlacement: async () => placement(3) })
  ])
  assert.deepEqual(part.scale.toArray(), [1, 1, 1])
  assert.deepEqual(part.position.toArray(), [0, 0, 11])
})

test('two rebuilds of one saved text in flight replace it once', async () => {
  const { scene } = await savedOwnText({
    value: BASE_VALUE, point: new THREE.Vector3(3, 4, 10), facing: new THREE.Vector3(0, 0, 1)
  })
  const font = await boldFont()
  const stateRef = { current: scene.state }
  const promotingRef = {
    current: { hostId: scene.hostId, partIndex: 1, transform: scene.instance.parts[1]!.transform, studioAngle: null }
  }
  const editingKeys: Array<string | null> = []
  const commit = (text: string) => {
    const value = { ...BASE_VALUE, text }
    return commitHostedText({
      stateRef, instance: scene.instance, group: scene.group, hostId: scene.hostId, editingPartKey: null,
      pointed: null, promotingRef, value,
      buildPlacement: async (group, anchor, normal) => buildTextPlacement(group, value, BOLD_FACE, font, anchor, normal),
      importStore: { stageFile: async () => staged(text) } as unknown as EditorImportStore,
      setEditingPartKey: (key) => { editingKeys.push(key) }, setEditingHost: () => {}, selectAddedPart: () => {}, clearSelectedPart: () => {},
      setState: (update) => { stateRef.current = typeof update === 'function' ? update(stateRef.current)! : update! },
      refreshAddedPartMeshes: () => {}, regenerateThumbnail: () => {}
    })
  }
  await Promise.all([commit('Hi!'), commit('Hi!!')])
  const parts = stateRef.current.addedParts?.[scene.hostId] ?? []
  assert.equal(parts.length, 1, 'the text is there twice')
  // The session edits the part that exists. Left on a key of its own, the next edit added another.
  assert.deepEqual(editingKeys, [parts[0]!.key])
  assert.deepEqual(stateRef.current.removedParts?.[scene.hostId], [1])
})

test('a text saved while its thickness counted the sink depth keeps its letters through an edit', async () => {
  const depths = { thickness: 2, embeddedDepth: 1 }
  for (const surfaceMode of ['horizontal', 'surface'] as const) {
    for (const operation of ['normal_part', 'negative_part', 'modifier_part'] as const) {
      const value = { ...BASE_VALUE, ...depths, surfaceMode, operation }
      const { scene, plateSoup } = await savedOwnText({
        value, point: new THREE.Vector3(3, 4, 10), facing: new THREE.Vector3(0, 0, 1)
      })
      // The same letters as such a record describes them: 3 mm in all, 1 of them the sink depth.
      const { thicknessAboveSurface: _rule, ...record } = scene.instance.parts[1]!.textInfo!
      scene.instance.parts[1]!.textInfo = { ...record, thickness: 3 }

      const { plateSoup: rebuilt, session } = await reeditSavedText(scene, (opened) => ({ ...opened, italic: true }))
      assert.equal(session.value.thickness, 2)
      assert.ok(largestMove(rebuilt, plateSoup) < 1e-3, `${surfaceMode} ${operation}`)
    }
  }
})

test('each change to an existing text takes one undo step before it, and a stale rebuild none', async () => {
  const { part, options, placement } = addedTextSession(1)
  const namesAtStep: string[] = []
  const change = { ...options, recordHistory: () => { namesAtStep.push(part.name) } }
  await commitHostedText({ ...change, value: { ...BASE_VALUE, text: 'Ho' }, buildPlacement: async () => placement(2) })
  await commitHostedText({ ...change, value: { ...BASE_VALUE, text: 'Hu' }, buildPlacement: async () => placement(3) })
  assert.deepEqual(namesAtStep, ['Hi', 'Ho'])

  // An undo came while the font was loading: the rebuild belongs to a scene that is gone.
  await commitHostedText({
    ...change, isSuperseded: () => true, value: { ...BASE_VALUE, text: 'Late' }, buildPlacement: async () => placement(4)
  })
  assert.equal(part.name, 'Hu')
  assert.equal(namesAtStep.length, 2)
})

test('a text whose font is not here is left exactly as it is', async () => {
  const { part, options } = addedTextSession(1)
  const before = { ...part }
  let steps = 0
  await commitHostedText({
    ...options, recordHistory: () => { steps += 1 }, value: { ...BASE_VALUE, family: 'Not Here', thickness: 9 },
    buildPlacement: async () => null
  })
  assert.deepEqual({ ...part }, before)
  assert.equal(steps, 0)
})
