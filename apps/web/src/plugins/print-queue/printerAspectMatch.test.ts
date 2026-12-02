/**
 * The queue's per-printer aspect chips. Pins the right-nozzle rule for a single-extruder file
 * that names no known printer model: its recorded extruder count must classify it, as the server
 * matcher does, so an H2D holding the filament only on its left nozzle is not shown as a match.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Printer, PrinterStatus, QueueItem } from '@printstream/shared'
import { matchPrinterAspects } from './printerAspectMatch'

/** An idle H2D whose white PLA is loaded only in `side`'s AMS (left: tray 0, nozzle 1; right: tray 4, nozzle 0). */
function h2dWithPlaOn(side: 'left' | 'right'): { printer: Printer; status: PrinterStatus } {
  const loaded = { slot: 0, filamentType: 'PLA', color: '#FFFFFF', remainPercent: 100, trayUuid: null }
  const empty = { slot: 0, filamentType: null, color: null, remainPercent: null, trayUuid: null }
  const status = {
    online: true,
    stage: 'idle',
    externalSpools: [],
    nozzles: [],
    ams: [
      { unitId: 0, type: 'ams-2-pro', nozzleId: 1, slots: [side === 'left' ? loaded : empty] },
      { unitId: 1, type: 'ams-2-pro', nozzleId: 0, slots: [side === 'right' ? loaded : empty] }
    ]
  } as unknown as PrinterStatus
  const printer = { id: 'h2d', name: 'H2D', model: 'H2D', currentPlateType: null } as unknown as Printer
  return { printer, status }
}

/** A queued one-filament file with no known model, recorded with `projectExtruderCount`. */
function queuedItem(projectExtruderCount: number | null): QueueItem {
  return {
    requiredFilaments: [{ id: 1, filamentType: 'PLA', color: '#FFFFFF' }],
    compatibleModels: [],
    projectExtruderCount,
    nozzleDiameters: [],
    plateType: null
  } as unknown as QueueItem
}

test('a single-extruder file matches only filament on the right nozzle of a dual-nozzle printer', () => {
  const left = h2dWithPlaOn('left')
  assert.equal(matchPrinterAspects(queuedItem(1), left.printer, left.status, false).material, 'mismatch')

  const right = h2dWithPlaOn('right')
  assert.equal(matchPrinterAspects(queuedItem(1), right.printer, right.status, false).material, 'match')
})

test('without a recorded count, a file naming no model is not restricted', () => {
  const left = h2dWithPlaOn('left')
  assert.equal(matchPrinterAspects(queuedItem(null), left.printer, left.status, false).material, 'match')
})
