import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterCommand } from '@printstream/shared'
import { HttpError } from './http-error.js'
import { commandToMqttPayloads, resolvePressureAdvanceCommandContext } from './printer-command-payloads.js'

test('persistent print settings use the vendor command shapes', () => {
  assert.deepEqual(
    commandToMqttPayloads('H2D', { type: 'setPrintOption', option: 'foreignObjectDetection', enabled: true }, undefined),
    [{ xcam: { command: 'xcam_control_set', module_name: 'fod_check', control: true, enable: true, print_halt: true } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H2D', { type: 'setPurifyAirAtPrintEnd', mode: 'exhaust' }, undefined),
    [{ print: { command: 'print_option', air_purification: 2 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H2D', { type: 'setOpenDoorDetection', mode: 'pause' }, undefined),
    [{ system: { command: 'set_door_stat', config: 2 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H2D', { type: 'setSmartNozzleBlobDetection', mode: 'auto' }, undefined),
    [{ print: { command: 'print_option', nozzle_blob_detect_v2: 2 } }]
  )
})

test('nozzle rack controls use the holder motion and refresh commands', () => {
  assert.deepEqual(
    commandToMqttPayloads('H2C', { type: 'controlNozzleRack', action: 'home' }, undefined),
    [{ print: { command: 'nozzle_holder_ctrl', action: 0 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H2C', { type: 'controlNozzleRack', action: 'raiseB' }, undefined),
    [{ print: { command: 'nozzle_holder_ctrl', action: 2 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H2C', { type: 'controlNozzleRack', action: 'refreshAll' }, undefined),
    [{ print: { command: 'holder_nozzle_refresh', id: 0xff, mode: 1 } }]
  )
})

test('external spool settings include the virtual spool slot address', () => {
  assert.deepEqual(
    commandToMqttPayloads('H2D', {
      type: 'setExternalSpool',
      amsId: 254,
      trayInfoIdx: 'GFL99',
      trayColor: '123456FF',
      trayType: 'PLA',
      nozzleTempMin: 190,
      nozzleTempMax: 230
    }, undefined),
    [{
      print: {
        command: 'ams_filament_setting',
        ams_id: 254,
        slot_id: 0,
        tray_id: 254,
        tray_info_idx: 'GFL99',
        tray_color: '123456FF',
        tray_type: 'PLA',
        nozzle_temp_min: 190,
        nozzle_temp_max: 230,
        setting_id: ''
      }
    }]
  )

  assert.deepEqual(
    commandToMqttPayloads('H2D', { type: 'resetExternalSpool', amsId: 255 }, undefined),
    [{
      print: {
        command: 'ams_filament_setting',
        ams_id: 255,
        slot_id: 0,
        tray_id: 254,
        tray_info_idx: '',
        tray_type: '',
        tray_sub_brands: '',
        tray_color: '00000000',
        nozzle_temp_min: 0,
        nozzle_temp_max: 0,
        setting_id: ''
      }
    }]
  )
})

test('a direct-feed rack is raised, lowered and re-read with its own commands', () => {
  const rack = { nozzleRack: { layout: 'direct', nozzles: [] }, ams: [], nozzles: [] } as never
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'controlNozzleRack', action: 'raise' }, rack), [{ print: { command: 'nozzle_holder_ctrl', action: 1 } }])
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'controlNozzleRack', action: 'lower' }, rack), [{ print: { command: 'nozzle_holder_ctrl', action: 2 } }])
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'controlNozzleRack', action: 'refreshAll' }, rack), [{ print: { command: 'holder_nozzle_refresh', id: 0xff, mode: 1 } }])
  // One hotend is named by its position, and Studio sends no mode with it.
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'rereadNozzleRackHotend', address: 2 }, rack), [{ print: { command: 'holder_nozzle_refresh', id: 0x12 } }])
})

test('external spools go in the command for several, and one alone goes as its own button sends it', () => {
  const rack = { nozzleRack: { layout: 'direct', nozzles: [] }, ams: [], nozzles: [] } as never
  const change = (action: 'load' | 'unload', slots: Array<{ amsId: number; slotId: number }>) => commandToMqttPayloads('H3C', { type: 'changeAmsSpools', action, slots }, rack)
  assert.deepEqual((change('unload', [{ amsId: 32, slotId: 2 }, { amsId: 253, slotId: 0 }])[0]?.print as Record<string, unknown>).request_array,
    [{ ams_id: 32, slot_id: 253 }, { ams_id: 253, slot_id: 255 }])
  assert.deepEqual(change('load', [{ amsId: 253, slotId: 0 }]), commandToMqttPayloads('H3C', { type: 'loadExternalSpool', amsId: 253, nozzleTemp: 210 }, rack))
})

test('a backup spool starts a chain, joins the end of one, and leaves it again', () => {
  const status = (backupGroups?: Array<{ slots: Array<{ amsId: number; slotId: number }> }>) => ({ amsSettings: { backupGroups } }) as never
  const add = { type: 'addAmsBackup', main: { amsId: 32, slotId: 0 }, backup: { amsId: 32, slotId: 3 } } as const
  assert.deepEqual(commandToMqttPayloads('H3C', add, status()),
    [{ print: { command: 'refill', version: 1, refill_command: 3, to_pos: 0x2000, pos: [0x2003] } }])
  assert.deepEqual(commandToMqttPayloads('H3C', add, status([{ slots: [{ amsId: 32, slotId: 0 }, { amsId: 32, slotId: 1 }] }])),
    [{ print: { command: 'refill', version: 0, refill_command: 3, pos: 0x2003, to_pos: 0x2001, as_head: false } }])
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'removeAmsBackup', spool: { amsId: 32, slotId: 3 } }, status()),
    [{ print: { command: 'refill', version: 0, refill_command: 3, pos: 0x2003, to_pos: 0x2003, as_head: false } }])
})

test('a backup spool changes places in its chain, and a chain is reset by its name', () => {
  const slot = (slotId: number) => ({ amsId: 32, slotId })
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'moveAmsBackup', spool: slot(3), member: slot(0), asFirst: true }, undefined),
    [{ print: { command: 'refill', version: 0, refill_command: 3, pos: 0x2003, to_pos: 0x2000, as_head: true } }])
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'resetAmsBackups', groupId: 'g1' }, undefined),
    [{ print: { command: 'refill', version: 0, refill_command: 1, group_tag: 'g1' } }])
})

test('several slots go out together, and a lone one uses the ordinary command', () => {
  const slots = [{ amsId: 32, slotId: 0 }, { amsId: 32, slotId: 2 }]
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'changeAmsSpools', action: 'load', slots }, undefined),
    [{ print: { command: 'multi_slot_ams_change_filament', is_load: true, request_array: [{ ams_id: 32, slot_id: 0 }, { ams_id: 32, slot_id: 2 }] } }])
  assert.deepEqual(commandToMqttPayloads('H3C', { type: 'changeAmsSpools', action: 'unload', slots: [...slots, { amsId: 0, slotId: 1 }] }, undefined),
    [{ print: { command: 'multi_slot_ams_change_filament', is_load: false, request_array: [{ ams_id: 32, slot_id: 255 }, { ams_id: 32, slot_id: 253 }, { ams_id: 0, slot_id: 255 }] } }])
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'changeAmsSpools', action: 'load', slots: [slots[1]!] }, undefined),
    commandToMqttPayloads('H3C', { type: 'loadAmsFilament', amsId: 32, slotId: 2, nozzleTemp: 210 }, undefined))
})

const dryingStart = {
  type: 'startAmsDrying' as const, filamentType: 'PLA', temperature: 55, durationHours: 12,
  rotateTray: true, coolingTemp: 65, closePowerConflict: false, acknowledgeRisks: false
}
type CommandStatus = Parameters<typeof commandToMqttPayloads>[2]
const dryingStatus = (unit: Record<string, unknown>) => ({ ams: [{ supportDrying: true, slots: [], ...unit }] }) as unknown as CommandStatus
const dryingPrint = (payloads: Record<string, unknown>[]) => payloads[0]?.print as Record<string, unknown>

test('an AMS 2 Pro or AMS HT gets the same drying commands as before, with no zone', () => {
  const status = dryingStatus({ unitId: 128, type: 'ams-ht' })
  assert.deepEqual(commandToMqttPayloads('H2D', { ...dryingStart, amsId: 128 }, status), [{
    print: {
      command: 'ams_filament_drying', ams_id: 128, mode: 1, filament: 'PLA', temp: 55, duration: 12,
      humidity: 0, rotate_tray: true, cooling_temp: 65, close_power_conflict: false
    }
  }])
  assert.deepEqual(Object.keys(dryingPrint(commandToMqttPayloads('H2D', { type: 'stopAmsDrying', amsId: 128 }, status))).includes('is_ht'), false)
  // A unit missing from status is sent what the request asked for, as before.
  assert.equal(dryingPrint(commandToMqttPayloads('H2D', { ...dryingStart, amsId: 0 }, undefined)).rotate_tray, true)
})

test('a unit that dries by zone is told which zone, and never to rotate its spools', () => {
  const status = dryingStatus({ unitId: 32, type: 'ams-3h', dryingZoneId: 1, dryingSlots: [7, 8] })
  const start = dryingPrint(commandToMqttPayloads('H3C', { ...dryingStart, amsId: 32 }, status))
  assert.equal(start.zone_id, 1)
  assert.equal(start.rotate_tray, false)
  assert.equal('is_ht' in start, false)
  const stop = dryingPrint(commandToMqttPayloads('H3C', { type: 'stopAmsDrying', amsId: 32 }, status))
  assert.equal('zone_id' in stop, false)
})

test('the P3C drying module is addressed through its AMS-3P as zone 0 with is_ht', () => {
  const status = dryingStatus({ unitId: 33, type: 'ams-3p', dryingSlots: [1, 3], dryingModule: { powerConnected: true, targetTemperature: null } })
  const start = dryingPrint(commandToMqttPayloads('P3C', { ...dryingStart, amsId: 33 }, status))
  assert.deepEqual([start.ams_id, start.zone_id, start.is_ht, start.rotate_tray], [33, 0, 1, false])
  const stop = dryingPrint(commandToMqttPayloads('P3C', { type: 'stopAmsDrying', amsId: 33 }, status))
  assert.deepEqual([stop.ams_id, stop.is_ht, stop.mode, 'zone_id' in stop], [33, 1, 0, false])
})

test('door slow-down and camera-free air printing detection use BambuStudio 2.9\'s commands', () => {
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'setOpenDoorDetection', mode: 'slow' }, undefined),
    [{ system: { command: 'set_door_stat', config: 3 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'setPrintOption', option: 'sensorAirPrintingDetection', enabled: true }, undefined),
    [{ print: { command: 'print_option', air_printing_detection: true } }]
  )
})

test('stopping a spool change, moving a hotend and setting a spool weight use BambuStudio\'s commands', () => {
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'stopAmsFilamentChange' }, undefined),
    [{ print: { command: 'ams_control', param: 'abort' } }]
  )
  // Rack positions count from 0x10 and 0 is the toolhead. `temper_check` is never sent, so the
  // printer keeps its own check that the chamber is cool enough.
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'moveNozzleRackHotend', action: 'pick', address: 2 }, undefined),
    [{ print: { command: 'nozzle_exchange', from: 0x12, to: 0 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'moveNozzleRackHotend', action: 'place', address: 2 }, undefined),
    [{ print: { command: 'nozzle_exchange', from: 0, to: 0x12 } }]
  )
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'setFilamentWeight', amsId: 32, slotId: 3, totalGrams: 1000, remainGrams: 420 }, undefined),
    [{ print: { command: 'set_filament_weight', ams_id: 32, slot_id: 3, total: 1000, remain: 420, src_id: 1 } }]
  )
  // An external holder is always slot 0, whatever the request names.
  assert.deepEqual(
    commandToMqttPayloads('H3C', { type: 'setFilamentWeight', amsId: 250, slotId: 3, totalGrams: 1000, remainGrams: 420 }, undefined),
    [{ print: { command: 'set_filament_weight', ams_id: 250, slot_id: 0, total: 1000, remain: 420, src_id: 1 } }]
  )
})

const printPayload = (payloads: Record<string, unknown>[]) => payloads[0]?.print as Record<string, unknown>
const onRack = (over: Record<string, unknown> = {}) => ({
  nozzleRack: { layout: 'direct', nozzles: [] }, ams: [{ unitId: 32, type: 'ams-3h', slots: [] }, { unitId: 0, type: 'ams', slots: [] }], externalSpools: [], nozzles: [], ...over
}) as unknown as CommandStatus
const classic = (over: Record<string, unknown> = {}) => ({
  nozzleRack: null, ams: [{ unitId: 0, type: 'ams', nozzleId: 0, slots: [] }], externalSpools: [{ amsId: 255 }], nozzles: [], ...over
}) as unknown as CommandStatus

test('a lone unload on a direct-feed rack names its slot, and an external spool stays 255', () => {
  // BambuStudio's `s_command_unload_filament` and `command_unload_slot`: 255 alone means "whatever is loaded".
  const sent = (command: Parameters<typeof commandToMqttPayloads>[1], status: CommandStatus) => {
    const print = printPayload(commandToMqttPayloads('H3C', command, status))
    return [print.command, print.ams_id, print.target, print.slot_id, print.extruder_id]
  }
  const unload = { type: 'unloadAmsFilament', nozzleTemp: 220 } as const
  assert.deepEqual(sent({ ...unload, amsId: 32, slotId: 3 }, onRack()), ['ams_change_filament', 32, 255, 252, 0])
  assert.deepEqual(sent({ type: 'changeAmsSpools', action: 'unload', slots: [{ amsId: 32, slotId: 3 }] }, onRack()), ['ams_change_filament', 32, 255, 252, 0])
  assert.deepEqual(sent({ ...unload, amsId: 0, slotId: 1 }, onRack()), ['ams_change_filament', 0, 255, 254, 0], 'an AMS beside the rack too')
  assert.deepEqual(sent({ type: 'unloadExternalSpool', amsId: 250, nozzleTemp: 220 }, onRack()), ['ams_change_filament', 250, 255, 255, 0])
  assert.deepEqual(sent({ type: 'loadAmsFilament', amsId: 32, slotId: 3, nozzleTemp: 220 }, onRack()), ['ams_change_filament', 32, 32, 3, 0])
  // The built-in AMS names the printer before its rack is reported.
  assert.deepEqual(sent({ ...unload, amsId: 32, slotId: 3 }, onRack({ nozzleRack: null })), ['ams_change_filament', 32, 255, 252, 0])

  // Every other printer, the H2C included, is sent what it always was.
  for (const status of [classic(), classic({ nozzleRack: { layout: 'ab', nozzles: [] } })]) {
    assert.deepEqual(sent({ ...unload, amsId: 0, slotId: 2 }, status), ['ams_change_filament', 0, 255, 255, undefined])
    assert.deepEqual(sent({ type: 'loadAmsFilament', amsId: 0, slotId: 2, extruderId: 1, nozzleTemp: 220 }, status), ['ams_change_filament', 0, 2, 2, 1])
  }
})

test('a slot setting names the slot twice on a rack printer only', () => {
  const set = (amsId: number, status: CommandStatus) => printPayload(commandToMqttPayloads('H3C', {
    type: 'setAmsSlot', amsId, slotId: 2, trayInfoIdx: 'GFA00', trayColor: 'FFFFFFFF', trayType: 'PLA', nozzleTempMin: 190, nozzleTempMax: 230
  }, status))
  const reset = (amsId: number, status: CommandStatus) => printPayload(commandToMqttPayloads('H3C', { type: 'resetAmsSlot', amsId, slotId: 2 }, status))
  for (const print of [set(32, undefined), set(32, onRack()), set(0, onRack()), reset(32, onRack())]) {
    assert.deepEqual([print.slot_id, print.tray_id], [2, 2])
  }
  assert.equal('slot_id' in set(0, classic()), false)
  assert.equal('slot_id' in reset(0, classic()), false)
  assert.equal('slot_id' in set(0, undefined), false)
})

test('a pressure advance profile is never filed under a made-up nozzle size', () => {
  const nozzles = (left: string | null) => [{ extruderId: 0, diameter: null, typeCode: null }, { extruderId: 1, diameter: left, typeCode: 'HH01' }]
  const h2d = (left: string | null) => classic({ ams: [{ unitId: 1, type: 'ams', nozzleId: 1, slots: [] }], nozzles: nozzles(left) })
  const create = (status: CommandStatus, saved?: Array<{ extruderId: number; diameter: string | null }>) => printPayload(commandToMqttPayloads('H2D', {
    type: 'createAmsPressureAdvanceProfile', amsId: 1, slotId: 1, kValue: 0.02, filamentId: '', settingId: '', profileName: 'x', nozzleDiameter: '0.6', extruderId: 1
  }, status, saved)).nozzle_diameter

  assert.equal(create(h2d(null)), '0.6', 'the request, when nothing else says')
  assert.equal(create(h2d(null), [{ extruderId: 1, diameter: '0.8' }]), '0.8', 'the size saved on the printer comes first')
  assert.equal(create(h2d('0.4')), '0.4', 'and the live size before either')

  // Reading the list carries no size of its own, so with none saved it is refused.
  assert.throws(() => resolvePressureAdvanceCommandContext(h2d(null), 1), (error: unknown) =>
    error instanceof HttpError && error.text?.key === 'error.printer-commands.slot-nozzle-size-unknown')
  assert.equal(resolvePressureAdvanceCommandContext(h2d(null), 1, 0, { savedNozzleDiameters: [{ extruderId: 1, diameter: '0.6' }] }).nozzleDiameter, '0.6')
})

test('a tool that is not a hotend has no pressure advance to set', () => {
  const pen = { nozzleId: 2, onRack: true, address: 2, present: true, tool: 'pen', diameter: '0.4', typeCode: 'CE00' }
  assert.throws(() => resolvePressureAdvanceCommandContext(onRack({ nozzleRack: { layout: 'direct', nozzles: [pen] } }), 32, 2), HttpError)
})

test('a load tells the printer what to pull the loaded filament back at, when it knows', () => {
  const temps = (command: PrinterCommand) => {
    const [payload] = commandToMqttPayloads('P1S', command, undefined) as Array<{ print: Record<string, unknown> }>
    return [payload?.print.curr_temp, payload?.print.tar_temp]
  }
  for (const load of [{ type: 'loadAmsFilament', amsId: 0, slotId: 1 }, { type: 'loadExternalSpool', amsId: 255 }] as const) {
    assert.deepEqual(temps({ ...load, nozzleTemp: 220, currentNozzleTemp: 250 }), [250, 220], load.type)
    assert.deepEqual(temps({ ...load, nozzleTemp: 220 }), [220, 220], load.type)
  }
})
