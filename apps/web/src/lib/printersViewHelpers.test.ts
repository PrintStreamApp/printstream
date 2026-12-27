import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AmsUnit, Printer, PrinterStatus } from '@printstream/shared'
import { readSourceFile } from '../test-utils/sourceTree.js'
import {
  amsUnitSlotSpan,
  derivePrinterStateBucket,
  filamentPresetLabel,
  formatDualNozzleHardware,
  formatHistoryResultsSummary,
  groupPrintersForOverview,
  historyResultLabel,
  installedPlateTypeChoices,
  matchesPrinterStateFilter,
  shouldPreferTrackedActiveJobName,
  printerStateSortRank,
  shouldShowPrinterOverviewDirectoryControls
} from './printersViewHelpers.js'

const BAMBU_RFID = '0F674662BC86478AA008E7CCAD3B3A2A'

test('printer overview directory controls only appear for a multi-printer fleet', () => {
  assert.equal(shouldShowPrinterOverviewDirectoryControls(0), false)
  assert.equal(shouldShowPrinterOverviewDirectoryControls(1), false)
  assert.equal(shouldShowPrinterOverviewDirectoryControls(2), true)
})

test('PrintersView uses the fleet-only condition for its overview toolbar', async () => {
  const { source } = await readSourceFile('pages/PrintersView.tsx')

  assert.match(source, /\{showOverviewDirectoryControls && \(\s*<PrinterOverviewToolbar/)
})

test('filamentPresetLabel surfaces the Bambu preset name for a scanned Bambu spool', () => {
  assert.equal(
    filamentPresetLabel('GFA00', 'PLA', 'PLA', { trayUuid: BAMBU_RFID }),
    'Bambu PLA Basic'
  )
})

test('filamentPresetLabel uses the plain type for custom filament assigned a Bambu preset without an RFID tag', () => {
  // A custom spool mapped to "Bambu PLA Basic" for slicing (GFA00) but with no scanned tag is not
  // genuine Bambu filament, so it reads "PLA", never "Bambu PLA Basic".
  assert.equal(filamentPresetLabel('GFA00', 'PLA', 'PLA', { trayUuid: null }), 'PLA')
})

test('filamentPresetLabel uses the plain type for custom filament with no preset or RFID tag', () => {
  assert.equal(filamentPresetLabel(null, 'PLA', 'PLA'), 'PLA')
})

test('filamentPresetLabel never prepends "Bambu" to the material fallback for non-RFID filament', () => {
  assert.equal(filamentPresetLabel('GFA00', 'PLA', null, { trayUuid: null }), 'PLA')
})

test('filamentPresetLabel still prepends "Bambu" to the material fallback for a scanned spool without a mapped preset', () => {
  assert.equal(filamentPresetLabel('GFUNKNOWN', 'PLA', null, { trayUuid: BAMBU_RFID }), 'Bambu PLA')
})

// amsUnitSlotSpan only reads slots.length, so a minimal fixture suffices.
const unitWithSlots = (count: number): AmsUnit => ({ slots: new Array(count).fill({}) } as unknown as AmsUnit)

test('amsUnitSlotSpan gives single-slot units (AMS HT) a two-column span so the header fits', () => {
  assert.equal(amsUnitSlotSpan(unitWithSlots(1)), 2)
})

test('amsUnitSlotSpan spans multi-slot units by slot count, capped at four', () => {
  assert.equal(amsUnitSlotSpan(unitWithSlots(4)), 4)
  assert.equal(amsUnitSlotSpan(unitWithSlots(6)), 4)
})

// The state grading reads only these four fields, so a minimal fixture suffices.
const stateStatus = (
  stage: PrinterStatus['stage'],
  deviceError: PrinterStatus['deviceError'] = null,
  hmsErrors: PrinterStatus['hmsErrors'] = []
): PrinterStatus => ({ online: true, stage, deviceError, hmsErrors } as unknown as PrinterStatus)

const CANCELLED_ERROR = { code: '0300400C', message: 'The task was canceled.' }

test('an intentional pause stays in the paused fleet bucket unless a real fault coexists', () => {
  const pause = { code: '03008013', message: 'Task paused due to the pause command added to the file.' }
  const paused = stateStatus('paused', pause)
  assert.equal(derivePrinterStateBucket(paused), 'paused')
  assert.equal(matchesPrinterStateFilter(paused, 'paused'), true)
  assert.equal(matchesPrinterStateFilter(paused, 'error'), false)
  assert.equal(derivePrinterStateBucket(stateStatus('paused', pause, [
    { code: '0700220000020001', message: 'Filament has run out.' }
  ])), 'error')
})

test('a cancelled print does not grade the printer as an error', () => {
  // Cancelling leaves the printer on the FAILED stage with a `print_error`, which
  // is the same shape a jam produces. Graded literally it sorted the printer to
  // the top of the fleet view under "needs attention" with nothing wrong with it.
  const cancelled = stateStatus('failed', CANCELLED_ERROR)
  assert.equal(derivePrinterStateBucket(cancelled), 'idle')
  assert.equal(printerStateSortRank(cancelled), 1)
  assert.equal(matchesPrinterStateFilter(cancelled, 'error'), false)
  // ...and it must land in some bucket: filtering by Idle has to find it, or a
  // cancelled printer matches no filter at all.
  assert.equal(matchesPrinterStateFilter(cancelled, 'idle'), true)
})

test('a genuine failure still grades as an error', () => {
  const failedWithCode = stateStatus('failed', { code: '0C008043', message: 'Nozzle clumping detected' })
  assert.equal(derivePrinterStateBucket(failedWithCode), 'error')
  assert.equal(printerStateSortRank(failedWithCode), 3)
  assert.equal(matchesPrinterStateFilter(failedWithCode, 'error'), true)

  // A failure the printer did not explain is still a failure.
  const failedSilently = stateStatus('failed')
  assert.equal(derivePrinterStateBucket(failedSilently), 'error')
  assert.equal(matchesPrinterStateFilter(failedSilently, 'error'), true)
})

test('an HMS alert alongside a cancellation still grades as an error', () => {
  const status = stateStatus('failed', CANCELLED_ERROR, [
    { code: '0700220000020001', message: 'AMS A Slot 3 filament has run out.' }
  ])
  assert.equal(derivePrinterStateBucket(status), 'error')
  assert.equal(matchesPrinterStateFilter(status, 'error'), true)
})

test('the history Result filter shows a label for each stored result, not the raw value', () => {
  assert.equal(historyResultLabel('success'), 'Succeeded')
  assert.equal(historyResultLabel('cancelled'), 'Cancelled')
  assert.equal(formatHistoryResultsSummary(['failed']), 'Failed')
  assert.equal(formatHistoryResultsSummary(['failed', 'unknown']), '2 results')
})

test('bridge groups pin the unknown and bridgeless buckets last by key, whatever the bridges are named', () => {
  const printer = (id: string, bridgeId: string | null) => ({ id, model: 'X1C', bridgeId } as unknown as Printer)
  const names: Record<string, string> = { b1: 'Unknown shelf', b2: 'Attic' }
  const groups = groupPrintersForOverview(
    [printer('p1', 'b1'), printer('p2', null), printer('p3', 'gone'), printer('p4', 'b2')],
    {},
    'bridge',
    (bridgeId) => (bridgeId ? names[bridgeId] ?? null : null)
  )
  assert.equal(groups.length, 4)
  assert.deepEqual(groups.slice(0, 2).map((group) => group.label), ['Attic', 'Unknown shelf'])
  assert.deepEqual(new Set(groups.slice(2).map((group) => group.key)), new Set(['__none__', 'gone']))
})

test('a tracked job name wins only over a live name with a generic plate suffix', () => {
  assert.equal(shouldPreferTrackedActiveJobName('Model - plate_4', 'Model - Front Nine'), true)
  assert.equal(shouldPreferTrackedActiveJobName('Model - Plate 4', 'Model - Front Nine'), true)
  assert.equal(shouldPreferTrackedActiveJobName('Model - Back Nine', 'Model - Front Nine'), false)
})

test('the printer form offers only the plates the model takes, and keeps the one already set', () => {
  assert.deepEqual(installedPlateTypeChoices('P1S', null), ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Smooth PEI Plate', 'Supertack Plate', 'Textured PEI Plate'])
  // The H3C has neither a Cool Plate nor a smooth PEI one, under either of its names.
  assert.deepEqual(installedPlateTypeChoices('H3C', null), ['Engineering Plate', 'Supertack Plate', 'Textured PEI Plate'])
  assert.deepEqual(installedPlateTypeChoices('H2D', null), ['Engineering Plate', 'High Temp Plate', 'Smooth PEI Plate', 'Supertack Plate', 'Textured PEI Plate'])
  assert.deepEqual(installedPlateTypeChoices('H3C', 'Cool Plate'), ['Cool Plate', 'Engineering Plate', 'Supertack Plate', 'Textured PEI Plate'])
  assert.deepEqual(installedPlateTypeChoices('H3C', 'Textured PEI Plate'), ['Engineering Plate', 'Supertack Plate', 'Textured PEI Plate'])
})

test('a two-nozzle printer names each nozzle only when they differ', () => {
  const nozzle = (extruderId: number, flow: 'standard' | 'high') => ({
    extruderId, diameter: '0.4', typeCode: null, material: 'hardened-steel', flow, currentTemp: 23, targetTemp: 0
  }) as PrinterStatus['nozzles'][number]
  assert.deepEqual(formatDualNozzleHardware([nozzle(0, 'standard'), nozzle(1, 'standard')]), ['0.4 mm · Hardened steel · Standard flow'])
  assert.deepEqual(formatDualNozzleHardware([nozzle(0, 'high'), nozzle(1, 'standard')]), [
    'Left nozzle · 0.4 mm · Hardened steel · Standard flow',
    'Right nozzle · 0.4 mm · Hardened steel · High Flow'
  ])
  assert.deepEqual(formatDualNozzleHardware([]), [])
})
