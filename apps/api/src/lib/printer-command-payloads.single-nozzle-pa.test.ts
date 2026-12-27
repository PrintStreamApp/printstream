/**
 * Pins what a single-nozzle printer is sent for pressure-advance profiles, so work on printers with
 * several nozzles cannot change it unnoticed.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { printerCommandSchema, type PrinterStatus } from '@printstream/shared'
import { commandToMqttPayloads } from './printer-command-payloads.js'

/** A P1S with one AMS and a 0.4 hardened nozzle, as far as these commands read it. */
const status = {
  ams: [{ unitId: 0, type: 'ams', nozzleId: 0, slots: [] }],
  externalSpools: [],
  nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HH00', flow: 'high' }],
  nozzleRack: null
} as unknown as PrinterStatus

test('a single-nozzle printer gets the same pressure-advance profile commands as before', () => {
  assert.deepEqual(
    commandToMqttPayloads('P1S', printerCommandSchema.parse({ type: 'selectAmsPressureAdvanceProfile', amsId: 0, slotId: 2, caliIdx: 3, filamentId: 'GFA00' }), status),
    [{ print: { command: 'extrusion_cali_sel', tray_id: 2, ams_id: 0, slot_id: 2, cali_idx: 3, filament_id: 'GFA00', extruder_id: 0, nozzle_id: 'HH00-0.4', nozzle_diameter: '0.4' } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('P1S', printerCommandSchema.parse({
      type: 'createAmsPressureAdvanceProfile', amsId: 0, slotId: 2, kValue: 0.025, filamentId: 'GFA00', settingId: 'GFSA00', profileName: 'Mine'
    }), status),
    [{ print: { command: 'extrusion_cali_set', nozzle_diameter: '0.4', filaments: [{
      tray_id: 2, ams_id: 0, slot_id: 2, extruder_id: 0, filament_id: 'GFA00', setting_id: 'GFSA00', name: 'Mine',
      k_value: '0.025000', n_coef: '1.400000', nozzle_id: 'HH00-0.4', nozzle_diameter: '0.4'
    }] } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('P1S', printerCommandSchema.parse({ type: 'deleteAmsPressureAdvanceProfile', amsId: 0, slotId: 2, caliIdx: 3, filamentId: 'GFA00' }), status),
    [{ print: { command: 'extrusion_cali_del', extruder_id: 0, nozzle_id: 'HH00-0.4', filament_id: 'GFA00', cali_idx: 3, nozzle_diameter: '0.4' } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('P1S', printerCommandSchema.parse({ type: 'setAmsKValue', amsId: 0, slotId: 2, kValue: 0.03 }), status),
    [{ print: { command: 'extrusion_cali_set', tray_id: 2, k_value: '0.030000', n_coef: '1.400000' } }]
  )
})

test('a profile is deleted under the name the printer filed it under', () => {
  const status = { ams: [{ unitId: 0, nozzleId: 0, slots: [] }], externalSpools: [], nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HH01', flow: 'high' }] } as unknown as PrinterStatus
  const deleted = (nozzleId?: string | null) => {
    const [payload] = commandToMqttPayloads('P1S', printerCommandSchema.parse({
      type: 'deleteAmsPressureAdvanceProfile', amsId: 0, slotId: 2, caliIdx: 3, filamentId: 'GFA00', nozzleId
    }), status) as Array<{ print: Record<string, unknown> }>
    return payload!.print.nozzle_id
  }
  assert.equal(deleted('HARDENED_STEEL-0.4'), 'HARDENED_STEEL-0.4')
  assert.equal(deleted(null), 'HH00-0.4')
  assert.equal(deleted(), 'HH00-0.4')
  assert.throws(() => deleted('HH00 "0.4"'))
})

test('an edited profile is stored over itself, under its own index, nozzle name and coefficient', () => {
  const status = { ams: [{ unitId: 0, nozzleId: 0, slots: [] }], externalSpools: [], nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HH01', flow: 'high' }] } as unknown as PrinterStatus
  const [payload] = commandToMqttPayloads('P1S', printerCommandSchema.parse({
    type: 'createAmsPressureAdvanceProfile', amsId: 0, slotId: 2, kValue: 0.025, filamentId: 'GFA00', profileName: 'Mine',
    replaces: { caliIdx: 7, nozzleId: 'HARDENED_STEEL-0.4', nCoef: 1.2 }
  }), status) as Array<{ print: { filaments: Array<Record<string, unknown>> } }>
  const [profile] = payload!.print.filaments
  assert.deepEqual([profile!.cali_idx, profile!.nozzle_id, profile!.n_coef], [7, 'HARDENED_STEEL-0.4', '1.200000'])
})

test('a profile needs a K value above 0 and below 2, and a name of at most 40 characters', () => {
  const accepted = (kValue: number, profileName: string) => printerCommandSchema.safeParse({
    type: 'createAmsPressureAdvanceProfile', amsId: 0, slotId: 2, kValue, profileName
  }).success
  assert.equal(accepted(0.001, 'x'.repeat(40)), true)
  assert.deepEqual([accepted(0, 'Mine'), accepted(2, 'Mine'), accepted(0.02, 'x'.repeat(41))], [false, false, false])
})

/** An H3C whose slot 3 hotend is parked at rack position 2, with or without a reported serial. */
function rackStatus(serialNumber: string | null): PrinterStatus {
  return {
    ams: [{ unitId: 32, type: 'ams-3h', nozzleId: 0, slots: [] }],
    externalSpools: [],
    nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HS00' }],
    nozzleRack: {
      layout: 'direct',
      status: 'idle',
      nozzles: [{ nozzleId: 2, onRack: true, address: 2, present: true, diameter: '0.6', typeCode: 'HH01', flow: 'high', serialNumber }]
    }
  } as unknown as PrinterStatus
}

type SentProfileCommand = { print: Record<string, unknown> & { filaments: Array<Record<string, unknown>> } }

/** The one payload a command becomes. */
function sentFor(model: 'H2D' | 'H3C', command: Record<string, unknown>, printer: PrinterStatus): SentProfileCommand['print'] {
  const [payload] = commandToMqttPayloads(model, printerCommandSchema.parse(command), printer) as SentProfileCommand[]
  return payload!.print
}

test('a rack hotend is named by its position whenever it is known, with whatever serial there is', () => {
  const select = { type: 'selectAmsPressureAdvanceProfile', amsId: 32, slotId: 2, caliIdx: 1, filamentId: 'GFA00' }
  const known = sentFor('H3C', select, rackStatus('SN123'))
  assert.deepEqual([known.nozzle_pos, known.nozzle_sn, known.nozzle_id], [18, 'SN123', 'HH00-0.6'])
  const noSerial = sentFor('H3C', select, rackStatus(null))
  assert.deepEqual([noSerial.nozzle_pos, noSerial.nozzle_sn], [18, ''])
})

test('a new profile is filed under the nozzle its slot feeds, whatever size and extruder the client names', () => {
  // What the slot dialog sends for a new profile on any printer.
  const create = (amsId: number) => ({ type: 'createAmsPressureAdvanceProfile', amsId, slotId: 2, kValue: 0.02, profileName: 'Mine', nozzleDiameter: '0.4', extruderId: 0 })

  const onRack = sentFor('H3C', create(32), rackStatus('SN123'))
  assert.equal(onRack.nozzle_diameter, '0.6')
  assert.deepEqual(
    [onRack.filaments[0]!.nozzle_diameter, onRack.filaments[0]!.nozzle_id, onRack.filaments[0]!.nozzle_pos, onRack.filaments[0]!.nozzle_sn],
    ['0.6', 'HH00-0.6', 18, 'SN123']
  )

  const h2d = {
    ...status,
    ams: [{ unitId: 0, type: 'ams', nozzleId: 0, slots: [] }, { unitId: 1, type: 'ams', nozzleId: 1, slots: [] }],
    nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HS00' }, { extruderId: 1, diameter: '0.6', typeCode: 'HH01', flow: 'high' }]
  } as unknown as PrinterStatus
  const onLeft = sentFor('H2D', create(1), h2d)
  assert.deepEqual([onLeft.filaments[0]!.extruder_id, onLeft.filaments[0]!.nozzle_id, 'nozzle_pos' in onLeft.filaments[0]!], [1, 'HH00-0.6', false])
  // The lookup that follows asks for the same nozzle.
  const looked = sentFor('H2D', { type: 'selectAmsPressureAdvanceProfile', amsId: 1, slotId: 2, caliIdx: 1 }, h2d)
  assert.deepEqual([looked.extruder_id, looked.nozzle_id], [1, 'HH00-0.6'])
})

test('a nozzle is named by flow and size only, never by the type an older printer reports', () => {
  const nozzleId = (nozzle: { typeCode: string | null; flow: string | null }) => {
    const printer = { ...status, nozzles: [{ extruderId: 0, diameter: '0.4', ...nozzle }] } as unknown as PrinterStatus
    return sentFor('H2D', { type: 'deleteAmsPressureAdvanceProfile', amsId: 0, slotId: 2, caliIdx: 3, filamentId: 'GFA00' }, printer).nozzle_id
  }
  assert.equal(nozzleId({ typeCode: 'HS00', flow: 'standard' }), 'HS00-0.4')
  assert.equal(nozzleId({ typeCode: 'HS01', flow: 'standard' }), 'HS00-0.4')
  assert.equal(nozzleId({ typeCode: 'HARDENED_STEEL', flow: 'standard' }), 'HS00-0.4')
  assert.equal(nozzleId({ typeCode: 'STAINLESS_STEEL', flow: null }), 'HS00-0.4')
  assert.equal(nozzleId({ typeCode: null, flow: null }), 'HS00-0.4')
  assert.equal(nozzleId({ typeCode: 'HU05', flow: 'tpu-high' }), 'HU00-0.4')
  assert.equal(nozzleId({ typeCode: 'HT05', flow: 'tpu-285' }), 'HT00-0.4')
  assert.equal(nozzleId({ typeCode: 'HB01', flow: 'e3d-high' }), 'HB00-0.4')
})

test('on a printer with one nozzle a new profile is filed under the fitted size, then the saved one, then the named one', () => {
  const create = printerCommandSchema.parse({ type: 'createAmsPressureAdvanceProfile', amsId: 0, slotId: 2, kValue: 0.02, profileName: 'Mine', nozzleDiameter: '0.4' })
  const printer = (diameter: string | null) => ({ ...status, nozzles: [{ extruderId: 0, diameter, typeCode: 'HARDENED_STEEL', flow: null }] }) as unknown as PrinterStatus
  const filedUnder = (fitted: string | null, saved?: string) => {
    const [payload] = commandToMqttPayloads('X1C', create, printer(fitted), saved ? [{ extruderId: 0, diameter: saved as '0.6' }] : undefined) as SentProfileCommand[]
    const [profile] = payload!.print.filaments
    return [payload!.print.nozzle_diameter, profile!.nozzle_diameter, profile!.nozzle_id]
  }
  assert.deepEqual(filedUnder('0.6', '0.8'), ['0.6', '0.6', 'HS00-0.6'])
  assert.deepEqual(filedUnder(null, '0.6'), ['0.6', '0.6', 'HS00-0.6'])
  assert.deepEqual(filedUnder(null), ['0.4', '0.4', 'HS00-0.4'])

  // Selecting and deleting name the same nozzle, so a stored profile can be reached again.
  const [removed] = commandToMqttPayloads('X1C', printerCommandSchema.parse({ type: 'deleteAmsPressureAdvanceProfile', amsId: 0, slotId: 2, caliIdx: 3, filamentId: 'GFA00' }), printer('0.6')) as SentProfileCommand[]
  assert.deepEqual([removed!.print.nozzle_diameter, removed!.print.nozzle_id], ['0.6', 'HS00-0.6'])
})
