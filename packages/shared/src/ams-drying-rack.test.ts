/**
 * Drying on the AMS units built into a nozzle rack (AMS-3H, AMS-3P) and through the P3C's drying
 * module: their own figures, the slots a cycle covers, and the refusals the printer reports. The
 * AMS 2 Pro and AMS HT rules are in `ams-drying.test.ts` and must not move because of these.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  amsDryingRefusalReasons,
  amsDryingTarget,
  amsDryingTemperatureRange,
  amsUnitRotatesSpoolsWhileDrying,
  assessAmsDryingRisk,
  canAmsFullyDry,
  defaultAmsDryingProfile,
  dryingCoolingTemperature,
  isAmsDryingAreaInPrintUse,
  maxAmsDryingTemperatureWhilePrinting,
  maxSafeAmsDryingTemperature,
  recommendedAmsDryingDurationHours,
  recommendedAmsDryingTemperature,
  validateAmsDryingStart
} from './ams-drying.js'
import { amsUnitSchema, printerCommandSchema, type AmsUnit } from './printer-contracts.js'

const slot = (index: number, filamentType: string | null) => ({
  slot: index, trayName: null, filamentType, color: null, colors: [], remainPercent: null, active: false,
  isReading: false, occupied: filamentType != null, trayInfoIdx: null, caliIdx: null, k: null, trayUuid: null
})

function unit(overrides: Partial<AmsUnit> = {}): AmsUnit {
  return amsUnitSchema.parse({
    unitId: 32, type: 'ams-3h', nozzleId: null, supportDrying: true, dryTimeRemainingMinutes: null,
    dryingActive: false, dryFilament: null, dryTemperature: null, dryDurationHours: null,
    humidityPercent: null, humidityLevel: null, temperature: null, slots: [], ...overrides
  })
}

test('the rack units use their own columns of Bambu\'s drying table', () => {
  // PLA is dried 10 C hotter than in an AMS HT, and tolerates 60 C threaded where an AMS HT allows 45.
  assert.equal(recommendedAmsDryingTemperature('PLA', { unitType: 'ams-3h' }), 55)
  assert.equal(maxSafeAmsDryingTemperature('PLA', 'ams-3h'), 60)
  // TPU while printing: 65 on a rack unit, 45 on an AMS HT.
  assert.equal(recommendedAmsDryingTemperature('TPU', { printing: true, unitType: 'ams-3h' }), 65)
  // ABS runs cooler and longer on the AMS-3P than on the AMS-3H.
  assert.equal(recommendedAmsDryingTemperature('ABS', { unitType: 'ams-3h' }), 80)
  assert.equal(recommendedAmsDryingDurationHours('ABS', 'ams-3h'), 8)
  assert.equal(recommendedAmsDryingTemperature('ABS', { unitType: 'ams-3p' }), 75)
  assert.equal(recommendedAmsDryingDurationHours('ABS', 'ams-3p'), 12)
  assert.equal(recommendedAmsDryingDurationHours('TPU', 'ams-3h'), 18)
  // The cooling target is the softening point, which is far above the old 90 C command limit for nylon.
  assert.equal(dryingCoolingTemperature('PLA', 'ams-3h'), 65)
  assert.equal(dryingCoolingTemperature('PA', 'ams-3p'), 150)
})

test('the AMS 2 Pro and AMS HT figures are untouched by the rack columns', () => {
  assert.equal(recommendedAmsDryingTemperature('PLA'), 45)
  assert.equal(recommendedAmsDryingTemperature('PLA', { unitType: 'ams-ht' }), 45)
  assert.equal(recommendedAmsDryingTemperature('TPU', { printing: true, unitType: 'ams-ht' }), 45)
  assert.equal(maxSafeAmsDryingTemperature('PLA'), 45)
  assert.equal(maxSafeAmsDryingTemperature('PLA', 'ams-2-pro'), 45)
  assert.equal(recommendedAmsDryingDurationHours('ABS', 'ams-2-pro'), 12)
  assert.equal(dryingCoolingTemperature('PLA'), 45)
  assert.equal(dryingCoolingTemperature('PA', 'ams-ht'), 65)
})

test('each dryer has its own temperature band', () => {
  assert.deepEqual(amsDryingTemperatureRange('ams-3h'), { min: 45, max: 85 })
  assert.deepEqual(amsDryingTemperatureRange('ams-3p'), { min: 45, max: 75 })
  assert.deepEqual(amsDryingTemperatureRange('ams-2-pro'), { min: 45, max: 65 })
})

test('a unit is dried whole, by zone or by the module, and one helper says which', () => {
  assert.deepEqual(amsDryingTarget(unit({ type: 'ams-ht', unitId: 128 })), { kind: 'unit', zoneId: null, slots: null })
  assert.deepEqual(amsDryingTarget(unit({ dryingZoneId: 1, dryingSlots: [7, 8] })), { kind: 'zone', zoneId: 1, slots: [7, 8] })
  assert.deepEqual(
    amsDryingTarget(unit({ type: 'ams-3p', unitId: 33, dryingSlots: [1, 3], dryingModule: { powerConnected: true, targetTemperature: null } })),
    { kind: 'module', zoneId: 0, slots: [1, 3] }
  )
  assert.equal(amsDryingTarget(unit({ supportDrying: false, dryingZoneId: 1 })), null)
  assert.notEqual(validateAmsDryingStart(unit({ supportDrying: false }), { temperature: 55, acknowledgeRisks: false }), null)
})

test('only the slots a cycle heats are checked and used for the suggestion', () => {
  // PETG at 70 C in a dried slot is at its limit; PLA in a slot the zone does not heat is not at risk.
  const zoned = unit({ dryingZoneId: 0, dryingSlots: [7, 8], slots: [slot(0, 'PLA'), slot(7, 'PETG'), slot(8, 'ABS')] })
  assert.deepEqual(assessAmsDryingRisk(zoned, 70), [])
  assert.deepEqual(assessAmsDryingRisk(zoned, 75).map((risk) => risk.slot), [7])
  // The suggestion is the lowest figure among the dried slots: PETG's 65, not the PLA's 55 next door.
  assert.equal(defaultAmsDryingProfile(zoned).filamentType, 'PETG')
  assert.equal(defaultAmsDryingProfile(zoned).temperature, 65)
})

test('spool rotation is never suggested where the unit cannot pull filament back', () => {
  assert.equal(amsUnitRotatesSpoolsWhileDrying('ams-3h'), false)
  assert.equal(amsUnitRotatesSpoolsWhileDrying('ams-3p'), false)
  assert.equal(amsUnitRotatesSpoolsWhileDrying('ams-2-pro'), true)
  assert.equal(defaultAmsDryingProfile(unit()).rotateTray, false)
  assert.equal(defaultAmsDryingProfile(unit({ type: 'ams-ht', unitId: 128 })).rotateTray, true)
})

test('a cycle may run for up to 72 hours, as in BambuStudio 2.9', () => {
  const command = { type: 'startAmsDrying', amsId: 0, filamentType: 'PLA', temperature: 45 }
  assert.equal(printerCommandSchema.safeParse({ ...command, durationHours: 72 }).success, true)
  assert.equal(printerCommandSchema.safeParse({ ...command, durationHours: 73 }).success, false)
  assert.equal(defaultAmsDryingProfile(unit({ type: 'ams-ht', dryFilament: 'PLA', dryDurationHours: 48 })).durationHours, 48)
})

test('refusals are listed as BambuStudio lists them, and a task in progress alone is not one', () => {
  assert.deepEqual(amsDryingRefusalReasons(unit()), [])
  assert.deepEqual(amsDryingRefusalReasons(unit({ dryingBlockedReasons: ['dryingInProgress'] })), [])
  assert.deepEqual(
    amsDryingRefusalReasons(unit({ dryingBlockedReasons: ['powerNotConnected', 'filamentAtOutlet', 'amsBusy'] })),
    ['amsBusy', 'powerNotConnected']
  )
  assert.deepEqual(amsDryingRefusalReasons(unit({ dryingBlockedReasons: ['stopping'] })), ['busy'])
})

test('a material this unit cannot dry fully is noted, from the filament profiles', () => {
  const dries = (type: string) => (['ams-2-pro', 'ams-ht', 'ams-3h', 'ams-3p'] as const).filter((unitType) => canAmsFullyDry(type, unitType))
  assert.deepEqual(dries('PLA Basic'), ['ams-2-pro', 'ams-ht', 'ams-3h', 'ams-3p'])
  assert.deepEqual(dries('ABS'), ['ams-ht', 'ams-3h', 'ams-3p'])
  assert.deepEqual(dries('PA6-CF'), ['ams-ht', 'ams-3h'])
  assert.deepEqual(dries('PVA'), ['ams-ht', 'ams-3h'])
  assert.deepEqual(dries('PPA-CF'), [])
})

test('a print holds the temperature down only where it draws from the slots being dried', () => {
  const used = (index: number, type: string, usedByPrint?: boolean) => ({ ...slot(index, type), ...(usedByPrint === undefined ? {} : { usedByPrint }) })
  const zone = (dried: boolean, other: boolean) => unit({ dryingZoneId: 0, dryingSlots: [7, 8], slots: [used(0, 'PLA', other), used(7, 'PVA', dried)] })
  assert.equal(isAmsDryingAreaInPrintUse(zone(true, false), true), true)
  assert.equal(isAmsDryingAreaInPrintUse(zone(false, true), true), false, 'the print uses a slot outside the zone')
  assert.equal(isAmsDryingAreaInPrintUse(zone(true, true), false), false, 'nothing prints')
  assert.equal(isAmsDryingAreaInPrintUse(unit({ slots: [used(0, 'PLA')] }), true), true, 'the printer does not say')
  assert.equal(maxAmsDryingTemperatureWhilePrinting(zone(true, false)), 70)
  assert.equal(maxAmsDryingTemperatureWhilePrinting(unit({ type: 'ams-ht', unitId: 128, slots: [] })), 45)
})
