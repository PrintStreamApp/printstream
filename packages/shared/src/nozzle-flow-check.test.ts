import assert from 'node:assert/strict'
import test from 'node:test'
import { findFittedNozzleFlowIssues, reportedNozzleFlow } from './nozzle-flow-check.js'
import { findPrintNozzleDiameterIssues, nozzleMismatchCause } from './nozzle-rack.js'
import { extractProfileMetadata } from './profile-metadata.js'
import type { PrinterStatus } from './printer-contracts.js'

const nozzle = (extruderId: number, typeCode: string | null, flow: string | null, diameter = '0.4') => ({ extruderId, typeCode, flow, diameter })
/** An H2D: High Flow on the right, Standard on the left. */
const h2d = { nozzles: [nozzle(0, 'HH01', 'high'), nozzle(1, 'HS01', 'standard')], nozzleRack: null } as unknown as PrinterStatus
const filament = (nozzleId: number | null, nozzleFlow: string | null) => ({ id: 1, nozzleId, nozzleDiameter: '0.4', nozzleFlow }) as never
const check = (status: PrinterStatus, ...plateFilaments: never[]) => findPrintNozzleDiameterIssues({
  status, savedNozzleDiameters: null, plateFilaments, plateNozzleSizes: ['0.4'], amsMapping: undefined
})

test('a file sliced for another flow than the fitted nozzle has is refused on that extruder only', () => {
  assert.deepEqual(check(h2d, filament(0, 'high'), filament(1, 'standard')), [])
  const issues = check(h2d, filament(0, 'standard'), filament(1, 'standard'))
  assert.deepEqual(issues, [{ extruderId: 0, requiredDiameter: '0.4', selectedDiameter: '0.4', requiredFlow: 'standard', selectedFlow: 'high' }])
  assert.equal(nozzleMismatchCause(issues[0]!), 'flow')
  // Only what the plate prints counts.
  assert.deepEqual(check(h2d, filament(1, 'standard')), [])
})

test('an unknown flow on either side never holds a print back', () => {
  assert.deepEqual(check(h2d, filament(0, null)), [], 'the file names none')
  const unreported = { nozzles: [nozzle(0, null, null), nozzle(1, 'HS01', 'standard')], nozzleRack: null } as unknown as PrinterStatus
  assert.deepEqual(check(unreported, filament(0, 'standard')), [])
  // A P1S with a High Flow nozzle still reports the old name.
  const p1s = { nozzles: [nozzle(0, 'HARDENED_STEEL', 'standard')], nozzleRack: null } as unknown as PrinterStatus
  assert.deepEqual(check(p1s, filament(0, 'high')), [])
  assert.equal(reportedNozzleFlow(p1s.nozzles[0]), null)
  assert.deepEqual(findFittedNozzleFlowIssues({ status: undefined, plateFilaments: [filament(0, 'high')] }), [])
  assert.deepEqual(check(h2d, filament(null, 'standard')), [], 'on two nozzles the file has to say which')
})

test('a single nozzle is judged without a nozzle id, and a wrong size comes first', () => {
  const p2s = { nozzles: [nozzle(0, 'HH00', 'high')], nozzleRack: null } as unknown as PrinterStatus
  assert.equal(check(p2s, filament(null, 'standard')).length, 1)
  const larger = { nozzles: [nozzle(0, 'HH00', 'high', '0.6')], nozzleRack: null } as unknown as PrinterStatus
  const issues = check(larger, filament(0, 'standard'))
  assert.equal(issues.length, 1)
  assert.equal(nozzleMismatchCause(issues[0]!), 'printerNozzleSize')
})

test('a printer with a nozzle rack is left to the rack rules', () => {
  const h2c = { nozzles: [nozzle(0, 'HH01', 'high'), nozzle(1, 'HH01', 'high')], nozzleRack: { layout: 'ab', nozzles: [] } } as unknown as PrinterStatus
  assert.deepEqual(findFittedNozzleFlowIssues({ status: h2c, plateFilaments: [filament(0, 'standard'), filament(1, 'standard')] }), [])
})

test('a printer preset lists the flows each nozzle is made in', () => {
  const flows = (machine: Record<string, unknown>) => extractProfileMetadata(machine).nozzleFlows
  const machine = {
    nozzle_diameter: ['0.4', '0.4'], physical_extruder_map: ['1', '0'], extruder_max_nozzle_count: ['1', '1'], printer_extruder_id: ['1', '1', '2', '2'],
    printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive TPU High Flow']
  }
  assert.deepEqual(flows(machine), [{ extruderId: 0, flows: ['standard', 'tpu-high'] }, { extruderId: 1, flows: ['standard', 'high'] }])
  assert.deepEqual(flows({ ...machine, nozzle_diameter: ['0.2', '0.2'] })?.map((entry) => entry.flows), [['standard'], ['standard']], 'no 0.2 mm High Flow nozzle is made')
  assert.equal(flows({ ...machine, extruder_max_nozzle_count: ['1', '6'] }), undefined, 'a rack has none of its own')
  assert.equal(flows({ nozzle_diameter: ['0.4'] }), undefined)
})
