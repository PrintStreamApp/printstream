/**
 * Dispatch-target resolution for a queued item, as the server places it from a stored row.
 *
 * Pins the right-nozzle rule on the server path: a single-nozzle file sent to a dual-nozzle
 * printer must be matched to a right-nozzle tray, both when the row records the file's extruder
 * count and when the person waived the sliced-for model check, so the dispatch guard is never
 * handed a left-nozzle tray it then refuses.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText, type PrinterStatus } from '@printstream/shared'
import { resolveDispatchTarget, type ServerPrinterContext } from './eligibility.js'
import { toQueueItemPlacement } from './store.js'

const EXACT = { allowTypeOnlyMatch: false }

/** An idle H2D with white PLA on the left nozzle (tray 0) and on the right nozzle (tray 4). */
function h2d(): ServerPrinterContext {
  const slot = { slot: 0, filamentType: 'PLA', color: '#FFFFFF', remainPercent: 100, trayUuid: null }
  return {
    printerId: 'h2d',
    name: 'H2D',
    model: 'H2D',
    status: {
      online: true,
      stage: 'idle',
      externalSpools: [],
      ams: [
        { unitId: 0, type: 'ams-2-pro', nozzleId: 1, slots: [slot] },
        { unitId: 1, type: 'ams-2-pro', nozzleId: 0, slots: [slot] }
      ]
    } as unknown as PrinterStatus
  }
}

/** A stored queue row for a one-filament file, as `toQueueItemPlacement` reads it. */
function storedRow(compatibleModels: string[], projectExtruderCount: number | null, nozzleDiameters: string[] = []) {
  return {
    targetKind: 'any',
    targetPrinterId: null,
    targetModel: null,
    requiredFilamentsJson: JSON.stringify([{ id: 1, filamentType: 'PLA', color: '#FFFFFF' }]),
    compatibleModelsJson: JSON.stringify(compatibleModels),
    projectExtruderCount,
    nozzleDiametersJson: JSON.stringify(nozzleDiameters)
  }
}

test('a P1S-sliced item started on an H2D with the model override gets the right-nozzle tray', () => {
  const placement = toQueueItemPlacement(storedRow(['P1S'], null))

  const target = resolveDispatchTarget(placement, [h2d()], EXACT, 'h2d', undefined, true)
  assert.deepEqual(target, { ok: true, printerId: 'h2d', amsMapping: [4] })

  // The override is still what lets it run there at all.
  assert.equal(resolveDispatchTarget(placement, [h2d()], EXACT, 'h2d', undefined, false).ok, false)
})

test('a stored extruder count reaches the matcher for a file that names no known model', () => {
  const placement = toQueueItemPlacement(storedRow([], 1))
  assert.equal(placement.projectExtruderCount, 1)

  // The "start all" sweep path: no explicit printer, the matcher recommends one.
  assert.deepEqual(resolveDispatchTarget(placement, [h2d()], EXACT), { ok: true, printerId: 'h2d', amsMapping: [4] })
})

test('a printer with another nozzle size is passed over for one that fits, by reported or saved size', () => {
  const p1s = (printerId: string, reported: string | null, saved?: '0.4' | '0.6'): ServerPrinterContext => ({
    ...h2d(),
    printerId,
    model: 'P1S',
    status: { ...h2d().status, nozzles: [{ extruderId: 0, diameter: reported }] } as PrinterStatus,
    savedNozzleDiameters: saved ? [{ extruderId: 0, diameter: saved }] : []
  })
  // A plain single-nozzle slice names the size on the plate, not per filament.
  const placement = toQueueItemPlacement(storedRow(['P1S'], 1, ['0.6']))
  const picked = (...contexts: ServerPrinterContext[]) => {
    const target = resolveDispatchTarget(placement, contexts, EXACT)
    return target.ok ? target.printerId : null
  }
  assert.equal(picked(p1s('small', '0.4'), p1s('fits', '0.6')), 'fits')
  assert.equal(picked(p1s('small', null, '0.4'), p1s('fits', null, '0.6')), 'fits')
  assert.equal(picked(p1s('reported', '0.6', '0.4')), 'reported', 'what is fitted counts, not what was saved')
  // A size nobody knows holds nothing back, as at the start itself.
  assert.equal(picked(p1s('unknown', null)), 'unknown')
  const refused = resolveDispatchTarget(placement, [p1s('small', '0.4')], EXACT)
  assert.ok(!refused.ok)
  assert.equal(renderText('en-US', refused.reason), 'Nozzle: sliced for 0.6 mm, printer is set to 0.4 mm')
})
