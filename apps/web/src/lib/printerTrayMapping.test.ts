/**
 * The print dialogs' tray picker on a dual-nozzle printer: a file sliced for a single-nozzle
 * printer offers only the trays feeding the right nozzle, and an AMS HT reads "HT-A" the way
 * BambuStudio names it. The React picker cannot be mounted under the node runner (see
 * the web development notes), so this drives the pure pieces it renders from: the tray groups, the
 * per-printer nozzle resolution and the filter.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileNozzleLayout, withPrintNozzleIds, type FilamentCompatibilityIssue, type PrinterStatus, type ThreeMfProjectFilament } from '@printstream/shared'
import { buildPrinterTrayGroups, formatCompatibilityIssue, mappedTrayLabel, requiredMaterialLabel } from './libraryViewHelpers'
import { printerSlotLabeller } from './lowFilament'
import { amsSlotMenuLabel, amsSlotName, amsSlotTitle, amsUnitName, filterTrayGroupsForFilament } from './printerTrayMapping'

function slot(slotId: number) {
  return {
    slot: slotId, trayName: null, filamentType: 'PLA', color: '#FFFFFF', colors: ['#FFFFFF'], remainPercent: 80,
    active: false, isReading: false, trayInfoIdx: 'GFA00', trayUuid: null, occupied: true
  }
}

function unit(unitId: number, type: string, nozzleId: number, slotCount: number) {
  return {
    unitId, type, nozzleId, supportDrying: true, dryTimeRemainingMinutes: null, dryingActive: false, dryFilament: null,
    dryTemperature: null, dryDurationHours: null, humidityPercent: null, humidityLevel: null, temperature: null,
    slots: Array.from({ length: slotCount }, (_unused, index) => slot(index))
  }
}

function spool(amsId: number, nozzleId: number) {
  return {
    amsId, nozzleId, filamentType: 'PLA', color: '#FFFFFF', colors: ['#FFFFFF'], trayName: null, trayInfoIdx: null,
    remainPercent: null, trayUuid: null
  }
}

/** An X2D: a left AMS 2 Pro (nozzle 1), a right AMS HT (unit 128, nozzle 0), and both external spools. */
const x2dStatus = {
  nozzles: [{ extruderId: 0 }, { extruderId: 1 }],
  externalSpools: [spool(254, 1), spool(255, 0)],
  ams: [unit(0, 'ams-2-pro', 1, 4), unit(128, 'ams-ht', 0, 1)]
} as unknown as PrinterStatus

const pla = (nozzleId: number | null): ThreeMfProjectFilament => ({
  id: 1, filamentType: 'PLA', filamentName: 'Bambu PLA Basic', color: '#FFFFFF', nozzleId, chamberTemperature: null
})

/** Mapping values the picker would offer one filament. */
function offeredTrays(filaments: ThreeMfProjectFilament[]): number[] {
  return filterTrayGroupsForFilament(buildPrinterTrayGroups(x2dStatus), filaments[0]?.nozzleId ?? null)
    .flatMap((group) => group.trays.map((tray) => tray.mappingValue))
}

test('a P1S file on an X2D is offered only the right-nozzle trays: Ext-R and the AMS HT', () => {
  const layout = fileNozzleLayout({ projectExtruderCount: 1, compatiblePrinterModels: ['P1S'] })
  assert.deepEqual(offeredTrays(withPrintNozzleIds([pla(null)], layout, 'X2D')), [128, 255])
  // H2D and H2C follow the same rule.
  assert.deepEqual(offeredTrays(withPrintNozzleIds([pla(null)], layout, 'H2D')), [128, 255])
  assert.deepEqual(offeredTrays(withPrintNozzleIds([pla(null)], layout, 'H2C')), [128, 255])
})

test('an X2D-sliced file keeps its own bindings, and an unknown file is unrestricted', () => {
  const dual = fileNozzleLayout({ projectExtruderCount: 2, compatiblePrinterModels: ['X2D'] })
  assert.deepEqual(offeredTrays(withPrintNozzleIds([pla(1)], dual, 'X2D')), [0, 1, 2, 3, 254])
  assert.deepEqual(offeredTrays(withPrintNozzleIds([pla(null)], dual, 'X2D')), [0, 1, 2, 3, 128, 254, 255])
  assert.deepEqual(offeredTrays(withPrintNozzleIds([pla(null)], fileNozzleLayout({}), 'X2D')), [0, 1, 2, 3, 128, 254, 255])
})

test('an AMS HT is labelled HT-A in the picker heading, its badge and its slot name', () => {
  const groups = buildPrinterTrayGroups(x2dStatus)
  const ams = groups.find((group) => group.key === 'ams-0')
  const ht = groups.find((group) => group.key === 'ams-128')
  assert.equal(ams?.label, 'AMS A · Left nozzle')
  assert.equal(ams?.trays[0]?.badgeLabel, 'A1')
  assert.equal(ht?.label, 'HT-A · Right nozzle')
  assert.equal(ht?.trays[0]?.badgeLabel, 'HT-A')
  assert.equal(mappedTrayLabel(ht!.trays[0]!), 'HT-A')
  assert.equal(mappedTrayLabel(ams!.trays[1]!), 'AMS A Slot 2')
  assert.equal(printerSlotLabeller(x2dStatus)(128), 'HT-A')
})

test('the shared unit and slot names read HT-B for the second AMS HT and AMS A for a regular unit', () => {
  assert.equal(amsUnitName(0), 'AMS A')
  assert.equal(amsUnitName(129), 'HT-B')
  assert.equal(amsSlotName(0, 1), 'AMS A slot 2')
  assert.equal(amsSlotName(129, 0), 'HT-B')
  assert.equal(amsSlotTitle(0, 1), 'AMS A2')
  assert.equal(amsSlotTitle(128, 0), 'HT-A')
  assert.equal(amsSlotMenuLabel(128, 0, 'PLA'), 'HT-A · PLA')
  assert.equal(amsSlotMenuLabel(1, 0, 'PLA'), 'AMS B slot 1 (PLA)')
})

test('sentences that say "AMS A" name an AMS HT without the "AMS"', async () => {
  const { amsUnitDryingActionLabel, amsUnitDryingTitle, amsUnitRefreshLabel } = await import('./printerTrayMapping')
  const { formatSwitchInputFeeds } = await import('./filamentTrackSwitchHelpers')
  assert.equal(amsUnitDryingTitle(0), 'AMS A drying')
  assert.equal(amsUnitDryingTitle(128), 'HT-A drying')
  assert.equal(amsUnitRefreshLabel(1), 'Refresh AMS B')
  assert.equal(amsUnitRefreshLabel(129), 'Refresh HT-B')
  assert.equal(amsUnitDryingActionLabel(128, false), 'Start HT-A drying')
  assert.equal(amsUnitDryingActionLabel(128, true), 'View HT-A drying')
  assert.equal(amsUnitDryingActionLabel(0, true), 'View AMS A drying')
  assert.equal(formatSwitchInputFeeds([0, 1]), 'feeds AMS A, B')
  assert.equal(formatSwitchInputFeeds([0, 128]), 'feeds AMS A, HT-A')
  assert.equal(formatSwitchInputFeeds([]), null)
})

test('a unit of a one-nozzle printer is headed by its own name alone', () => {
  const status = { ...x2dStatus, nozzles: x2dStatus.nozzles.slice(0, 1) }
  assert.equal(buildPrinterTrayGroups(status).find((group) => group.key === 'ams-0')?.label, 'AMS A')
})

test('a material mismatch names the sliced type as the AMS does', () => {
  const issue = { filamentId: 2, requiredFilamentName: 'Bambu PLA Basic', requiredFilamentType: 'PLA-BASIC', trayLabel: 'AMS A Slot 1', selectedFilamentType: 'ABS', typeMismatch: true, nozzleMismatch: false }
  assert.equal(formatCompatibilityIssue(issue as unknown as FilamentCompatibilityIssue), '#2 Bambu PLA Basic: AMS A Slot 1 has ABS, expected PLA')
})

test('a sliced material without a preset name goes by its type as the AMS writes it', () => {
  assert.equal(requiredMaterialLabel({ filamentName: null, filamentType: 'PLA-BASIC' }, 'White'), 'PLA \u00b7 White')
  assert.equal(requiredMaterialLabel({ filamentName: 'Bambu PLA Basic', filamentType: 'PLA-BASIC' }, null), 'Bambu PLA Basic')
})
