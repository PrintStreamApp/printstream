import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPrinterFilamentBlacklist } from './filament-blacklist-slots.js'
import { findPrintNozzleDiameterIssues, nozzleDiameterIssueLabel, nozzleDiameterIssueText, nozzleMismatchCause, rackAddressForTray, rackHotendForTray } from './nozzle-rack.js'
import { renderText } from './messages/catalogs.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'

function hotend(over: Partial<NozzleRackSlot>): NozzleRackSlot {
  return { nozzleId: 0, onRack: true, address: null, present: true, diameter: '0.4', typeCode: 'HS01', material: 'hardened-steel',
    flow: 'standard', wear: null, loadedFilamentColor: null, ...over }
}

/** An H3C with hotend 1 mounted, a 0.4 high-flow hotend in position 3 and nothing in position 4. */
function rackStatus(layout: 'ab' | 'direct' = 'direct'): PrinterStatus {
  const tray = (slot: number) => ({ slot, occupied: true, trayInfoIdx: null, trayUuid: null, trayName: 'Generic PLA-CF',
    filamentType: 'PLA-CF', color: '#000000', colors: ['#000000'], materialIdentity: null })
  return {
    nozzleRack: { layout, status: 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, nozzles: [
      hotend({ nozzleId: 0, onRack: false, address: 0 }),
      hotend({ nozzleId: 2, address: 2, flow: 'high', typeCode: 'HH01' }),
      hotend({ nozzleId: 3, address: 3, present: false })
    ] },
    ams: [{ unitId: 32, type: 'ams-3h', nozzleId: 0, switchInput: null, slots: [tray(0), tray(2), tray(3)] }],
    externalSpools: [], nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }], filamentTrackSwitch: null
  } as unknown as PrinterStatus
}

test('a slot and its external spool both lead to the same hotend', () => {
  assert.equal(rackAddressForTray(28 + 2), 2)
  assert.equal(rackAddressForTray(255 - 2), 2)
  // An AMS attached beside the rack does not say which hotend it is plugged into.
  assert.equal(rackAddressForTray(1), null)

  assert.equal(rackHotendForTray(rackStatus(), 30)?.flow, 'high')
  assert.equal(rackHotendForTray(rackStatus(), 255)?.onRack, false, 'a mounted hotend keeps its position')
  assert.equal(rackHotendForTray(rackStatus(), 31), null, 'an empty position is not a hotend')
  assert.equal(rackHotendForTray(rackStatus('ab'), 30), null, 'an H2C rack is not fed per hotend')
})

test('filament rules grade the hotend a slot feeds, not the mounted one', () => {
  // Bambu warns about carbon fibre in a 0.4 mm HIGH FLOW nozzle; the mounted one is standard flow.
  const clogging = (trayIndex: number) => checkPrinterFilamentBlacklist({ printerModel: 'H3C', status: rackStatus(), amsMapping: [trayIndex] })
    .flatMap((entry) => entry.findings).some((finding) => /nozzle clogging/.test(finding.message))
  assert.equal(clogging(30), true)
  assert.equal(clogging(28), false)
})

test('a print is checked against the hotends its slots feed', () => {
  const status = rackStatus()
  status.nozzleRack!.nozzles[1]!.diameter = '0.6'
  const issuesFor = (trayIndex: number, nozzleDiameter: string) => findPrintNozzleDiameterIssues({
    status, savedNozzleDiameters: [], plateFilaments: [{ id: 1, nozzleDiameter }], plateNozzleSizes: [nozzleDiameter], amsMapping: [trayIndex]
  })
  // A 0.4 hotend is mounted, but slot 3 prints with the 0.6 one parked in the rack.
  assert.deepEqual(issuesFor(30, '0.6'), [])
  assert.deepEqual(issuesFor(30, '0.4'), [{ extruderId: 0, hotendAddress: 2, requiredDiameter: '0.4', selectedDiameter: '0.6' }])
  assert.equal(renderText('en-US', nozzleDiameterIssueLabel(issuesFor(30, '0.4')[0]!)!), 'Hotend 3')
  assert.equal(nozzleMismatchCause(issuesFor(30, '0.4')[0]!), 'slotHotendSize')
  // An empty position is unknown, which warns without refusing; an attached AMS raises nothing.
  assert.equal(issuesFor(31, '0.4')[0]?.selectedDiameter, null)
  assert.deepEqual(issuesFor(0, '0.6'), [])
})

// With the real rack on the engine's command line a material can be sliced for a High Flow hotend.
// Nothing compared flow at print time, so it could be fed to a Standard one and under-extrude.
test('a print is refused when its slot feeds a hotend of another flow than it was sliced for', () => {
  const status = rackStatus()
  const issuesFor = (trayIndex: number, nozzleFlow: 'standard' | 'high' | null) => findPrintNozzleDiameterIssues({
    status, savedNozzleDiameters: [], plateFilaments: [{ id: 1, nozzleDiameter: '0.4', nozzleFlow }], plateNozzleSizes: ['0.4'], amsMapping: [trayIndex]
  })

  // Slot 1 feeds the mounted Standard hotend, slot 3 the High Flow one in the rack.
  assert.deepEqual(issuesFor(28, 'standard'), [])
  assert.deepEqual(issuesFor(30, 'high'), [])
  assert.deepEqual(issuesFor(28, 'high'), [
    { extruderId: 0, hotendAddress: 0, requiredDiameter: '0.4', selectedDiameter: '0.4', requiredFlow: 'high', selectedFlow: 'standard' }
  ])
  assert.equal(nozzleMismatchCause(issuesFor(28, 'high')[0]!), 'slotHotendFlow', 'another slot may feed one that fits')
  assert.equal(nozzleMismatchCause({ extruderId: 0, requiredDiameter: '0.4', selectedDiameter: '0.6' }), 'printerNozzleSize')
  // A file that records no flow, and a hotend that reports none, are left alone.
  assert.deepEqual(issuesFor(28, null), [])
  status.nozzleRack!.nozzles[0]!.flow = null
  assert.deepEqual(issuesFor(28, 'high'), [])
})

test('an H2C print needs some right-hand hotend of the sliced size and flow, mounted or parked', () => {
  const h2c = (parkedFlow: 'standard' | 'high' | null) => ({
    nozzleRack: { layout: 'ab', status: 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, nozzles: [
      hotend({ nozzleId: 0, onRack: false }),
      hotend({ nozzleId: 1, onRack: false }),
      hotend({ nozzleId: 2, flow: parkedFlow })
    ] },
    ams: [], externalSpools: [], filamentTrackSwitch: null,
    nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }, { extruderId: 1, diameter: '0.4', flow: 'standard' }]
  }) as unknown as PrinterStatus
  const issuesFor = (status: PrinterStatus, nozzleId: number) => findPrintNozzleDiameterIssues({
    status, savedNozzleDiameters: [], plateNozzleSizes: ['0.4'], amsMapping: [0],
    plateFilaments: [{ id: 1, nozzleId, nozzleDiameter: '0.4', nozzleFlow: 'high' }]
  })

  assert.deepEqual(issuesFor(h2c('high'), 0), [], 'the printer picks the parked High Flow hotend')
  assert.deepEqual(issuesFor(h2c('standard'), 0), [
    { extruderId: 0, requiredDiameter: '0.4', selectedDiameter: '0.4', requiredFlow: 'high', selectedFlow: 'standard' }
  ])
  assert.deepEqual(issuesFor(h2c(null), 0), [], 'a hotend of unknown flow could be the match')
  assert.deepEqual(issuesFor(h2c('standard'), 1), [], 'the left nozzle has no rack to be checked against')
})

test('an H2C prints a size parked in its rack, and refuses one it has nowhere', () => {
  const h2c = (...parked: Array<Parameters<typeof hotend>[0]>) => ({
    nozzleRack: { layout: 'ab', status: 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, nozzles: [
      hotend({ nozzleId: 0, onRack: false }), hotend({ nozzleId: 1, onRack: false }), ...parked.map(hotend)
    ] },
    ams: [], externalSpools: [], filamentTrackSwitch: null, nozzles: [{ extruderId: 0, diameter: '0.4' }, { extruderId: 1, diameter: '0.4' }]
  }) as unknown as PrinterStatus
  const grade = (status: PrinterStatus, nozzleId: number, nozzleFlow: 'standard' | 'high' | null = null) => findPrintNozzleDiameterIssues({
    status, savedNozzleDiameters: [], plateNozzleSizes: ['0.6'], amsMapping: [0], plateFilaments: [{ id: 1, nozzleId, nozzleDiameter: '0.6', nozzleFlow }]
  })
  const mismatch = (extruderId: number) => [{ extruderId, requiredDiameter: '0.6', selectedDiameter: '0.4' }]

  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: '0.6' }), 0), [])
  const nowhere = (...rackDiameters: string[]) => [{ ...mismatch(0)[0]!, rackDiameters }]
  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: '0.4' }), 0), nowhere('0.4'))
  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: '0.8' }, { nozzleId: 3, diameter: '0.2' }), 0), nowhere('0.2', '0.4', '0.8'))
  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: '0.6', present: false }), 0), nowhere('0.4'), 'a hotend that is gone')
  assert.equal(nozzleMismatchCause(nowhere('0.4')[0]!), 'rackHotendSize')
  assert.equal(renderText('en-US', nozzleDiameterIssueText(nowhere('0.4', '0.8')[0]!, 'H2C')), 'Right nozzle: sliced for 0.6 mm, printer has 0.4 mm, 0.8 mm')
  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: '0.6' }), 1), mismatch(1), 'the left nozzle is fixed')
  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: null }), 0), [{ extruderId: 0, requiredDiameter: '0.6', selectedDiameter: null }], 'an unknown size only warns')
  // The size fits, so its flow is what counts now.
  assert.deepEqual(grade(h2c({ nozzleId: 2, diameter: '0.6', flow: 'standard' }), 0, 'high'), [
    { extruderId: 0, requiredDiameter: '0.6', selectedDiameter: '0.6', requiredFlow: 'high', selectedFlow: 'standard' }
  ])
})

test('a printer without a rack is held to the flow of its fitted nozzle', () => {
  const status = { nozzleRack: null, ams: [], externalSpools: [], nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }] } as unknown as PrinterStatus
  assert.deepEqual(findPrintNozzleDiameterIssues({
    status, savedNozzleDiameters: [], plateNozzleSizes: ['0.4'], amsMapping: [0],
    plateFilaments: [{ id: 1, nozzleId: 0, nozzleDiameter: '0.4', nozzleFlow: 'high' }]
  }), [{ extruderId: 0, requiredDiameter: '0.4', selectedDiameter: '0.4', requiredFlow: 'high', selectedFlow: 'standard' }])
})
