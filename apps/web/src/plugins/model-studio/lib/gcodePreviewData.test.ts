import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { RACK_GCODE, TWO_OBJECTS } from './gcodePlates.testkit'
import { buildBeadRecords } from './gcodeBeadRecords'
import { BEAD_SIDE_TRIANGLES } from './gcodeBeadShape'
import { parseGcodeLayers } from './gcodeParse'
import { arrayBuffersOf, buildGcodeBeads, HEAVY_PLATE_TRIANGLES, isHeavyPlate, prepareGcodePreview, type GcodePreviewData } from './gcodePreviewData'

const parsePlate = (): ReturnType<typeof parseGcodeLayers> => parseGcodeLayers([
  'M83', '; CHANGE_LAYER', '; FEATURE: Outer wall', '; LINE_WIDTH: 0.42', '; LAYER_HEIGHT: 0.2',
  'G1 X10 Y10 Z0.2 F3000', 'G1 X50 Y10 E1', 'G1 X50 Y50 E1'
].join('\n'))

test('the drawing method switches just above the heavy plate limit', () => {
  const atLimit = Math.floor(HEAVY_PLATE_TRIANGLES / BEAD_SIDE_TRIANGLES)
  assert.equal(isHeavyPlate(atLimit), false)
  assert.equal(isHeavyPlate(atLimit + 1), true)
  assert.equal(buildGcodeBeads(parsePlate()).kind, 'mesh', 'an ordinary plate is drawn as triangles')
})

test('a device that cannot allocate the triangles gets the compact records', (context) => {
  // Only the triangles have normals in an Int8Array, so this refuses their memory and no other.
  context.mock.property(globalThis, 'Int8Array', class {
    constructor() {
      throw new RangeError('Array buffer allocation failed')
    }
  } as unknown as Int8ArrayConstructor)
  assert.equal(buildGcodeBeads(parsePlate()).kind, 'records')
})

test('a prepared preview reaches the page complete, with every array moved and none copied', () => {
  const prepare = (gcode: string, heavy: boolean): GcodePreviewData => {
    const data = prepareGcodePreview(new TextEncoder().encode(gcode))
    return heavy ? { ...data, beads: buildBeadRecords(data.parsed) } : data
  }
  for (const gcode of [RACK_GCODE, TWO_OBJECTS]) {
    for (const heavy of [false, true]) {
      const data = prepare(gcode, heavy)
      const buffers = [...arrayBuffersOf(data)]
      // As `postMessage` sends it.
      const received = structuredClone(data, { transfer: buffers })
      assert.deepEqual(received, prepare(gcode, heavy))
      assert.ok(buffers.length > 20 && buffers.every((buffer) => buffer.byteLength === 0))
      assert.equal(data.parsed.extrusionObjectIds.length, 0, 'left with the sender as well')
      assert.equal(data.moveEnds.extrusion.steps.length, 0, 'left with the sender as well')
    }
  }
})

test('the installed three still treats a headset target like the canvas', () => {
  // `matchingFrameTarget` leans on this undocumented flag for the canvas's colours. If an upgrade
  // drops it, heavy plates come out too dark: compare the pictures with the benchmark page.
  const three = readFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('three')), 'three.module.js'), 'utf8')
  assert.match(three, /_currentRenderTarget\.isXRRenderTarget === true \? _currentRenderTarget\.texture\.colorSpace/)
  assert.match(three, /_currentRenderTarget === null \|\| _currentRenderTarget\.isXRRenderTarget === true/)
})
