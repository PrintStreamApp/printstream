import assert from 'node:assert/strict'
import test from 'node:test'
import { GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'
import { gcodeNozzleLayout } from './gcodeNozzles'
import type { GcodeStats } from './gcodePreview'
import { gcodeLayerSeconds, gcodeTimeBudget, gcodeUsage } from './gcodeUsage'

const ROLES = 18
/** A feature row with the given mm at the given roles. */
function row(entries: Record<number, number>): number[] {
  return Array.from({ length: ROLES }, (_unused, role) => entries[role] ?? 0)
}

/** Two filaments on a rack printer: walls and a tower on the first, support and a purge on the second. */
function stats(overrides: Partial<GcodeStats> = {}): GcodeStats {
  return {
    featureSeconds: row({ 2: 60, 13: 30, [GCODE_FEATURE_ROLES.primeTower]: 10 }),
    travelSeconds: 0,
    wipeSeconds: 0,
    filamentSeconds: [70, 30],
    totalSeconds: 100,
    headerTotalSeconds: null,
    objectLabelIds: [],
    layerSeconds: [50, 50],
    layerChangeSeconds: [0, 0],
    prepareSeconds: 0,
    purgeSeconds: 0,
    retractSeconds: 0,
    headerModelSeconds: null,
    headerFilamentMm: [],
    headerFilamentGrams: [],
    filamentFeatureMm: [row({ 2: 600, [GCODE_FEATURE_ROLES.primeTower]: 100 }), row({ [GCODE_FEATURE_ROLES.support]: 200 })],
    filamentPurgedMm: [0, 100],
    filamentChanges: 1,
    filamentDensities: [1.25, 1.25],
    filamentAreaMm2: Math.PI * (1.75 / 2) ** 2,
    nozzleLayout: gcodeNozzleLayout({ extruder_nozzle_count: [9], filament_nozzle_map: [1, 0] }),
    filamentMm: 900,
    maxZ: 1,
    ...overrides
  }
}

test('times are shares of the slicer\'s total', () => {
  assert.deepEqual(gcodeTimeBudget(stats(), { prediction: 200, filaments: [] }), { totalSeconds: 200, prepareSeconds: 0, changeSeconds: 0, timeScale: 2 })
  const usage = gcodeUsage(stats(), { prediction: 200, filaments: [] })
  assert.deepEqual(usage.features.map((feature) => [feature.role, feature.seconds]), [[2, 120], [GCODE_FEATURE_ROLES.support, 60], [GCODE_FEATURE_ROLES.primeTower, 20]])
  assert.equal(usage.filaments.reduce((sum, filament) => sum + filament.seconds, 0), 200)
})

test('lengths and weights add up to the slicer\'s figures for each filament', () => {
  const usage = gcodeUsage(stats(), {
    prediction: 100,
    // The slicer counts 700 mm more of the first filament than its lines add up to: that is purge.
    // Of the second it counts less than its lines, so they shrink to fit and nothing is purged.
    filaments: [{ id: 1, usedMeters: 1.4, usedGrams: 4.2 }, { id: 2, usedMeters: 0.1, usedGrams: 0.3 }]
  })
  const [first, second] = usage.filaments
  assert.equal(first!.totalMm, 1400)
  assert.equal(first!.modelMm, 600)
  assert.equal(first!.towerMm, 100)
  assert.equal(first!.purgedMm, 700)
  assert.ok(Math.abs(first!.totalMm * first!.gramsPerMm! - 4.2) < 1e-9)
  assert.equal(second!.supportMm, 100)
  assert.equal(second!.purgedMm, 0)
  assert.equal(second!.totalMm, 100)
  // A line type's weight is the sum over the filaments that print it.
  const wall = usage.features.find((feature) => feature.role === 2)!
  assert.ok(Math.abs(wall.grams! - 1.8) < 1e-9)
  assert.equal(wall.mm, 600)
})

test('a file with no slice record still lists its filaments, weighed by the header\'s density', () => {
  const usage = gcodeUsage(stats(), null)
  assert.deepEqual(usage.filaments.map((filament) => filament.id), [1, 2])
  assert.equal(usage.filaments[0]!.totalMm, 700)
  assert.ok(Math.abs(usage.filaments[0]!.gramsPerMm! - 0.0030066) < 1e-6)
  const unknown = gcodeUsage(stats({ filamentDensities: [] }), null)
  assert.equal(unknown.filaments[0]!.gramsPerMm, null)
  assert.equal(unknown.features[0]!.grams, null)
})

test('nozzles add up their filaments, and a printer with one nozzle lists none', () => {
  const usage = gcodeUsage(stats(), null)
  assert.deepEqual(usage.nozzles.map((nozzle) => [nozzle.nozzle, nozzle.mm, nozzle.seconds]), [[0, 300, 30], [1, 700, 70]])
  const single = gcodeUsage(stats({ nozzleLayout: gcodeNozzleLayout({ extruder_max_nozzle_count: [1] }) }), null)
  assert.deepEqual(single.nozzles, [])
  assert.equal(single.filaments[0]!.nozzle, null)
})

/** Every time row of the line-type details, which must add up to the print time. */
function timeRows(usage: ReturnType<typeof gcodeUsage>): number {
  return usage.features.reduce((sum, feature) => sum + feature.seconds, 0)
    + usage.travelSeconds + usage.wipeSeconds + usage.purgeSeconds + usage.retractSeconds + usage.changeSeconds + usage.prepareSeconds
}

test('prepare and filament changes come off the total before the moves share the rest', () => {
  // 1000 s in all: the header says 100 s of it is prepare, and the changes take 300 s. The parsed
  // 100 s of lines, 40 s of purging and 10 s of retraction share the other 600.
  const measured = stats({
    purgeSeconds: 40, retractSeconds: 10, prepareSeconds: 30, layerChangeSeconds: [100, 200], headerModelSeconds: 900, headerTotalSeconds: 1000
  })
  // The slice record also counts the first load, which is part of the prepare time.
  const plate = { prediction: 1000, filaments: [{ id: 1, changeSeconds: 125 }, { id: 2, changeSeconds: 200 }] }
  assert.deepEqual(gcodeTimeBudget(measured, plate), { totalSeconds: 1000, prepareSeconds: 100, changeSeconds: 300, timeScale: 4 })
  const usage = gcodeUsage(measured, plate)
  assert.equal(usage.features.find((feature) => feature.role === 2)!.seconds, 240)
  assert.equal(usage.purgeSeconds, 160)
  assert.equal(usage.retractSeconds, 40)
  assert.equal(usage.changeSeconds, 300)
  assert.equal(usage.prepareSeconds, 100)
  assert.ok(Math.abs(timeRows(usage) - 1000) < 1e-9)
})

test('a print with one filament has no filament change time, though the slicer records its first load', () => {
  const measured = stats({ headerModelSeconds: 900, headerTotalSeconds: 1000 })
  assert.equal(gcodeTimeBudget(measured, { prediction: 1000, filaments: [{ id: 1, changeSeconds: 25 }] }).changeSeconds, 0)
})

test('without a slice record the header\'s own total and model time are used', () => {
  const measured = stats({ layerChangeSeconds: [0, 50], prepareSeconds: 20, headerModelSeconds: 350, headerTotalSeconds: 400 })
  // Changes take 50 s and prepare 50 s; the 100 parsed seconds share the remaining 300.
  assert.deepEqual(gcodeTimeBudget(measured, null), { totalSeconds: 400, prepareSeconds: 50, changeSeconds: 50, timeScale: 3 })
  // With no model time the parsed start routine is scaled with the moves.
  const plain = stats({ prepareSeconds: 25, headerTotalSeconds: 250 })
  assert.deepEqual(gcodeTimeBudget(plain, null), { totalSeconds: 250, prepareSeconds: 50, changeSeconds: 0, timeScale: 2 })
  // And with no slicer time at all the parser's seconds stand.
  assert.deepEqual(gcodeTimeBudget(stats({ prepareSeconds: 25 }), null), { totalSeconds: 125, prepareSeconds: 25, changeSeconds: 0, timeScale: 1 })
})

test('a change time that does not fit in the print contradicts it and is dropped', () => {
  const measured = stats({ layerChangeSeconds: [0, 500] })
  const plate = { prediction: 200, filaments: [] }
  assert.equal(gcodeTimeBudget(measured, plate).changeSeconds, 0)
  assert.ok(Math.abs(timeRows(gcodeUsage(measured, plate)) - 200) < 1e-9)
  assert.deepEqual(gcodeLayerSeconds(measured, plate), [100, 100])
})

test('layer times add up to the print without its prepare time, and a filament change lengthens its layer', () => {
  const measured = stats({ layerChangeSeconds: [0, 300], headerModelSeconds: 900, headerTotalSeconds: 1000 })
  // 900 s of model time: 300 s for the change, on the second layer; the motion shares 600.
  assert.deepEqual(gcodeLayerSeconds(measured, { prediction: 1000, filaments: [] }), [300, 600])
})

test('the purged row carries what no line type shows, so lengths and weights add up to the plate', () => {
  const usage = gcodeUsage(stats(), {
    prediction: 100,
    filaments: [{ id: 1, usedMeters: 1.4, usedGrams: 4.2 }, { id: 2, usedMeters: 0.5, usedGrams: 1.5 }]
  })
  assert.equal(usage.purgedMm, 700 + 300)
  assert.ok(Math.abs(usage.purgedGrams! - 3.0) < 1e-9)
  const lines = usage.features.reduce((sum, feature) => sum + feature.mm, 0)
  assert.equal(lines + usage.purgedMm, 1900)
  const grams = usage.features.reduce((sum, feature) => sum + feature.grams!, 0)
  assert.ok(Math.abs(grams + usage.purgedGrams! - 5.7) < 1e-9)
})

test('a file with no slice record takes its filament totals from its own header', () => {
  const usage = gcodeUsage(stats({ headerFilamentMm: [7000, 300], headerFilamentGrams: [21, 0.9] }), null)
  assert.equal(usage.filaments[0]!.totalMm, 7000)
  assert.equal(usage.filaments[0]!.purgedMm, 6300)
  assert.ok(Math.abs(usage.filaments[0]!.totalMm * usage.filaments[0]!.gramsPerMm! - 21) < 1e-9)
})

test('a remainder under a centimetre is the slicer rounding, not a purge', () => {
  const usage = gcodeUsage(stats(), { prediction: 100, filaments: [{ id: 1, usedMeters: 0.704, usedGrams: 2.1 }, { id: 2, usedMeters: 0.215, usedGrams: 0.6 }] })
  assert.equal(usage.filaments[0]!.purgedMm, 0)
  assert.equal(usage.filaments[0]!.totalMm, 700)
  assert.ok(Math.abs(usage.filaments[1]!.purgedMm - 15) < 1e-9)
})
