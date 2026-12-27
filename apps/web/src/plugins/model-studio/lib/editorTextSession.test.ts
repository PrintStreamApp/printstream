import assert from 'node:assert/strict'
import test from 'node:test'
import type { StagedImport } from '@printstream/shared'
import { defaultTextInfo } from '@printstream/shared/three-mf'
import * as THREE from 'three'
import { resolveEditorTextSession } from './editorTextSession'
import { decomposeInstanceTransform, instanceFromStagedImport, type EditorAddedPart } from './editorModel'
import type { TextToolValue } from './textToolValue'
import { threeMfTransformFromMatrix } from './threeMfScene'

const info = defaultTextInfo('Saved words', 'DejaVu Sans')
const current: TextToolValue = {
  text: 'Previous', family: 'DejaVu Sans', bold: false, italic: false,
  fontSize: 10, thickness: 2, textGap: 0, rotateAngle: 0,
  embeddedDepth: 0.5, surfaceMode: 'surface', operation: 'normal_part'
}
const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
const staged: StagedImport = {
  importId: 'host', name: 'Host', format: 'stl', triangleCount: 1, bounds,
  parts: [{ name: 'Host', triangleCount: 1, bounds, subtype: null }]
}

test('Text session adoption respects standalone, baked, and added identities', () => {
  const instance = instanceFromStagedImport(staged)
  const transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 20, 30]
  const bakedPart = {
    entryPath: '3D/Objects/object_1.model', componentObjectId: 3, partIndex: 2,
    transform, filamentId: 1, name: 'Baked text', color: null, subtype: 'negative_part' as const,
    textInfo: info
  }
  const baked = { part: bakedPart, instance, hostId: 7, partIndex: 2 }
  const added = {
    part: {
      key: 'added-text', textInfo: info, subtype: 'modifier_part',
      position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
    } as EditorAddedPart,
    hostInstanceKey: instance.key
  }

  const standalone = resolveEditorTextSession({
    current, selectedInstance: { ...instance, textInfo: info }, baked, added: null
  })
  assert.equal(standalone.kind, 'standalone')
  assert.equal(standalone.value.text, 'Saved words')

  const saved = resolveEditorTextSession({ current, selectedInstance: instance, baked, added })
  assert.equal(saved.kind, 'baked')
  if (saved.kind !== 'baked') return
  assert.equal(saved.hostKey, instance.key)
  assert.equal(saved.partIndex, 2)
  assert.equal(saved.value.operation, 'negative_part')
  assert.deepEqual(saved.transform, transform)
  assert.notEqual(saved.transform, transform, 'the promotion record must not alias the live part')

  const live = resolveEditorTextSession({ current, selectedInstance: instance, baked: null, added })
  assert.equal(live.kind, 'added')
  if (live.kind !== 'added') return
  assert.equal(live.partKey, 'added-text')
  assert.equal(live.value.operation, 'modifier_part')

  const fresh = resolveEditorTextSession({ current, selectedInstance: instance, baked: null, added: null })
  assert.equal(fresh.kind, 'new')
  assert.equal(fresh.value.text, 'Text')
  assert.equal(fresh.value.fontSize, current.fontSize)
  assert.equal(current.text, 'Previous')
})

/** A session-added text part with a pose, on the default record. */
function addedText(scale: THREE.Vector3, record = info): EditorAddedPart {
  return {
    key: 'added-text', textInfo: record, subtype: 'normal_part',
    position: new THREE.Vector3(4, 5, 6), rotation: new THREE.Euler(0, 0, 0.3), scale
  } as EditorAddedPart
}

test('a text part scaled with the gizmo opens at its real size and is itself left alone', () => {
  const instance = instanceFromStagedImport(staged)
  const part = addedText(new THREE.Vector3(2, 2, 2), { ...info, textGap: 1, lineGap: 100, embeddedDepth: 0.5 })
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  assert.equal(session.kind, 'added')
  if (session.kind !== 'added') return
  assert.equal(session.absorbedScale, true)
  // Height into size and both gaps, depth into thickness and sink, as BambuStudio absorbs it.
  assert.ok(Math.abs(session.value.fontSize - 2 * info.fontSize) < 1e-9)
  assert.ok(Math.abs(session.value.textGap - 2) < 1e-9)
  assert.ok(Math.abs(session.value.lineGap! - (2 * 100 * info.fontSize) / 2048) < 1e-9)
  assert.ok(Math.abs(session.value.thickness - 2 * info.thickness) < 1e-9)
  assert.ok(Math.abs(session.value.embeddedDepth - 1) < 1e-9)
  // Opening only reads the part. Its scale leaves with the first rebuild that lands; taken out
  // here, a session that was closed again left the text at half the size it had.
  assert.deepEqual(part.scale.toArray(), [2, 2, 2])
  assert.deepEqual(part.position.toArray(), [4, 5, 6])
})

test('height and depth are absorbed separately, and an unscaled part opens untouched', () => {
  const instance = instanceFromStagedImport(staged)
  const lopsided = addedText(new THREE.Vector3(1.5, 1.5, 3))
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part: lopsided, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  if (session.kind !== 'added') return assert.fail('expected an added session')
  assert.ok(Math.abs(session.value.fontSize - 1.5 * info.fontSize) < 1e-9)
  assert.ok(Math.abs(session.value.thickness - 3 * info.thickness) < 1e-9)

  const plain = addedText(new THREE.Vector3(1, 1, 1))
  const untouched = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part: plain, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  if (untouched.kind !== 'added') return assert.fail('expected an added session')
  assert.equal(untouched.absorbedScale, false)
  assert.equal(untouched.value.fontSize, info.fontSize)
})

test('text that only counters its host scale is not mistaken for scaled text', () => {
  // Flat text on a host scaled 2x carries 1/2 in its matrix so it stays the size it was typed at.
  const instance = instanceFromStagedImport(staged)
  instance.scale.set(2, 2, 2)
  const flat = { ...info, surfaceType: 'horizontal' as const }
  const countered = addedText(new THREE.Vector3(0.5, 0.5, 0.5), flat)
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part: countered, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  if (session.kind !== 'added') return assert.fail('expected an added session')
  assert.equal(session.absorbedScale, false)
  assert.deepEqual(countered.scale.toArray(), [0.5, 0.5, 0.5])

  // Scaled 3x on top of that, the 3x is what is absorbed, and the part still holds all of it.
  const scaled = addedText(new THREE.Vector3(1.5, 1.5, 1.5), flat)
  const absorbed = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part: scaled, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  if (absorbed.kind !== 'added') return assert.fail('expected an added session')
  assert.ok(Math.abs(absorbed.value.fontSize - 3 * info.fontSize) < 1e-9)
  assert.deepEqual(scaled.scale.toArray(), [1.5, 1.5, 1.5])
})

test('a text stretched along its width alone has no scale to absorb', () => {
  const instance = instanceFromStagedImport(staged)
  const stretched = addedText(new THREE.Vector3(2, 1, 1), { ...info, surfaceType: 'horizontal' })
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part: stretched, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  if (session.kind !== 'added') return assert.fail('expected an added session')
  // Width is not a text setting, here or in BambuStudio, so nothing about the text has changed.
  assert.equal(session.absorbedScale, false)
  assert.equal(session.value.fontSize, info.fontSize)
})

test('flat text scaled back to an unscaled matrix on a scaled host is still read as scaled', () => {
  // On a host scaled 2x our flat text carries 1/2. Scaled 2x with the gizmo its matrix reads 1,
  // which is not "unscaled": the text is twice its recorded size on the plate.
  const instance = instanceFromStagedImport(staged)
  instance.scale.set(2, 2, 2)
  const doubled = addedText(new THREE.Vector3(1, 1, 1), { ...info, surfaceType: 'horizontal' })
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: null,
    added: { part: doubled, hostInstanceKey: instance.key }, hostInstances: [instance]
  })
  if (session.kind !== 'added') return assert.fail('expected an added session')
  assert.equal(session.absorbedScale, true)
  assert.ok(Math.abs(session.value.fontSize - 2 * info.fontSize) < 1e-9)
})

/** A saved text part as the scene hands it over. */
function bakedText(transform: number[], record = info) {
  return {
    entryPath: '3D/Objects/object_1.model', componentObjectId: 3, partIndex: 2,
    transform, filamentId: 1, name: 'Baked text', color: null, subtype: null, textInfo: record
  }
}

test('BambuStudio text is measured on the plate, whatever its placement mode', () => {
  // Studio's matrix carries the inverse of the host's scale: 1/2 on a host scaled 2x. Scaled 1.5x
  // with the gizmo it reads 0.75, and the text is 1.5 times its recorded size on the plate.
  const instance = instanceFromStagedImport(staged)
  instance.scale.set(2, 2, 2)
  const studio = { ...info, fontIndex: -1, surfaceType: 'surface' as const }
  const part = bakedText([0.75, 0, 0, 0, 0.75, 0, 0, 0, 0.75, 1, 2, 3], studio)
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: { part, instance, hostId: 7, partIndex: 2 }, added: null
  })
  if (session.kind !== 'baked') return assert.fail('expected a baked session')
  assert.equal(session.absorbedScale, true)
  assert.ok(Math.abs(session.value.fontSize - 1.5 * info.fontSize) < 1e-9)
  // The promotion record is left with what counters the host, so the text stays its size on it.
  assert.ok(Math.abs(session.transform[0]! - 0.5) < 1e-9)
})

test('text on a host that was stretched and then turned is measured through its exact matrix', () => {
  // Turning an unevenly scaled model gives it one, and its text must not read as scaled for that.
  const instance = instanceFromStagedImport(staged)
  const linear = new THREE.Matrix4().makeRotationX(0.7).multiply(new THREE.Matrix4().makeScale(1, 2, 3))
  const turned = threeMfTransformFromMatrix(linear)
  Object.assign(instance, { ...decomposeInstanceTransform(turned), exactMatrix: turned })
  const studio = { ...info, fontIndex: -1, surfaceType: 'surface' as const }
  const part = bakedText(threeMfTransformFromMatrix(linear.clone().invert()), studio)
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: { part, instance, hostId: 7, partIndex: 2 }, added: null
  })
  if (session.kind !== 'baked') return assert.fail('expected a baked session')
  assert.equal(session.absorbedScale, false)
  assert.equal(session.value.fontSize, info.fontSize)
})

test('flat text scaled with the gizmo on a stretched and turned host opens at its real size, however it was placed', () => {
  const instance = instanceFromStagedImport(staged)
  const turned = threeMfTransformFromMatrix(
    new THREE.Matrix4().makeRotationZ(0.5).multiply(new THREE.Matrix4().makeScale(1, 2, 1))
  )
  Object.assign(instance, { ...decomposeInstanceTransform(turned), exactMatrix: turned })
  const flat = { ...info, surfaceType: 'horizontal' as const }
  const placements: Array<[string, THREE.Vector3]> = [
    ['before the host was turned, countering its scale', new THREE.Vector3(1, 0.5, 1)],
    ['after, with the host taken into its vertices', new THREE.Vector3(1, 1, 1)]
  ]
  for (const [name, scale] of placements) {
    for (const factor of [1, 1.5]) {
      const part = addedText(scale.clone().multiplyScalar(factor), flat)
      part.rotation.set(0, 0, 0)
      const session = resolveEditorTextSession({
        current, selectedInstance: instance, baked: null,
        added: { part, hostInstanceKey: instance.key }, hostInstances: [instance]
      })
      if (session.kind !== 'added') return assert.fail('expected an added session')
      assert.ok(Math.abs(session.value.fontSize - factor * info.fontSize) < 1e-9, `${name}, scaled ${factor}: ${session.value.fontSize}`)
    }
  }
})

test('BambuStudio text opens at the angle its matrix carries, and ours at its recorded one', () => {
  const instance = instanceFromStagedImport(staged)
  // Studio's frame on a top face turned 40 degrees: X and Y turned about Z, Z left as the normal.
  const turn = THREE.MathUtils.degToRad(40)
  const frame = [Math.cos(turn), Math.sin(turn), 0, -Math.sin(turn), Math.cos(turn), 0, 0, 0, 1, 5, 6, 7]

  // The record still says 10: the part was turned with the ordinary gizmo after the text was made.
  const stale = bakedText(frame, { ...info, fontIndex: -1, rotateAngle: 10 })
  const studio = resolveEditorTextSession({
    current, selectedInstance: instance, baked: { part: stale, instance, hostId: 7, partIndex: 2 }, added: null
  })
  if (studio.kind !== 'baked') return assert.fail('expected a baked session')
  assert.ok(Math.abs(studio.value.rotateAngle - 40) < 1e-3)
  assert.equal(studio.studioAngle, studio.value.rotateAngle)

  // A record that agrees with the matrix is shown exactly as it was written.
  const agreeing = bakedText(frame, { ...info, fontIndex: -1, rotateAngle: 39.999996185302734 })
  const kept = resolveEditorTextSession({
    current, selectedInstance: instance, baked: { part: agreeing, instance, hostId: 7, partIndex: 2 }, added: null
  })
  if (kept.kind !== 'baked') return assert.fail('expected a baked session')
  assert.equal(kept.value.rotateAngle, 39.999996185302734)

  // Our own text keeps its angle in its vertices, so its matrix says nothing about it.
  const ours = bakedText(frame, { ...info, rotateAngle: 10 })
  const own = resolveEditorTextSession({
    current, selectedInstance: instance, baked: { part: ours, instance, hostId: 7, partIndex: 2 }, added: null
  })
  if (own.kind !== 'baked') return assert.fail('expected a baked session')
  assert.equal(own.value.rotateAngle, 10)
  assert.equal(own.studioAngle, null)
})

test('a saved text part scaled with the gizmo is promoted unscaled, leaving the saved part alone', () => {
  const instance = instanceFromStagedImport(staged)
  const transform = [2, 0, 0, 0, 2, 0, 0, 0, 2, 10, 20, 30]
  const bakedPart = {
    entryPath: '3D/Objects/object_1.model', componentObjectId: 3, partIndex: 2,
    transform, filamentId: 1, name: 'Baked text', color: null, subtype: null, textInfo: info
  }
  const session = resolveEditorTextSession({
    current, selectedInstance: instance, baked: { part: bakedPart, instance, hostId: 7, partIndex: 2 }, added: null
  })
  if (session.kind !== 'baked') return assert.fail('expected a baked session')
  assert.equal(session.absorbedScale, true)
  assert.ok(Math.abs(session.value.fontSize - 2 * info.fontSize) < 1e-9)
  session.transform.forEach((entry, index) => {
    assert.ok(Math.abs(entry - [1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 20, 30][index]!) < 1e-9)
  })
  assert.deepEqual(transform, [2, 0, 0, 0, 2, 0, 0, 0, 2, 10, 20, 30], 'the saved part was changed on open')
})

test('a saved object that is one text opens as an object, unless the text is turned inside it', () => {
  const part = {
    entryPath: '3D/3dmodel.model', componentObjectId: 4, partIndex: 0, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 3, 0],
    filamentId: 1, name: 'Text', color: null, subtype: 'normal_part' as const, textInfo: info
  }
  const open = (parts: typeof part[], added: { part: EditorAddedPart; hostInstanceKey: string } | null = null) => {
    const instance = { ...instanceFromStagedImport(staged), source: { kind: 'object' as const }, objectId: 4, parts }
    return resolveEditorTextSession({
      current, selectedInstance: instance, baked: added ? null : { part: parts[0]!, instance, hostId: 4, partIndex: 0 }, added
    }).kind
  }
  assert.equal(open([part]), 'standalone')
  assert.equal(open([{ ...part, transform: [0, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0] }]), 'baked')
  assert.equal(open([part, { ...part, partIndex: 1 }]), 'baked', 'one of several parts is a part')
  assert.equal(open([part], { part: addedText(new THREE.Vector3(1, 1, 1)), hostInstanceKey: 'host' }), 'added')
})
