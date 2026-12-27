/**
 * The queue's per-printer aspect chips. Pins the right-nozzle rule for a single-extruder file
 * that names no known printer model: its recorded extruder count must classify it, as the server
 * matcher does, so an H2D holding the filament only on its left nozzle is not shown as a match.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Printer, PrinterStatus, QueueItem } from '@printstream/shared'
import { findPrintStartBlocks } from '../../lib/printStartBlocks'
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
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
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

test('a printer changing filament stays in the start dialog, which says why it cannot start yet', () => {
  // Counted as busy it left the list, and the dialog claimed that no printer was connected and idle.
  const { printer, status } = h2dWithPlaOn('right')
  const changing = { ...status, filamentChange: { currentStepIndex: 0, currentStepLabel: 'Heat the nozzle', steps: ['Heat the nozzle'] } } as unknown as PrinterStatus
  assert.equal(matchPrinterAspects(queuedItem(1), printer, changing, false).idle, true)
  assert.deepEqual(findPrintStartBlocks([printer], { [printer.id]: changing }).map((block) => block.printerName), ['H2D'])
  assert.equal(matchPrinterAspects(queuedItem(1), printer, { ...status, stage: 'printing' }, false).idle, false)
})

test('the nozzle chip counts what is parked in a rack, as the print itself does', () => {
  const hotend = (nozzleId: number, diameter: string | null, onRack: boolean) => ({
    nozzleId, address: onRack ? nozzleId : null, diameter, onRack, present: true, infoReliable: true, health: 'normal', flow: 'standard'
  })
  const chip = (layout: 'ab' | 'direct', sliced: string, parked: string | null, nozzleId = 0) => {
    const status = {
      online: true, stage: 'idle', externalSpools: [], ams: [],
      nozzles: [{ extruderId: 0, diameter: '0.4' }, ...(layout === 'ab' ? [{ extruderId: 1, diameter: '0.4' }] : [])],
      nozzleRack: { layout, nozzles: [hotend(0, '0.4', false), ...(layout === 'ab' ? [hotend(1, '0.4', false)] : []), hotend(2, parked, true)] }
    } as unknown as PrinterStatus
    const printer = { id: 'p', name: 'P', model: layout === 'ab' ? 'H2C' : 'H3C', currentPlateType: null, currentNozzleDiameters: [] } as unknown as Printer
    const item = { ...queuedItem(2), requiredFilaments: [{ id: 1, filamentType: 'PLA', color: '#FFFFFF', nozzleId, nozzleDiameter: sliced }], nozzleDiameters: [sliced] } as QueueItem
    const { nozzle, nozzleLabel } = matchPrinterAspects(item, printer, status, false)
    return `${nozzle} ${nozzleLabel}`
  }

  assert.equal(chip('ab', '0.6', '0.6'), 'match 0.4/0.6 mm')
  assert.equal(chip('ab', '0.6', '0.6', 1), 'mismatch 0.4/0.6 mm', 'the left nozzle takes nothing from the rack')
  assert.equal(chip('ab', '0.8', '0.6'), 'mismatch 0.4/0.6 mm')
  assert.equal(chip('ab', '0.8', null), 'unknown 0.4 mm')
  assert.equal(chip('direct', '0.6', '0.6'), 'match 0.4/0.6 mm')
  assert.equal(chip('direct', '0.8', '0.6'), 'mismatch 0.4/0.6 mm')
})
