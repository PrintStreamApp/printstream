/**
 * The project's extruder count on real sliced files, end to end through the reader and the DTO
 * the print dialogs receive. It decides whether a file prints only on the right nozzle of a
 * dual-nozzle printer, and the model-list fallback would hide a dropped field exactly where it
 * matters most (a custom printer preset with no recognised model), so it is checked on its own.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { toThreeMfIndexDto } from '@printstream/shared/three-mf'
import { readPlateIndex } from './three-mf-reader.js'

const DEMO_LIBRARY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../data/demo-library')

// The demo library ships only in the private repository; the public snapshot leaves it out, so
// the check runs wherever the sliced files exist and is skipped where they do not.
const demoLibraryMissing = existsSync(DEMO_LIBRARY) ? false : 'the demo library is not in this checkout'

test('a file sliced for an X1C/P1S reads one extruder, an H2D file two, and the DTO carries both', { skip: demoLibraryMissing }, async () => {
  const single = await readPlateIndex(path.join(DEMO_LIBRARY, 'Card Holder (3 rows).gcode.3mf'))
  const dual = await readPlateIndex(path.join(DEMO_LIBRARY, 'Rail Mount.gcode.3mf'))
  assert.equal(single.projectExtruderCount, 1)
  assert.equal(dual.projectExtruderCount, 2)
  assert.equal(toThreeMfIndexDto(single).projectExtruderCount, 1)
  assert.equal(toThreeMfIndexDto(dual).projectExtruderCount, 2)
})
