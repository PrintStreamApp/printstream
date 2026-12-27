import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KNOWN_BAMBU_PRINTER_MODEL_KEYS } from '../bambu-model-keys.js'
import type { PrinterModel } from '../printer-contracts.js'
import { normalizePrinterModelName } from './index-parser.js'
import { buildSceneManifest } from './scene-parser.js'

const MODEL_SETTINGS_XML = '<config><object id="1"><part id="1" subtype="normal_part"/></object><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate></config>'
const ROOT_MODEL_XML = '<model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices/><triangles/></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>'

/** The scene of a one-object project with these settings, optionally shown for a chosen printer. */
function sceneOf(settings: Record<string, unknown>, printer?: PrinterModel) {
  return buildSceneManifest({
    rootModelXml: ROOT_MODEL_XML,
    modelSettingsXml: MODEL_SETTINGS_XML,
    projectSettingsJson: JSON.stringify(settings)
  }, 1, printer)
}

test('every printer is recognised by name and drawn with its own bed', () => {
  // A printer missing here is drawn on a 256 mm bed around its centre, and everything placed on it
  // is saved off the real one. The H3C and P3C were missing when their support was first built.
  for (const model of KNOWN_BAMBU_PRINTER_MODEL_KEYS) {
    assert.equal(normalizePrinterModelName(`Bambu Lab ${model} 0.4 nozzle`), model)
    const { bed } = sceneOf({}, model as PrinterModel)
    assert.deepEqual([bed.minX, bed.minY], [0, 0], `${model} has no bed of its own`)
    assert.ok((bed.maxZ ?? 0) > 0, `${model} has no height`)
  }
  const size = (model: PrinterModel) => { const { bed } = sceneOf({}, model); return [bed.maxX, bed.maxY, bed.maxZ] }
  assert.deepEqual(size('H3C'), [330, 320, 325])
  assert.deepEqual(size('P3C'), [256, 256, 260])
  assert.equal(normalizePrinterModelName('N10'), 'H3C')
  assert.equal(normalizePrinterModelName('N11-V2'), 'P3C')
})

test('a project that does not mention a prime tower gets one on its own bed, one that refuses it does not', () => {
  // Choosing a printer turns the tower on; a project left without one was saved with no position and
  // could not be sliced in two materials on an H2D.
  const { bed, primeTower } = sceneOf({ filament_colour: ['#FFFFFF', '#FF0000'] })
  assert.ok(primeTower)
  assert.ok(primeTower.x > bed.minX && primeTower.x < bed.maxX, `${primeTower.x}`)
  assert.ok(primeTower.y > bed.minY && primeTower.y < bed.maxY, `${primeTower.y}`)

  const known = sceneOf({ printer_settings_id: 'Bambu Lab H2D 0.4 nozzle', enable_prime_tower: '1' }).primeTower
  assert.deepEqual([known?.x, known?.y], [165, 250], "Bambu Studio's own default stays")
  assert.equal(sceneOf({ enable_prime_tower: '0' }).primeTower, null)
})
