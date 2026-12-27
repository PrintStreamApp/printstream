import assert from 'node:assert/strict'
import { test } from 'node:test'
import { printerStatusSchema, type Printer, type PrinterStatus } from '@printstream/shared'
import { makeOfflineStatus, parsePressureAdvanceProfiles, parseReport } from './bambu-report-parser.js'

const printer: Printer = {
  id: 'printer-1',
  name: 'Aviato',
  host: '192.168.1.50',
  serial: 'SERIAL123',
  accessCode: 'secret',
  model: 'P1S',
  currentPlateType: null,
  currentNozzleDiameters: [],
  bridgeId: 'bridge-1',
  position: 0,
  createdAt: '2026-06-20T00:00:00.000Z',
  updatedAt: '2026-06-20T00:00:00.000Z'
}

test('makeOfflineStatus starts with no firmware modules', () => {
  assert.deepEqual(makeOfflineStatus(printer).firmwareModules, [])
})

test('parseReport extracts ota as firmwareVersion and every module as firmwareModules', () => {
  const delta = parseReport(
    {
      info: {
        command: 'get_version',
        module: [
          { name: 'ota', sw_ver: ' 01.09.00.00 ', hw_ver: 'OTA' },
          { name: 'ams/0', sw_ver: '00.00.06.49', hw_ver: 'AMS08' },
          { name: 'ams/1', sw_ver: '00.00.06.32', hw_ver: 'AMS08' },
          { name: 'mc', sw_ver: '00.00.30.04' }, // no hw_ver
          { name: 'rv1126', sw_ver: '' } // empty version: skipped
        ]
      }
    },
    printer
  )

  assert.equal(delta?.firmwareVersion, '01.09.00.00')
  assert.deepEqual(delta?.firmwareModules, [
    { name: 'ota', version: '01.09.00.00', hardwareVersion: 'OTA' },
    { name: 'ams/0', version: '00.00.06.49', hardwareVersion: 'AMS08' },
    { name: 'ams/1', version: '00.00.06.32', hardwareVersion: 'AMS08' },
    { name: 'mc', version: '00.00.30.04', hardwareVersion: null }
  ])
})

test('parseReport resolves AMS unit type from the info DevAmsType code', () => {
  // `info` bits 0-3 carry the DevAmsType code: 1 = classic AMS, 4 = N3S (AMS HT).
  // The H2C/H2D number AMS HT units from 128, and their global tray index is the
  // unit id itself, so the type must survive onto the normalized unit.
  const delta = parseReport(
    {
      print: {
        ams: {
          ams: [
            { id: 0, info: '1', tray: [{ id: 0 }] },
            { id: 128, info: '4', tray: [{ id: 0 }] }
          ]
        }
      }
    },
    printer
  )

  const classic = delta?.ams?.find((unit) => unit.unitId === 0)
  const ht = delta?.ams?.find((unit) => unit.unitId === 128)
  assert.equal(classic?.type, 'ams')
  assert.equal(ht?.type, 'ams-ht')
})

test('parseReport preserves a resolved AMS type when a later delta omits info', () => {
  const first = parseReport(
    { print: { ams: { ams: [{ id: 128, info: '4', tray: [{ id: 0 }] }] } } },
    printer
  )
  const current = { ...makeOfflineStatus(printer), ams: first?.ams ?? [] }
  // A follow-up report without `info` must not downgrade the type to 'unknown'.
  const second = parseReport(
    { print: { ams: { ams: [{ id: 128, tray: [{ id: 0 }] }] } } },
    printer,
    current
  )
  assert.equal(second?.ams?.find((unit) => unit.unitId === 128)?.type, 'ams-ht')
})

test('parseReport parses the H2C nozzle rack (mounted + parked hotends)', () => {
  const delta = parseReport(
    {
      print: {
        device: {
          // id low nibble = nozzle id; next nibble = parked-in-rack flag.
          nozzle: {
            info: [
              { id: 0, diameter: 0.4, type: 'hardened_steel' },
              { id: 0x11, diameter: 0.6, type: 'stainless_steel' }
            ]
          },
          holder: { stat: 0, pos: 3 }
        }
      }
    },
    printer
  )

  const rack = delta?.nozzleRack
  assert.equal(rack?.status, 'idle')
  assert.equal(rack?.position, 'centre')
  assert.equal(rack?.nozzles.length, 2)
  // Mounted nozzle sorts before the parked one.
  assert.deepEqual(
    rack?.nozzles.map((nozzle) => ({ id: nozzle.nozzleId, onRack: nozzle.onRack, diameter: nozzle.diameter, material: nozzle.material })),
    [
      { id: 0, onRack: false, diameter: '0.4', material: 'hardened-steel' },
      { id: 1, onRack: true, diameter: '0.6', material: 'stainless-steel' }
    ]
  )
})

test('parseReport leaves nozzleRack null for a printer with no rack markers', () => {
  const delta = parseReport(
    { print: { device: { nozzle: { info: [{ id: 0, diameter: 0.4, type: 'hardened_steel' }] } } } },
    printer
  )
  // A plain nozzle list with no parked nozzle and no holder is not a rack.
  assert.equal('nozzleRack' in (delta ?? {}), false)
})

test('parseReport exposes live print-start storage and external-change capabilities', () => {
  const delta = parseReport({
    print: {
      // fun bits 28 and 48: internal timelapse storage and external spool change assist.
      fun: '1000010000000'
    }
  }, printer)

  assert.equal(delta?.printStartOptions?.vibrationCompensation.supported, false)
  assert.equal(delta?.printStartOptions?.internalTimelapseStorage.supported, true)
  assert.equal(delta?.printStartOptions?.externalFilamentChangeAssist.supported, true)
})

test('parseReport decodes capability-gated persistent print settings', () => {
  const delta = parseReport({
    print: {
      fun: '4000000000001000',
      fun2: 'E014',
      cfg: '10A100280018',
      xcam: {
        cfg: (1 << 20) | (1 << 21) | (1 << 22),
        buildplate_marker_detector: true
      },
      ipcam: {
        ipcam_record: 'enable',
        resolution: '1080p',
        resolution_supported: ['720p', '1080p']
      }
    }
  }, { ...printer, model: 'H2D' })

  const options = delta?.printOptions
  assert.equal(options?.foreignObjectDetection.enabled, true)
  assert.equal(options?.printedPartDisplacementDetection.enabled, true)
  assert.equal(options?.buildPlateTypeDetection.enabled, true)
  assert.equal(options?.buildPlateAlignmentDetection.enabled, true)
  assert.equal(options?.idleHeatingProtection.enabled, true)
  assert.equal(options?.purifyAirAtPrintEnd.current, 'exhaust')
  assert.equal(options?.openDoorDetection.current, 'pause')
  assert.equal(options?.smartNozzleBlobDetection.current, 'auto')
  assert.equal(options?.printStatusSnapshot.enabled, true)
  assert.equal(options?.storeSentFilesOnExternalStorage.enabled, true)
  assert.equal(options?.cameraAutoRecord.enabled, true)
  assert.deepEqual(options?.cameraResolution, {
    supported: true,
    current: '1080p',
    available: ['720p', '1080p']
  })
})

test('packed setting values do not advertise unsupported printer controls', () => {
  const delta = parseReport({
    print: {
      // cfg bit 23 is the current filament-tangle value. Studio requires the
      // separate fun bit 9 before it offers the setting to the user.
      cfg: '800000',
      fun: '0',
      xcam: {
        // Detection values likewise do not prove the individual controls exist.
        cfg: (1 << 7) | (1 << 10) | (1 << 13) | (1 << 16)
      }
    }
  }, { ...printer, model: 'H2D' })

  const options = delta?.printOptions
  assert.equal(options?.filamentTangleDetection.enabled, true)
  assert.equal(options?.filamentTangleDetection.supported, false)
  assert.equal(options?.firstLayerInspection.supported, false)
  assert.equal(options?.autoRecovery.supported, true)
  assert.equal(options?.spaghettiDetection.supported, false)
  assert.equal(options?.purgeChutePileupDetection.supported, false)
  assert.equal(options?.nozzleClumpingDetection.supported, false)
  assert.equal(options?.airPrintingDetection.supported, false)
})

test('model resources distinguish first-layer inspection from step-loss recovery', () => {
  const h2d = parseReport({
    print: {
      fun: '20',
      xcam: { first_layer_inspector: true }
    }
  }, { ...printer, model: 'H2D' })
  const x1c = parseReport({ print: {} }, { ...printer, model: 'X1C' })

  // fun bit 5 is not a first-layer capability bit. Studio reads both settings
  // from its model resource, where H2D has recovery but no first-layer check.
  assert.equal(h2d?.printOptions?.firstLayerInspection.supported, false)
  assert.equal(h2d?.printOptions?.autoRecovery.supported, true)
  assert.equal(x1c?.printOptions?.firstLayerInspection.supported, true)
  assert.equal(x1c?.printOptions?.autoRecovery.supported, false)
})

test('get_version reapplies firmware-specific Studio print-option capabilities', () => {
  const x1c = { ...printer, model: 'X1C' as const }
  const current = makeOfflineStatus(x1c)
  current.printOptions.autoRecovery.enabled = true

  const delta = parseReport({
    info: {
      command: 'get_version',
      module: [{ name: 'ota', sw_ver: '01.01.01.00', hw_ver: 'OTA' }]
    }
  }, x1c, current)

  assert.equal(delta?.firmwareVersion, '01.01.01.00')
  assert.equal(delta?.printOptions?.autoRecovery.supported, true)
  assert.equal(delta?.printOptions?.autoRecovery.enabled, true)
  assert.equal(delta?.printOptions?.buildPlateTypeDetection.supported, true)
  assert.equal(delta?.printOptions?.aiMonitoring.supported, true)
})

test('refined AI reports hide Studio legacy aggregate AI monitoring', () => {
  const delta = parseReport({
    print: {
      fun: '40000000000',
      xcam: { cfg: 0 }
    }
  }, { ...printer, model: 'H2D' })

  assert.equal(delta?.printOptions?.spaghettiDetection.supported, true)
  assert.equal(delta?.printOptions?.aiMonitoring.supported, false)
})

test('authoritative capability reports clear stale print-setting support', () => {
  const current = makeOfflineStatus({ ...printer, model: 'H2D' })
  current.printOptions.filamentTangleDetection.supported = true
  current.printOptions.spaghettiDetection.supported = true

  const delta = parseReport(
    { print: { fun: '0' } },
    { ...printer, model: 'H2D' },
    current
  )

  assert.equal(delta?.printOptions?.filamentTangleDetection.supported, false)
  assert.equal(delta?.printOptions?.spaghettiDetection.supported, false)
})

test('explicit print-setting support overrides packed capability bits', () => {
  const delta = parseReport({
    print: {
      fun: '0',
      support_filament_tangle_detect: true
    }
  }, { ...printer, model: 'H2D' })

  assert.equal(delta?.printOptions?.filamentTangleDetection.supported, true)
})

test('remote print storage follows the live capability outside static model fallbacks', () => {
  const unsupported = parseReport({ print: {} }, { ...printer, model: 'P1S' })
  const reported = parseReport({
    print: { support_save_remote_print_file_to_storage: true }
  }, { ...printer, model: 'P1S' })

  assert.equal(unsupported?.printOptions?.storeSentFilesOnExternalStorage.supported, false)
  assert.equal(reported?.printOptions?.storeSentFilesOnExternalStorage.supported, true)
})

test('parseReport fills persistent settings missing from an older current status', () => {
  const current = makeOfflineStatus(printer)
  const legacyPrintOptions = {
    aiMonitoring: current.printOptions.aiMonitoring,
    spaghettiDetection: current.printOptions.spaghettiDetection,
    purgeChutePileupDetection: current.printOptions.purgeChutePileupDetection,
    nozzleClumpingDetection: current.printOptions.nozzleClumpingDetection,
    airPrintingDetection: current.printOptions.airPrintingDetection,
    firstLayerInspection: current.printOptions.firstLayerInspection,
    autoRecovery: current.printOptions.autoRecovery,
    promptSound: current.printOptions.promptSound,
    filamentTangleDetection: current.printOptions.filamentTangleDetection
  } as PrinterStatus['printOptions']

  const delta = parseReport(
    { print: {} },
    printer,
    { ...current, printOptions: legacyPrintOptions }
  )

  assert.deepEqual(delta?.printOptions?.foreignObjectDetection, {
    supported: false,
    enabled: null
  })
  assert.deepEqual(delta?.printOptions?.cameraResolution, {
    supported: false,
    current: null,
    available: []
  })
})

test('makeOfflineStatus starts with skippedObjectIds unknown (null)', () => {
  assert.equal(makeOfflineStatus(printer).skippedObjectIds, null)
})

test('parseReport parses s_obj into skippedObjectIds, tolerating string entries', () => {
  const delta = parseReport({ print: { s_obj: [153, '154', 'not-a-number', null] } }, printer)
  assert.deepEqual(delta?.skippedObjectIds, [153, 154])
})

test('parseReport applies an empty s_obj as "nothing skipped" but ignores a malformed one', () => {
  // [] is a real state-bearing report (firmware supports partskip, nothing skipped)...
  const empty = parseReport({ print: { s_obj: [] } }, printer)
  assert.deepEqual(empty?.skippedObjectIds, [])
  // ...whereas a non-array value or an absent field must not touch the merged status,
  // mirroring the sdCardPresent init/merge semantics (null until first reported).
  const malformed = parseReport({ print: { s_obj: 'nope', mc_percent: 10 } }, printer)
  assert.equal('skippedObjectIds' in (malformed ?? {}), false)
  const absent = parseReport({ print: { mc_percent: 10 } }, printer)
  assert.equal('skippedObjectIds' in (absent ?? {}), false)
})

test('parseReport reports modules even when no ota entry is present', () => {
  const delta = parseReport(
    {
      info: {
        command: 'get_version',
        module: [{ name: 'ams/0', sw_ver: '00.00.06.49', hw_ver: 'AMS08' }]
      }
    },
    printer
  )

  // No ota module: leave firmwareVersion untouched (merge preserves prior), but
  // still surface the AMS module version.
  assert.equal('firmwareVersion' in (delta ?? {}), false)
  assert.deepEqual(delta?.firmwareModules, [
    { name: 'ams/0', version: '00.00.06.49', hardwareVersion: 'AMS08' }
  ])
})

test('parseReport parses Filament Track Switch state (aux bit 29 + device.fila_switch)', () => {
  const delta = parseReport(
    {
      print: {
        aux: '20000000', // bit 29 set: FTS installed
        device: {
          fila_switch: {
            // Index 0 is the switch's B side, index 1 the A side (BambuStudio
            // DevFilaSwitch::ParseFilaSwitchInfo). Entries pack (ams_id<<8)|slot.
            in: [(2 << 8) | 1, (128 << 8) | 0],
            out: [1, 0],
            stat: 1,
            info: 1
          }
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.filamentTrackSwitch, {
    installed: true,
    inputA: { amsId: 128, slotId: 0 },
    inputB: { amsId: 2, slotId: 1 },
    outputAExtruderId: 0,
    outputBExtruderId: 1,
    calibrating: true,
    filamentPresent: true
  })
})

test('parseReport treats -1 inputs and 0xE outputs as disconnected FTS ports', () => {
  const delta = parseReport(
    {
      print: {
        aux: '20000000',
        device: { fila_switch: { in: [-1, (0 << 8) | 3], out: [0xe, 1], stat: 0, info: 0 } }
      }
    },
    printer
  )
  assert.deepEqual(delta?.filamentTrackSwitch, {
    installed: true,
    inputA: { amsId: 0, slotId: 3 },
    inputB: null,
    outputAExtruderId: 1,
    outputBExtruderId: null,
    calibrating: false,
    filamentPresent: false
  })
})

test('parseReport leaves filamentTrackSwitch untouched without an FTS signal and clears it on removal', () => {
  // Fleet case: plain aux with bit 29 unset, no fila_switch json -> no delta key.
  const none = parseReport({ print: { aux: '0' } }, printer)
  assert.equal('filamentTrackSwitch' in (none ?? {}), false)

  // A previously tracked switch that disappears is cleared to null.
  const current = {
    ...makeOfflineStatus(printer),
    filamentTrackSwitch: {
      installed: true,
      inputA: null,
      inputB: null,
      outputAExtruderId: null,
      outputBExtruderId: null,
      calibrating: false,
      filamentPresent: null
    }
  }
  const removed = parseReport({ print: { aux: '0' } }, printer, current)
  assert.equal(removed?.filamentTrackSwitch, null)

  // An aux-only delta with the bit still set keeps previous connection state.
  const withConnections = {
    ...current,
    filamentTrackSwitch: { ...current.filamentTrackSwitch, inputA: { amsId: 128, slotId: 0 } }
  }
  const kept = parseReport({ print: { aux: '20000000' } }, printer, withConnections)
  assert.deepEqual(kept?.filamentTrackSwitch?.inputA, { amsId: 128, slotId: 0 })
})

test('parseReport derives AmsUnit.switchInput from info bits 24-27 when routed via the FTS', () => {
  const delta = parseReport(
    {
      print: {
        ams: {
          ams: [
            // Extruder nibble (bits 8-11) = 0xE: bound through the switch;
            // bits 24-27 name the input (0 = B, 1 = A).
            { id: 0, info: '01000e01', tray: [{ id: 0 }] },
            { id: 1, info: '00000e01', tray: [{ id: 0 }] },
            { id: 2, info: '1', tray: [{ id: 0 }] }
          ]
        }
      }
    },
    printer
  )

  const viaA = delta?.ams?.find((unit) => unit.unitId === 0)
  const viaB = delta?.ams?.find((unit) => unit.unitId === 1)
  const direct = delta?.ams?.find((unit) => unit.unitId === 2)
  assert.equal(viaA?.switchInput, 'A')
  assert.equal(viaA?.nozzleId, null)
  assert.equal(viaB?.switchInput, 'B')
  assert.equal(direct?.switchInput, null)
  assert.equal(direct?.nozzleId, 0)
})

test('parseReport reports an unmeasurable remain as unknown rather than empty', () => {
  // Firmware sends `remain: -1` for any spool it cannot weigh, every third-party and
  // manually-set one. Clamping that to 0 made the whole AMS read as empty spools, so the
  // print dialogs marked every hand-set slot as too low to finish anything.
  const delta = parseReport(
    {
      print: {
        ams: {
          ams: [{
            id: 0,
            info: '1',
            tray: [
              { id: 0, tray_type: 'PLA', remain: -1 },
              { id: 1, tray_type: 'PLA', remain: 64 },
              { id: 2, tray_type: 'PLA', remain: 140 }
            ]
          }]
        }
      }
    },
    printer
  )

  const slots = delta?.ams?.[0]?.slots
  assert.equal(slots?.[0]?.remainPercent, null)
  assert.equal(slots?.[1]?.remainPercent, 64)
  // An over-100 reading is still clamped: that one is a real measurement, just out of range.
  assert.equal(slots?.[2]?.remainPercent, 100)
})

/**
 * A loaded 4-slot AMS to merge deltas over. `tray_exist_bits: 'f'` = slots 0-3 all occupied.
 */
function loadedAmsStatus() {
  const full = parseReport(
    {
      print: {
        ams: {
          tray_exist_bits: 'f',
          ams: [{
            id: 0,
            info: '1',
            tray: [
              { id: 0, tray_type: 'PLA', tray_info_idx: 'GFA00', tray_uuid: 'AAAA0000000000000000000000000001', tray_color: 'FF0000FF', remain: 80 },
              { id: 1, tray_type: 'PETG', tray_info_idx: 'GFG00', tray_uuid: 'AAAA0000000000000000000000000002', tray_color: '00FF00FF', remain: 70 },
              { id: 2, tray_type: 'PLA', tray_info_idx: 'GFA00', tray_uuid: 'AAAA0000000000000000000000000003', tray_color: '0000FFFF', remain: 60 },
              { id: 3, tray_type: 'ABS', tray_info_idx: 'GFB00', tray_uuid: 'AAAA0000000000000000000000000004', tray_color: 'FFFFFFFF', remain: 50 }
            ]
          }]
        }
      }
    },
    printer
  )
  return { ...makeOfflineStatus(printer), ams: full?.ams ?? [] }
}

const slotOf = (delta: ReturnType<typeof parseReport>, slotId: number) =>
  delta?.ams?.[0]?.slots.find((slot) => slot.slot === slotId)

test('parseReport clears a removed AMS slot whose tray object is absent from the delta', () => {
  // A delta usually carries only the trays it has something to say about. The removal
  // is announced by dropping slot 2's exist bit ('f' -> 'b'), and slot 2's tray object
  // is simply not in the payload, so the bits are the ONLY signal that it is gone.
  const delta = parseReport(
    {
      print: {
        ams: {
          tray_exist_bits: 'b',
          ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', remain: 79 }] }]
        }
      }
    },
    printer,
    loadedAmsStatus()
  )

  const removed = slotOf(delta, 2)
  assert.equal(removed?.occupied, false)
  assert.equal(removed?.trayUuid, null)
  assert.equal(removed?.filamentType, null)
  assert.equal(removed?.trayInfoIdx, null)
  assert.equal(removed?.color, null)
  assert.deepEqual(removed?.colors, [])
  assert.equal(removed?.remainPercent, null)
  // The untouched neighbours keep everything.
  assert.equal(slotOf(delta, 3)?.trayUuid, 'AAAA0000000000000000000000000004')
  assert.equal(slotOf(delta, 3)?.occupied, true)
})

test('parseReport clears a removed AMS slot from a delta carrying only the exist bits', () => {
  const delta = parseReport(
    { print: { ams: { tray_exist_bits: 'b' } } },
    printer,
    loadedAmsStatus()
  )

  assert.equal(slotOf(delta, 2)?.occupied, false)
  assert.equal(slotOf(delta, 2)?.trayUuid, null)
  assert.equal(slotOf(delta, 2)?.filamentType, null)
  assert.equal(slotOf(delta, 1)?.filamentType, 'PETG')
  assert.equal(slotOf(delta, 1)?.occupied, true)
})

test('parseReport leaves every slot alone when a delta carries no exist bits', () => {
  // Absence is not emptiness: a delta that says nothing about occupancy must never
  // clear a slot, or every partial AMS report would wipe the trays it did not mention.
  const delta = parseReport(
    { print: { ams: { ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', remain: 79 }] }] } } },
    printer,
    loadedAmsStatus()
  )

  assert.equal(slotOf(delta, 2)?.trayUuid, 'AAAA0000000000000000000000000003')
  assert.equal(slotOf(delta, 2)?.filamentType, 'PLA')
  assert.equal(slotOf(delta, 2)?.occupied, true)
})

test('parseReport reads a shortened exist bitmap as the higher units being empty', () => {
  // `tray_exist_bits` is one device-wide bitmap on `print.ams`, and Bambu omits its
  // leading zeroes, so '1f' means unit 1 slot 0 is loaded, and a later 'f' means it
  // is not. This is the assumption the sweep rests on; pin it so a firmware that
  // reports per-unit bitmaps instead would fail here rather than silently wiping a unit.
  const both = parseReport(
    {
      print: {
        ams: {
          tray_exist_bits: '1f',
          ams: [
            { id: 0, info: '1', tray: [{ id: 0, tray_type: 'PLA', tray_uuid: 'BBBB0000000000000000000000000001' }] },
            { id: 1, info: '1', tray: [{ id: 0, tray_type: 'ABS', tray_uuid: 'BBBB0000000000000000000000000002' }] }
          ]
        }
      }
    },
    printer
  )
  assert.equal(both?.ams?.find((unit) => unit.unitId === 1)?.slots[0]?.occupied, true)

  const afterRemoval = parseReport(
    { print: { ams: { tray_exist_bits: 'f' } } },
    printer,
    { ...makeOfflineStatus(printer), ams: both?.ams ?? [] }
  )
  const unitOne = afterRemoval?.ams?.find((unit) => unit.unitId === 1)?.slots[0]
  assert.equal(unitOne?.occupied, false)
  assert.equal(unitOne?.trayUuid, null)
  // Unit 0 is untouched by the same bitmap.
  assert.equal(afterRemoval?.ams?.find((unit) => unit.unitId === 0)?.slots[0]?.trayUuid, 'BBBB0000000000000000000000000001')
})

test('an external slot reporting a tray uuid is not treated as empty', () => {
  // Guards a contradiction rather than a live scenario: no populated `tray_uuid` has
  // been observed from an external holder, so this payload is not expected in the field. But `tray_uuid` is
  // in the virtual-tray wire format and BambuStudio parses it, and if one ever did
  // arrive, omitting it from the emptiness test published a slot that reads as empty
  // (colour blanked) while still carrying the uuid that tells `collectPresences` a spool
  // IS loaded there. Cheap to make unreachable; do not read it as evidence of external RFID.
  const delta = parseReport(
    { print: { vt_tray: { id: 255, tray_uuid: 'ABCDEF1234567890ABCDEF1234567890', tray_color: 'FF0000FF' } } },
    printer
  )

  const spool = delta?.externalSpools?.find((entry) => entry.amsId === 255)
  assert.equal(spool?.trayUuid, 'ABCDEF1234567890ABCDEF1234567890')
  assert.equal(spool?.color, '#FF0000')
  assert.deepEqual(spool?.colors, ['#FF0000'])
})

test('dual-nozzle route sentinels do not mark an external spool active', () => {
  const h2d = { ...printer, model: 'H2D' as const }
  const delta = parseReport(
    {
      print: {
        device: {
          extruder: {
            info: [
              { id: 0, snow: 0xffff },
              { id: 1, snow: 0xfeff }
            ]
          }
        }
      }
    },
    h2d,
    makeOfflineStatus(h2d)
  )

  assert.equal(delta?.externalSpools?.find((spool) => spool.amsId === 255)?.active, false)
  assert.equal(delta?.externalSpools?.find((spool) => spool.amsId === 254)?.active, false)
})

test('dual-nozzle route slot zero marks the addressed external spool active', () => {
  const h2d = { ...printer, model: 'H2D' as const }
  const delta = parseReport(
    {
      print: {
        device: {
          extruder: {
            info: [
              { id: 0, snow: 0xff00 },
              { id: 1, snow: 0xffff }
            ]
          }
        }
      }
    },
    h2d,
    makeOfflineStatus(h2d)
  )

  assert.equal(delta?.externalSpools?.find((spool) => spool.amsId === 255)?.active, true)
  assert.equal(delta?.externalSpools?.find((spool) => spool.amsId === 254)?.active, false)
})

test('an emptied external slot drops its calibration alongside its identity', () => {
  // Half-clearing is what leaves a phantom: an empty slot must not keep the removed
  // spool's K profile any more than it keeps its colour.
  const offline = makeOfflineStatus(printer)
  const seeded: typeof offline = {
    ...offline,
    externalSpools: offline.externalSpools.map((spool) => (
      spool.amsId === 255
        ? { ...spool, caliIdx: 3, k: 0.02, trayUuid: 'ABCDEF1234567890ABCDEF1234567890' }
        : spool
    ))
  }

  const delta = parseReport({ print: { vt_tray: { id: 255, tray_uuid: '' } } }, printer, seeded)

  const spool = delta?.externalSpools?.find((entry) => entry.amsId === 255)
  assert.equal(spool?.trayUuid, null)
  assert.equal(spool?.caliIdx, null)
  assert.equal(spool?.k, null)
})

test('the exist-bits sweep uses each AMS family\'s own bit band', () => {
  // Ported from `DevAms::GetTrayId`, which is the same index BambuStudio feeds to
  // `get_flag_bits(tray_exist_bits, ...)`: AMS Lite Mixed (N9, DevAmsType 5) lives at
  // 24 + slotId, NOT unitId * 4 + slotId. Reading the classic band for it lands on
  // another unit's bits -- and since the sweep CLEARS on a false bit, that emptied
  // loaded slots. Bit 24 is the 7th nibble from the right: '1000000'.
  const loaded = parseReport(
    {
      print: {
        ams: {
          tray_exist_bits: '1000000',
          ams: [{ id: 0, info: '5', tray: [{ id: 0, tray_type: 'PLA', tray_uuid: 'CCCC0000000000000000000000000001' }] }]
        }
      }
    },
    printer
  )

  const unit = loaded?.ams?.find((entry) => entry.unitId === 0)
  assert.equal(unit?.type, 'ams-lite-mixed')
  assert.equal(unit?.slots[0]?.occupied, true)
  assert.equal(unit?.slots[0]?.trayUuid, 'CCCC0000000000000000000000000001')
})

test('an unparseable exist bitmap reads as unknown, never as every tray being empty', () => {
  // `isHexBitSet` answers false for both "bit clear" and "cannot read this string",
  // and callers CLEAR a slot's whole spool identity on false. So a bitmap this parser
  // cannot read used to wipe every loaded slot in every unit, and because identity
  // falls back to the previous slot, the wipe then persisted across later deltas
  // until a full pushall re-described each tray.
  const delta = parseReport(
    { print: { ams: { tray_exist_bits: '0x1f' } } },
    printer,
    loadedAmsStatus()
  )

  assert.equal(slotOf(delta, 0)?.trayUuid, 'AAAA0000000000000000000000000001')
  assert.equal(slotOf(delta, 0)?.filamentType, 'PLA')
  assert.equal(slotOf(delta, 0)?.occupied, true)
  assert.equal(slotOf(delta, 3)?.trayUuid, 'AAAA0000000000000000000000000004')
  assert.equal(slotOf(delta, 3)?.occupied, true)
})

test('a well-formed exist bitmap still empties the slot it clears', () => {
  // Pairs with the test above so the unknown-bitmap guard cannot be satisfied by
  // disabling the sweep altogether.
  const delta = parseReport(
    { print: { ams: { tray_exist_bits: 'b' } } },
    printer,
    loadedAmsStatus()
  )

  assert.equal(slotOf(delta, 2)?.occupied, false)
  assert.equal(slotOf(delta, 2)?.trayUuid, null)
})

test('the reading bitmap uses the same bit bands as the exist bitmap', () => {
  // Both fields are indexed by `DevAms::GetTrayId`. A running counter over the slots
  // agrees only for a contiguous set of classic 4-slot units: an AMS HT unit lives at
  // 16 + (unitId - 128) + slotId, so with AMS 0 in front of it the counter read bit 4
  // -- AMS 0's would-be fifth slot -- and the rescanning indicator landed on the wrong
  // tray. Bit 16 is the 5th nibble from the right: '10000'.
  const delta = parseReport(
    {
      print: {
        ams: {
          tray_reading_bits: '10000',
          ams: [
            { id: 0, info: '1', tray: [{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }] },
            { id: 128, info: '4', tray: [{ id: 0 }] }
          ]
        }
      }
    },
    printer
  )

  const ht = delta?.ams?.find((entry) => entry.unitId === 128)
  assert.equal(ht?.type, 'ams-ht')
  assert.equal(ht?.slots[0]?.isReading, true)
  const classic = delta?.ams?.find((entry) => entry.unitId === 0)
  assert.deepEqual(classic?.slots.map((slot) => slot.isReading), [false, false, false, false])
})

test('the reading bitmap skips a gap in the unit ids instead of shifting past it', () => {
  // AMS 0 + AMS 2 with unit 1 unplugged: unit 2 slot 0 is bit 2*4+0 = 8 ('100'),
  // not the running counter's 4.
  const delta = parseReport(
    {
      print: {
        ams: {
          tray_reading_bits: '100',
          ams: [
            { id: 0, info: '1', tray: [{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }] },
            { id: 2, info: '1', tray: [{ id: 0 }] }
          ]
        }
      }
    },
    printer
  )

  assert.equal(delta?.ams?.find((entry) => entry.unitId === 2)?.slots[0]?.isReading, true)
  assert.equal(delta?.ams?.find((entry) => entry.unitId === 0)?.slots.some((slot) => slot.isReading), false)
})

test('an unparseable reading bitmap leaves the previous reading state alone', () => {
  // `isReading` carries forward from the previous slot, so the failure to pin is a
  // junk bitmap silently reporting "nothing is reading" over a tray that is.
  const reading = parseReport(
    { print: { ams: { tray_reading_bits: '1', ams: [{ id: 0, info: '1', tray: [{ id: 0 }] }] } } },
    printer
  )
  assert.equal(reading?.ams?.[0]?.slots[0]?.isReading, true)

  const delta = parseReport(
    { print: { ams: { tray_reading_bits: 'not-hex' } } },
    printer,
    { ...makeOfflineStatus(printer), ams: reading?.ams ?? [] }
  )

  assert.equal(delta?.ams?.[0]?.slots[0]?.isReading, true)
})

test('a unit whose bit band is unknown is never emptied by the sweep', () => {
  // `GetTrayId` asserts and returns -1 for a DevAmsType it does not know; we return
  // null so the slot reads as "not stated" instead of "empty". Guessing a band for a
  // future unit family would wipe its loaded slots on the first report.
  const seeded = parseReport(
    { print: { ams: { ams: [{ id: 0, info: 'd', tray: [{ id: 0, tray_type: 'PLA', tray_uuid: 'DDDD0000000000000000000000000001' }] }] } } },
    printer
  )
  assert.equal(seeded?.ams?.[0]?.type, 'unknown')

  const swept = parseReport(
    { print: { ams: { tray_exist_bits: '0' } } },
    printer,
    { ...makeOfflineStatus(printer), ams: seeded?.ams ?? [] }
  )

  assert.equal(swept?.ams?.[0]?.slots[0]?.trayUuid, 'DDDD0000000000000000000000000001')
  assert.equal(swept?.ams?.[0]?.slots[0]?.filamentType, 'PLA')
})

test('parseReport reads the AMS chain firmware options and which one is running', () => {
  const delta = parseReport(
    {
      print: {
        upgrade_state: {
          mc_for_ams_firmware: {
            firmware: [
              { id: 0, name: 'AMS Lite', version: '00.00.06.15' },
              { id: 1, name: 'AMS', version: '00.00.07.02' }
            ],
            current_firmware_id: 1,
            current_run_firmware_id: 1,
            status: 'IDLE'
          }
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.amsFirmwareSwitch, {
    options: [
      { id: 0, name: 'AMS Lite', version: '00.00.06.15' },
      { id: 1, name: 'AMS', version: '00.00.07.02' }
    ],
    currentId: 1,
    runningId: 1,
    switching: false
  })
})

test('parseReport reports a mid-switch AMS chain, where selected and running differ', () => {
  const delta = parseReport(
    {
      print: {
        upgrade_state: {
          mc_for_ams_firmware: {
            firmware: [{ id: 0, name: 'AMS Lite', version: '1' }, { id: 1, name: 'AMS', version: '2' }],
            current_firmware_id: 0,
            current_run_firmware_id: 1,
            status: 'SWITCHING'
          }
        }
      }
    },
    printer
  )

  assert.equal(delta?.amsFirmwareSwitch?.switching, true)
  assert.equal(delta?.amsFirmwareSwitch?.currentId, 0)
  assert.equal(delta?.amsFirmwareSwitch?.runningId, 1)
})

test('parseReport drops a firmware entry with no id, because the id IS the command payload', () => {
  const delta = parseReport(
    {
      print: {
        upgrade_state: {
          mc_for_ams_firmware: {
            firmware: [{ name: 'Nameless' }, { id: 1, name: 'AMS', version: null }],
            current_firmware_id: 1,
            current_run_firmware_id: 1,
            status: 'IDLE'
          }
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.amsFirmwareSwitch?.options, [{ id: 1, name: 'AMS', version: null }])
})

test('an incremental frame leaves a known AMS firmware switch alone', () => {
  // The fleet case: no machine reports `mc_for_ams_firmware` today, so no delta key at all.
  const none = parseReport({ print: { aux: '0' } }, printer)
  assert.equal('amsFirmwareSwitch' in (none ?? {}), false)

  // And once one HAS been seen, a later delta that does not mention it must not wipe it. Most
  // frames are `push_status` deltas mentioning neither, and nothing in the report can positively
  // say the capability went away, so clearing here made the AMS Type row vanish on the next tick.
  const current = {
    ...makeOfflineStatus(printer),
    amsFirmwareSwitch: { options: [{ id: 1, name: 'AMS', version: null }], currentId: 1, runningId: 1, switching: false }
  }
  const delta = parseReport({ print: { aux: '0' } }, printer, current)
  assert.equal('amsFirmwareSwitch' in (delta ?? {}), false)
})

test('an empty firmware list parses as "cannot switch", not as absent', () => {
  // BambuStudio's capability test IS the list being empty, so this must survive as an empty array
  // rather than collapse to null: null means "no report", which is a different thing.
  const delta = parseReport(
    { print: { upgrade_state: { mc_for_ams_firmware: { firmware: [], status: 'IDLE' } } } },
    printer
  )
  assert.deepEqual(delta?.amsFirmwareSwitch?.options, [])
  assert.equal(delta?.amsFirmwareSwitch?.currentId, null)
})

test('parseReport reads the printer-reported pause schedule from print.p_list', () => {
  const delta = parseReport(
    {
      print: {
        p_list: {
          total: 2,
          list: [
            { p: 18, t: 240, i: 1, l: 20 },
            { p: 55, t: 120, i: 2, l: 60 }
          ]
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.pauseSchedule, {
    total: 2,
    points: [
      { index: 1, layer: 20, progressPercent: 18, remainingMinutes: 240 },
      { index: 2, layer: 60, progressPercent: 55, remainingMinutes: 120 }
    ],
    totalLayers: null,
    source: 'printer'
  })
})

test('parseReport leaves the pause schedule alone when the report omits p_list', () => {
  const delta = parseReport({ print: { mc_percent: 42 } }, printer)

  assert.equal('pauseSchedule' in (delta ?? {}), false)
})

test('parseReport ignores a p_list with no usable shape rather than half-applying it', () => {
  const malformed: unknown[] = [
    { total: 2, list: 'nope' },
    { list: [{ p: 18, t: 240, i: 1, l: 20 }] } // no total
  ]
  for (const p_list of malformed) {
    const delta = parseReport({ print: { p_list } }, printer)
    assert.equal('pauseSchedule' in (delta ?? {}), false)
  }
})

test('parseReport numbers pauses itself, so a 0-based p_list index still works', () => {
  // Whether the printer's `i` is 0- or 1-based cannot be established from BambuStudio's source.
  // Requiring 1-based would discard every frame on firmware that counts from zero, silently
  // disabling the preferred producer for the whole print.
  const delta = parseReport(
    {
      print: {
        p_list: {
          total: 2,
          list: [
            { p: 18, t: 240, i: 0, l: 20 },
            { p: 55, t: 120, i: 1, l: 60 }
          ]
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.pauseSchedule?.points.map((point) => point.index), [1, 2])
  assert.deepEqual(delta?.pauseSchedule?.points.map((point) => point.layer), [20, 60])
})

test('parseReport treats a negative pause time as unknown, not as due now', () => {
  // Studio filters these out before drawing (`StatusPanel.cpp:1809` requires `>= 0`), so firmware
  // does emit them. Clamping to 0 would make the UI quote a duration nobody computed.
  const delta = parseReport(
    { print: { p_list: { total: 1, list: [{ p: 40, t: -1, i: 1, l: 60 }] } } },
    printer
  )

  assert.equal(delta?.pauseSchedule?.points[0]?.remainingMinutes, null)
  assert.equal(delta?.pauseSchedule?.points[0]?.progressPercent, 40)
})

test('parseReport drops only the entries it cannot place, keeping the rest of the list', () => {
  const delta = parseReport(
    {
      print: {
        p_list: {
          total: 3,
          list: [
            { p: 18, t: 240, i: 1, l: 20 },
            { p: 55, t: 120, i: 2 }, // no layer: cannot be placed
            { p: 88, t: 30, i: 3, l: 140 }
          ]
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.pauseSchedule?.points.map((point) => point.layer), [20, 140])
  assert.deepEqual(delta?.pauseSchedule?.points.map((point) => point.index), [1, 3])
  // The printer's own count of the whole plate is preserved, so "of 3" stays honest.
  assert.equal(delta?.pauseSchedule?.total, 3)
})

test('parseReport caps p_list at the wire limit so a status frame stays parseable', () => {
  // An over-long schedule fails `wsEventSchema` in the browser and the WHOLE status frame is
  // dropped, freezing temps, progress and AMS for as long as that print runs.
  const list = Array.from({ length: 80 }, (_, index) => ({
    p: Math.min(100, index),
    t: 300 - index,
    i: index + 1,
    l: index + 1
  }))
  const delta = parseReport({ print: { p_list: { total: 80, list } } }, printer)

  assert.equal(delta?.pauseSchedule?.points.length, 64)
  assert.equal(printerStatusSchema.shape.pauseSchedule.safeParse(delta?.pauseSchedule).success, true)
})

test('parseReport drops a stale pause schedule when the printer moves to another task', () => {
  const current = {
    ...makeOfflineStatus(printer),
    taskId: 'task-1',
    pauseSchedule: {
      total: 1,
      points: [{ index: 1, layer: 20, progressPercent: 18, remainingMinutes: 240 }],
      totalLayers: null,
      source: 'printer' as const
    }
  }

  // A new task with no p_list of its own: keeping the old one would promise a pause the new print
  // does not have.
  const changed = parseReport({ print: { task_id: 'task-2' } }, printer, current)
  assert.equal(changed?.pauseSchedule, null)

  // The same task reporting nothing new must not clear it.
  const unchanged = parseReport({ print: { task_id: 'task-1', mc_percent: 30 } }, printer, current)
  assert.equal('pauseSchedule' in (unchanged ?? {}), false)
})

test('parseReport numbers a trimmed p_list against the printer total, not its position', () => {
  // BambuStudio's `getPassedCount` (minimum `i`, documented as "how many pause points precede the
  // next pending pause") only means anything if consumed pauses drop out of the list. Numbering by
  // position would then call the LAST pause of three "pause 1 of 3".
  const delta = parseReport(
    { print: { p_list: { total: 3, list: [{ p: 88, t: 30, i: 2, l: 140 }] } } },
    printer
  )

  assert.equal(delta?.pauseSchedule?.points[0]?.index, 3)
  assert.equal(delta?.pauseSchedule?.total, 3)
})

test('parseReport numbers a complete p_list from one', () => {
  const delta = parseReport(
    {
      print: {
        p_list: {
          total: 2,
          list: [{ p: 18, t: 240, i: 0, l: 20 }, { p: 55, t: 120, i: 1, l: 60 }]
        }
      }
    },
    printer
  )

  assert.deepEqual(delta?.pauseSchedule?.points.map((point) => point.index), [1, 2])
})

test('parseReport drops a stale pause schedule when any print identity changes', () => {
  const base = {
    ...makeOfflineStatus(printer),
    taskId: 'task-1',
    jobId: 'job-1',
    gcodeFile: 'Metadata/plate_1.gcode',
    jobName: 'Widget',
    pauseSchedule: {
      total: 1,
      points: [{ index: 1, layer: 20, progressPercent: 18, remainingMinutes: 240 }],
      totalLayers: null,
      source: 'printer' as const
    }
  }

  // An SD-card or LAN start can report a constant or empty task id, so the task alone is not
  // enough to notice that a different file is running.
  for (const print of [
    { task_id: 'task-2' },
    { job_id: 'job-2' },
    { gcode_file: 'Metadata/plate_4.gcode' },
    { subtask_name: 'Other thing' }
  ]) {
    assert.equal(parseReport({ print }, printer, base)?.pauseSchedule, null, JSON.stringify(print))
  }

  // Re-reporting the SAME identity must not clear it.
  const unchanged = parseReport(
    { print: { task_id: 'task-1', gcode_file: 'Metadata/plate_1.gcode', mc_percent: 30 } },
    printer,
    base
  )
  assert.equal('pauseSchedule' in (unchanged ?? {}), false)
})

/**
 * An H3C report built from BambuStudio 2.9's parsers (`DevNozzleSystemParser::ParseV2_0`,
 * `DevNozzleRack::ParseRackInfoV1_0`, `DevFilaSystem`), NOT captured from a printer.
 */
const h3cReport = {
  print: {
    device: {
      // info2: bits 1-4 hold the rack type, 1 = the H3C's.
      holder: { stat: 4, pos: 1, info: 1, info2: 1 << 1 },
      nozzle: {
        exist: (1 << 0) | (1 << 0x12),
        info: [
          { id: 0, addr_id: 0, type: 'HS01-0.4', wear: 0 },
          { id: 0x12, addr_id: 2, diameter: 0.6, type: 'HT00' },
          { id: 0x13, addr_id: 3, diameter: 0, type: 'N/A' }
        ]
      },
      // snow: unit 32 (AMS-3H), slot 7.
      extruder: { info: [{ id: 0, hnow: 0, temp: 220, snow: (32 << 8) | 7 }] }
    },
    ams: {
      // Occupancy bits for the AMS-3H start at 28, past a 32-bit integer for its last slots.
      tray_exist_bits: ((1n << 28n) | (1n << 35n)).toString(16),
      ams: [{
        id: 32,
        // Type 6, with an extruder nibble of 0xE: "the only extruder" here, not a Track Switch.
        info: 'e06',
        // The unit reports no climate of its own; zone 1 is the two-slot zone that dries.
        zone_info: [
          { zone_id: 0, zone_slots: [0, 1, 2, 3, 4, 5, 6], temp: '26.0', humidity: '3', humidity_raw: '34' },
          {
            zone_id: 1, zone_slots: ['7', '8'], temp: '61.5', humidity_raw: '12', dry_time: 95, info: '400020',
            dry_setting: { dry_filament: 'PETG', dry_temperature: 65, dry_duration: 12 }, dry_sf_reason: [6]
          }
        ],
        tray: [{ id: 0, tray_type: 'PLA' }, { id: 7, tray_type: 'PETG' }, { id: 8, tray_type: '' }]
      }]
    },
    vir_slot: [{ id: '255', tray_type: 'TPU' }, { id: '254' }, { id: '247', tray_type: 'PC' }]
  }
}

test('parseReport reads a direct-feed rack, its hotends and its built-in AMS', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const delta = parseReport(h3cReport, h3c)

  const rack = delta?.nozzleRack
  assert.equal(rack?.layout, 'direct')
  assert.equal(rack?.status, 'waitHotendHeating')
  assert.equal(rack?.position, 'unknown', 'a one-row rack has no A/B position')
  assert.deepEqual(rack?.nozzles.map(({ address, onRack, present, diameter, flow }) => ({ address, onRack, present, diameter, flow })), [
    { address: 0, onRack: false, present: true, diameter: '0.4', flow: 'standard' },
    { address: 2, onRack: true, present: true, diameter: '0.6', flow: 'tpu-285' },
    { address: 3, onRack: true, present: false, diameter: null, flow: null }
  ])

  const unit = delta?.ams?.find((entry) => entry.unitId === 32)
  assert.equal(unit?.type, 'ams-3h')
  assert.equal(unit?.supportDrying, true)
  assert.deepEqual(unit?.slots.map((slot) => [slot.slot, slot.occupied, slot.active]), [[0, true, false], [7, true, true], [8, false, false]])
  assert.equal(unit?.switchInput, null, 'not behind a Filament Track Switch')
  assert.equal(unit?.nozzleId, null, 'a file names a hotend here, so the unit gets no nozzle binding')

  // One extruder: every spool feeds it, and 254 is hotend 2's spool rather than a left nozzle's.
  assert.deepEqual(delta?.externalSpools?.map((spool) => [spool.amsId, spool.nozzleId, spool.filamentType]), [
    [255, 0, 'TPU'], [254, 0, null], [247, 0, 'PC']
  ])
  assert.equal(delta?.nozzles?.length, 1)
  assert.doesNotThrow(() => printerStatusSchema.parse({ ...makeOfflineStatus(h3c), ...delta }))
})

test('parseReport never files an unplaceable external spool under the main one', () => {
  const current = { ...makeOfflineStatus(printer), ...parseReport({ print: { vir_slot: [{ id: '255', tray_type: 'PLA' }] } }, printer) }
  const delta = parseReport({ print: { vir_slot: [{ id: '240', tray_type: 'ABS' }] } }, printer, current)
  assert.deepEqual((delta?.externalSpools ?? current.externalSpools)?.map((spool) => spool.filamentType), ['PLA'])
})

test('parseReport reads backup spool chains and whether they can be changed by hand', () => {
  const settings = parseReport({
    print: {
      fun2: '6000000', // bits 25 (reports chains) and 26 (allows editing)
      RefillInfo: [
        { chain_fila: 'GFA00', tag: 'g1', spool: [{ pos: 0x2000, ext: 0 }, { pos: 0x2003, ext: 1 }, { pos: 'x' }] },
        { spool: [{ pos: 0xfe00 }] }
      ]
    }
  }, { ...printer, model: 'H3C' })?.amsSettings
  assert.equal(settings?.canChooseBackups, true)
  assert.deepEqual(settings?.backupGroups, [
    { id: 'g1', slots: [{ amsId: 32, slotId: 0, manual: false }, { amsId: 32, slotId: 3, manual: true }] },
    { slots: [{ amsId: 254, slotId: 0 }] }
  ])

  const older = parseReport({ print: { fun2: '2000000', cfg: '40000' } }, printer)?.amsSettings
  assert.equal(older?.canChooseBackups, false, 'reports chains but does not let the user change them')
  assert.equal('backupGroups' in (older ?? {}), false)
})

test('an AMS-3H dries by zone: the two-slot zone is the cycle, the rest is the unit\'s climate', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const unit = parseReport(h3cReport, h3c)?.ams?.find((entry) => entry.unitId === 32)

  assert.equal(unit?.dryingZoneId, 1)
  assert.deepEqual(unit?.dryingSlots, [7, 8])
  assert.deepEqual(unit?.dryingChamber, { temperature: 61.5, humidityPercent: 12 })
  // The unit card shows the zone that is not heated, never the dryer's own chamber.
  assert.equal(unit?.temperature, 26)
  assert.equal(unit?.humidityPercent, 34)
  // Zone info bits 4-7 = 2 (drying), 22-23 = 1 (heating).
  assert.equal(unit?.dryingActive, true)
  assert.equal(unit?.dryingPhase, 'drying')
  assert.equal(unit?.dryTimeRemainingMinutes, 95)
  assert.deepEqual([unit?.dryFilament, unit?.dryTemperature, unit?.dryDurationHours], ['PETG', 65, 12])
  assert.deepEqual(unit?.dryingBlockedReasons, ['dryingInProgress'])
})

test('a rack AMS with no dryable zone offers no drying, and a later report can take it away', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const bare = parseReport({ print: { ams: { ams: [{ id: 32, info: '6', tray: [] }] } } }, h3c)
  assert.equal(bare?.ams?.[0]?.supportDrying, false)

  const current = { ...makeOfflineStatus(h3c), ...parseReport(h3cReport, h3c) }
  // A report that does not restate the zones keeps them, and the cycle they reported.
  const kept = parseReport({ print: { ams: { ams: [{ id: 32, info: 'e06', temp: '27.0' }] } } }, h3c, current)?.ams?.[0]
  assert.equal(kept?.supportDrying, true)
  assert.equal(kept?.dryingZoneId, 1)
  assert.equal(kept?.dryingActive, true)
  assert.equal(kept?.temperature, 27)

  const gone = parseReport({
    print: { ams: { ams: [{ id: 32, zone_info: [{ zone_id: 0, zone_slots: [0, 1, 2, 3, 4, 5, 6, 7, 8] }] }] } }
  }, h3c, current)?.ams?.[0]
  assert.equal(gone?.supportDrying, false)
  assert.equal(gone?.dryingZoneId, undefined)
  assert.equal(gone?.dryingSlots, undefined)
})

test('a zone entry that leaves its slots out updates the zone, and never ends its drying', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const current = { ...makeOfflineStatus(h3c), ...parseReport(h3cReport, h3c) }
  const after = (zone_info: unknown) =>
    parseReport({ print: { ams: { ams: [{ id: 32, zone_info }] } } }, h3c, current)?.ams?.[0]

  const heated = after([{ zone_id: 1, temp: '62.0', dry_time: 94 }])
  assert.deepEqual([heated?.supportDrying, heated?.dryingZoneId, heated?.dryingSlots], [true, 1, [7, 8]])
  assert.deepEqual(heated?.dryingChamber, { temperature: 62, humidityPercent: 12 })
  assert.equal(heated?.dryTimeRemainingMinutes, 94)
  assert.deepEqual(heated?.dryingBlockedReasons, ['dryingInProgress'])
  assert.equal(heated?.temperature, 26, 'the heated chamber is not the unit\'s climate')

  const ambient = after([{ zone_id: 0, temp: '28.0' }])
  assert.deepEqual([ambient?.supportDrying, ambient?.dryingActive, ambient?.temperature], [true, true, 28])
})

test('an H3C has its rack from the first report, even one that only lists the mounted hotend', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const rack = parseReport({ print: { device: { nozzle: { exist: 1, info: [{ id: 0, addr_id: 0, type: 'HS00-0.4' }] } } } }, h3c)?.nozzleRack
  assert.deepEqual([rack?.layout, rack?.status, rack?.nozzles.length], ['direct', 'unknown', 1])
})

test('a rack report without a status keeps the one it had, so a moving rack is not forgotten', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const holder = (value: Record<string, unknown>, current: PrinterStatus) =>
    ({ ...current, ...parseReport({ print: { device: { holder: value } } }, h3c, current) })
  const moving = holder({ stat: 9 }, makeOfflineStatus(h3c))
  assert.notEqual(moving.nozzleRack?.status, 'unknown')
  assert.equal(holder({ pos: 1 }, moving).nozzleRack?.status, moving.nozzleRack?.status)
  assert.equal(holder({ stat: 0 }, moving).nozzleRack?.status, 'idle')
})

test('the single external spool is the main one whatever id it carries', () => {
  for (const id of ['254', '0', 65024, 255, undefined]) {
    const spools = parseReport({ print: { vt_tray: { ...(id === undefined ? {} : { id }), tray_type: 'PLA' } } }, printer)?.externalSpools
    assert.equal(spools?.find((spool) => spool.amsId === 255)?.filamentType, 'PLA', String(id))
  }
})

test('an AMS 2 Pro or AMS HT without zones reads exactly as before, plus any refusal it reports', () => {
  const delta = parseReport({
    print: { ams: { ams: [{ id: 128, info: '2004', temp: '31.5', humidity_raw: '22', dry_time: 0, dry_sf_reason: [2, 99] }] } }
  }, printer)
  const unit = delta?.ams?.[0]
  assert.equal(unit?.type, 'ams-ht')
  assert.equal(unit?.supportDrying, true)
  assert.equal(unit?.temperature, 31.5)
  assert.equal(unit?.humidityPercent, 22)
  assert.equal(unit?.dryingZoneId, undefined)
  assert.equal(unit?.dryingSlots, undefined)
  assert.deepEqual(unit?.dryingBlockedReasons, ['amsBusy', 'busy'], 'an unknown code reads as busy')
})

const p3cAms = { ams: [{ id: 33, info: '7', temp: '24.0', humidity_raw: '40', tray: [{ id: 1, tray_type: 'PLA' }] }] }

test('the P3C drying module is read onto the AMS-3P it dries', () => {
  const p3c: Printer = { ...printer, model: 'P3C' }
  const delta = parseReport({
    print: {
      ams: p3cAms,
      device: {
        // state: adapter connected (bits 0-1 = 1), drying (bits 2-5 = 2), heating (bits 7-8 = 1).
        ht: { temp_cur: '58.5', temp_tar: 60, humidity_level: 4, humidity_raw: '18', total_time: 720, remain_time: '655', state: 1 | (2 << 2) | (1 << 7), filament: 'PLA', forbid_reason: [] }
      }
    }
  }, p3c)
  const unit = delta?.ams?.find((entry) => entry.unitId === 33)

  assert.equal(unit?.supportDrying, true)
  assert.deepEqual(unit?.dryingSlots, [1, 3])
  assert.deepEqual(unit?.dryingModule, { powerConnected: true, targetTemperature: 60 })
  assert.deepEqual(unit?.dryingChamber, { temperature: 58.5, humidityPercent: 18 })
  assert.equal(unit?.dryingActive, true)
  assert.equal(unit?.dryTimeRemainingMinutes, 655)
  assert.deepEqual([unit?.dryFilament, unit?.dryTemperature, unit?.dryDurationHours], ['PLA', 60, 12])
  // The AMS-3P's own reading stays the unit's.
  assert.equal(unit?.temperature, 24)
  assert.equal(unit?.humidityPercent, 40)
  assert.doesNotThrow(() => printerStatusSchema.parse({ ...makeOfflineStatus(p3c), ...delta }))
})

test('the drying module survives reports that do not mention it, and reports an unplugged adapter', () => {
  const p3c: Printer = { ...printer, model: 'P3C' }
  const current = {
    ...makeOfflineStatus(p3c),
    ...parseReport({ print: { ams: p3cAms, device: { ht: { state: 0, forbid_reason: [8] } } } }, p3c)
  }
  const idle = current.ams.find((entry) => entry.unitId === 33)
  assert.equal(idle?.dryingModule?.powerConnected, false)
  assert.equal(idle?.dryingActive, false)
  assert.deepEqual(idle?.dryingBlockedReasons, ['powerNotConnected'])

  // An AMS-only report rebuilds the unit; the module must not be lost with it, nor its cycle and
  // refusals replaced by what the AMS says about itself (info bits 4-7 = 2 would read as drying).
  const amsOnly = { ams: [{ ...p3cAms.ams[0], info: '27', dry_time: 30, dry_sf_reason: [2], zone_info: [] }] }
  const afterAms = parseReport({ print: { ams: amsOnly } }, p3c, current)?.ams?.find((entry) => entry.unitId === 33)
  assert.equal(afterAms?.supportDrying, true)
  assert.deepEqual(afterAms?.dryingSlots, [1, 3])
  assert.equal(afterAms?.dryingActive, false)
  assert.equal(afterAms?.dryTimeRemainingMinutes, null)
  assert.deepEqual(afterAms?.dryingBlockedReasons, ['powerNotConnected'])

  // A partial device report without `ht` is no news: the AMS list is not even rewritten.
  assert.equal(parseReport({ print: { device: { extruder: { info: [] } } } }, p3c, current)?.ams, undefined)

  // A later report of one field updates that field and keeps the rest.
  const heating = parseReport({ print: { device: { ht: { temp_cur: 50 } } } }, p3c, current)?.ams?.find((entry) => entry.unitId === 33)
  assert.equal(heating?.dryingChamber?.temperature, 50)
  assert.equal(heating?.dryingModule?.powerConnected, false)
})

test('a bare AMS-3P, and any other model reporting `ht`, gets no drying', () => {
  const p3c: Printer = { ...printer, model: 'P3C' }
  assert.equal(parseReport({ print: { ams: p3cAms } }, p3c)?.ams?.[0]?.supportDrying, false)
  const h2d: Printer = { ...printer, model: 'H2D' }
  const other = parseReport({ print: { ams: p3cAms, device: { ht: { state: 1 } } } }, h2d)
  assert.equal(other?.ams?.[0]?.dryingModule, undefined)
})

test('step 15 is a batch pull-back on a direct-feed rack and keeps its old name elsewhere', () => {
  const report = { print: { ams: { cfs: [4, 15, 16, 17, 18] }, device: { extruder: { info: [{ id: 0, stat: 15 }] } } } }
  const h3c: Printer = { ...printer, model: 'H3C' }
  assert.deepEqual(parseReport(report, h3c)?.filamentChange, {
    currentStepIndex: 1,
    currentStepLabel: 'Batch pull back the filaments',
    steps: ['Pull back current filament', 'Batch pull back the filaments', 'Nest hotend', 'Purge filament', 'Purge residual filament']
  })
  assert.equal(parseReport(report, printer)?.filamentChange?.currentStepLabel, 'Confirm extruded')
})

test('a change of several slots names them, the one under way and that one\'s steps', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const slot3 = (32 << 8) | 2
  const slot5 = (32 << 8) | 4
  const load = {
    print: {
      ams: { cfs: [2, 5, 7], csl: [slot3, slot5], cfs_m: [[2, 5, 7], [10, 2, 5, 7]], stat: 0 },
      mc_task: { id: 1, step: 2 }, device: { extruder: { info: [{ id: 0, stat: 5 }] } }
    }
  }
  const first = parseReport(load, h3c)?.filamentChange
  assert.deepEqual(first?.slots, [{ amsId: 32, slotId: 2 }, { amsId: 32, slotId: 4 }])
  assert.deepEqual([first?.direction, first?.currentSlotIndex, first?.currentStepIndex, first?.failed], ['load', 0, 1, undefined])

  // A report that only moves on to the next slot keeps the list and takes that slot's steps.
  const next = parseReport({ print: { mc_task: { id: 1, step: (1 << 8) | 2 } } }, h3c, { ...makeOfflineStatus(h3c), filamentChange: first! })?.filamentChange
  assert.deepEqual([next?.currentSlotIndex, next?.currentStepIndex, next?.steps[0]], [1, 2, 'Switch hotend'])

  const stuck = parseReport({ print: { ...load.print, ams: { ...load.print.ams, stat: 1 } } }, h3c)?.filamentChange
  assert.equal(stuck?.failed, true)
  const over = parseReport({ print: { ams: { cfs: [] }, device: { extruder: { info: [{ id: 0, stat: 0 }] } } } }, h3c, { ...makeOfflineStatus(h3c), filamentChange: first! })?.filamentChange
  assert.deepEqual(over, { currentStepIndex: null, currentStepLabel: null, steps: [] })
})

test('an unload names its slots by the code that asked for it', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const change = (csl: number[]) => parseReport({ print: { ams: { cfs: [4, 15], csl }, device: { extruder: { info: [{ id: 0, stat: 4 }] } } } }, h3c)?.filamentChange
  // Slot 3 of the built-in AMS is 255 - 2, and the last one waits for a pull by hand while it says "pull back".
  const one = change([(32 << 8) | 253])
  assert.deepEqual([one?.slots, one?.direction, one?.currentStepLabel], [[{ amsId: 32, slotId: 2 }], 'unload', 'Batch pull back the filaments'])
  assert.deepEqual(change([(253 << 8) | 255])?.slots, [{ amsId: 253, slotId: 0 }], 'an external spool')
  assert.equal(change([(0 << 8) | 255])?.slots, undefined, 'an attached AMS with nothing known to be loaded')
})

test('an extruder nibble of 0xE means the only extruder for every AMS on a direct-feed rack', () => {
  // An AMS 2 Pro attached beside the rack: type 3, nibble 0xE, bits 24-27 = 1.
  const attached = { print: { ams: { ams: [{ id: 0, info: '01000e03', tray: [{ id: 0 }] }] } } }
  const h3c: Printer = { ...printer, model: 'H3C' }
  assert.equal(parseReport(attached, h3c)?.ams?.[0]?.switchInput, null)
  assert.equal(parseReport(attached, printer)?.ams?.[0]?.switchInput, 'A', 'unchanged on every other printer')
  // A switch that is known to be fitted is believed, as BambuStudio checks it first.
  const withSwitch = { print: { aux: '20000000', ams: attached.print.ams } }
  assert.equal(parseReport(withSwitch, h3c)?.ams?.[0]?.switchInput, 'A')
  // The built-in unit types say it themselves, whatever the model is recorded as.
  const builtIn = { print: { ams: { ams: [{ id: 32, info: '01000e06', tray: [] }] } } }
  assert.equal(parseReport(builtIn, printer)?.ams?.[0]?.switchInput, null)
})

test('a direct-feed rack never binds an AMS to a nozzle from the job\'s filament mapping', () => {
  // `print.mapping` lists each filament's slot there; read as an extruder route it names nozzle 1.
  const report = { print: { mapping: [0xffff, 0x0101], ams: { ams: [{ id: 0, info: 'e03', tray: [] }] } } }
  const h3c: Printer = { ...printer, model: 'H3C' }
  assert.equal(parseReport(report, h3c)?.ams?.[0]?.nozzleId, null)
})

test('open-door slow-down and camera-free air printing detection come from their own bits', () => {
  // cfg bits 20-21 = 3 (slow down), bit 41 on; fun bit 12 (door detection); fun2 bits 27 and 32.
  const cfg = ((3n << 20n) | (1n << 41n)).toString(16)
  const fun2 = ((1n << 27n) | (1n << 32n)).toString(16)
  const options = parseReport({ print: { cfg, fun: (1n << 12n).toString(16), fun2 } }, printer)?.printOptions
  assert.deepEqual(options?.openDoorDetection, { supported: true, current: 'slow', slowDownSupported: true })
  assert.deepEqual(options?.sensorAirPrintingDetection, { supported: true, enabled: true })

  // Firmware with a shorter fun2 reports neither, and a printer set to slow down still reads so.
  const older = parseReport({ print: { cfg, fun: (1n << 12n).toString(16), fun2: '10' } }, printer)?.printOptions
  assert.equal(older?.openDoorDetection.slowDownSupported, false)
  assert.equal(older?.openDoorDetection.current, 'slow')
  assert.equal(older?.sensorAirPrintingDetection.supported, false)
})

test('a unit whose only zone dries, and reports no climate of its own, shows that zone\'s', () => {
  const delta = parseReport({
    print: { ams: { ams: [{ id: 32, info: '6', zone_info: [{ zone_id: 0, zone_slots: [0, 1], temp: '30.0', humidity_raw: '25' }] }] } }
  }, { ...printer, model: 'H3C' })
  assert.equal(delta?.ams?.[0]?.temperature, 30)
  assert.equal(delta?.ams?.[0]?.humidityPercent, 25)
})

test('parseReport reads what each racked hotend says about itself', () => {
  const h3c: Printer = { ...printer, model: 'H3C' }
  const delta = parseReport({
    print: {
      device: {
        holder: { stat: 0, job: 0, info2: 1 << 1 },
        nozzle: {
          exist: (1 << 0) | (1 << 0x12),
          // Tool electronics answer at positions 0 and 2; position 3 is detached.
          hc: (1 << 0) | (1 << 2),
          // Bits 4-7: one hotend is still being read.
          state: 1 << 4,
          info: [
            // stat: reliable, normal, filament at the inlet (bit 5), engaged (2 in bits 6-8).
            { id: 0, addr_id: 0, type: 'HS01-0.4', stat: (1 << 5) | (2 << 6), snow: (32 << 8) | 0, p_t: 5400, c_t: 12, sn: 'SN-1', fila_id: 'GFA00' },
            // stat: not reliable (bit 0), unknown type (2 in bits 1-2), suspect feed (1 in bits 6-8); AMS 0 attached.
            { id: 0x12, addr_id: 2, diameter: 0.6, type: 'HH01', stat: 1 | (2 << 1) | (1 << 6), snow: 0xff, bind_ams: [0] },
            { id: 0x13, addr_id: 3, diameter: 0, type: 'N/A' }
          ]
        }
      }
    }
  }, h3c)

  const [mounted, parked, empty] = delta?.nozzleRack?.nozzles ?? []
  assert.equal(delta?.nozzleRack?.readingCount, 1)
  assert.equal(delta?.nozzleRack?.job, 0)
  assert.deepEqual(
    { ...mounted, nozzleId: undefined, onRack: undefined, address: undefined, present: undefined, diameter: undefined, typeCode: undefined, material: undefined, flow: undefined, wear: undefined, loadedFilamentColor: undefined },
    {
      nozzleId: undefined, onRack: undefined, address: undefined, present: undefined, diameter: undefined, typeCode: undefined, material: undefined, flow: undefined, wear: undefined, loadedFilamentColor: undefined,
      tool: 'nozzle', presenceReported: true, toolConnected: true, health: 'normal', infoReliable: true, filamentAtInlet: true, filamentEngagement: 'engaged',
      feedingSlot: { amsId: 32, slotId: 0 }, boundAmsIds: [], printSeconds: 5400, switchCount: 12, serialNumber: 'SN-1', loadedFilamentId: 'GFA00'
    }
  )
  assert.equal(parked?.health, 'unknown')
  assert.equal(parked?.infoReliable, false)
  assert.equal(parked?.filamentEngagement, 'suspect')
  assert.equal(parked?.feedingSlot, null, 'a low byte of 0xff means nothing is feeding')
  assert.deepEqual(parked?.boundAmsIds, [0])

  // A hotend that sends no `stat` is not reported healthy, and a detached one is not connected.
  assert.equal(empty?.health, null)
  assert.equal(empty?.filamentAtInlet, null)
  assert.equal(empty?.toolConnected, false)
  assert.equal(empty?.present, false)

  // Without `exist`, `hc` or `state`, presence and connection are unknown rather than assumed.
  const bare = parseReport({ print: { device: { holder: { stat: 0, info2: 1 << 1 }, nozzle: { info: [{ id: 0x11, addr_id: 1, type: 'HS01-0.4' }] } } } }, h3c)
  assert.equal(bare?.nozzleRack?.nozzles[0]?.presenceReported, false)
  assert.equal(bare?.nozzleRack?.nozzles[0]?.toolConnected, null)
  assert.equal(bare?.nozzleRack?.readingCount, 0, 'hotends described without a reading have none under way, as in Studio')
  // A count under way survives a partial report, and the holder alone says nothing about the hotends.
  const reading = { ...makeOfflineStatus(h3c), nozzleRack: { ...bare!.nozzleRack!, readingCount: 2 } }
  assert.equal(parseReport({ print: { device: { nozzle: { exist: 1 << 0 } } } }, h3c, reading)?.nozzleRack?.readingCount, 2)
  const holderOnly = parseReport({ print: { device: { holder: { stat: 0 } } } }, h3c)
  assert.notEqual(holderOnly?.nozzleRack?.readingCount, 0)

  // Which hotend is being read (bits 8-11 of the state) and the steps of a change (`holder.step`).
  const active = parseReport({ print: { device: { nozzle: { state: (3 << 8) | (9 << 4) }, holder: { stat: 9, job: 1, step: [2, 9, 10, 99] } } } }, h3c, reading)
  assert.deepEqual([active?.nozzleRack?.readingIndex, active?.nozzleRack?.readingCount], [3, 9])
  assert.deepEqual(active?.nozzleRack?.steps, ['toolheadCentre', 'pickHotend', 'lockHotend', 'unknown'])
  const ended = parseReport({ print: { device: { holder: { stat: 0 } } } }, h3c, { ...reading, nozzleRack: active!.nozzleRack! })
  assert.deepEqual(ended?.nozzleRack?.steps, [], 'a rack report without steps ends the list')
  assert.equal(bare?.nozzleRack?.job, 0, 'a holder that states its status without a job has none, as in Studio')

  // A later report with the bitmaps but no hotend list still says which hotends are there.
  const full = { ...makeOfflineStatus(h3c), nozzleRack: delta!.nozzleRack! }
  const gone = parseReport({ print: { device: { nozzle: { exist: 1 << 0, hc: 1 << 0 } } } }, h3c, full)
  const [stillMounted, removed] = gone?.nozzleRack?.nozzles ?? []
  assert.equal(gone?.nozzleRack?.nozzles.length, 3, 'the list itself is kept')
  assert.equal(stillMounted?.present, true)
  assert.deepEqual([removed?.present, removed?.toolConnected], [false, false])
  // A report with neither bitmap nor list changes no hotend.
  const untouched = parseReport({ print: { device: { nozzle: { state: 0 } } } }, h3c, full)
  assert.deepEqual(untouched?.nozzleRack?.nozzles, full.nozzleRack.nozzles)
})

test('parseReport reads whether the firmware can stop a spool change, and a spool\'s own weight', () => {
  assert.equal(parseReport({ print: { flag3: 1 << 13 } }, printer)?.filamentChangeAbortSupported, true)
  assert.equal(parseReport({ print: { flag3: 1 << 16 } }, printer)?.filamentChangeAbortSupported, false)
  assert.equal('filamentChangeAbortSupported' in (parseReport({ print: { nozzle_temper: 20 } }, printer) ?? {}), false)

  const weighed = parseReport({ print: { ams: { ams: [{ id: 0, tray: [
    { id: 0, tray_type: 'PLA', tray_weight: '250' }, { id: 1, tray_type: 'PLA', tray_weight: '0' }, { id: 2, tray_type: 'PLA' }
  ] }] } } }, printer)
  assert.deepEqual(weighed?.ams?.[0]?.slots.map((slot) => slot.totalWeightGrams), [250, null, undefined])
})

test('a rack hotend is offered only its own pressure-advance profiles', () => {
  const row = (cali_idx: number, fields: Record<string, unknown>) => ({ cali_idx, filament_id: 'GFA00', setting_id: '', name: `P${cali_idx}`, k_value: '0.02', ...fields })
  const reply = { filaments: [
    row(1, { nozzle_pos: 18, nozzle_sn: 'SN2', nozzle_id: 'HH01-0.6', nozzle_diameter: '0.6' }),
    row(2, { nozzle_pos: 20, nozzle_sn: 'SN4', nozzle_id: 'HH01-0.6', nozzle_diameter: '0.6' }),
    row(3, { nozzle_pos: 18, nozzle_sn: 'SN9' }),
    row(4, { nozzle_pos: 18, nozzle_id: 'HS01-0.6' }),
    row(5, { nozzle_pos: 18, nozzle_diameter: '0.4' }),
    row(6, { nozzle_pos: 0 }),
    row(7, {})
  ] }
  const offered = (mounted: boolean, nozzle_sn = 'SN2') => parsePressureAdvanceProfiles(reply, {
    diameter: '0.6', extruderId: null, flow: 'high', hotend: { position: { nozzle_pos: 18, nozzle_sn }, mounted }
  }).map((profile) => profile.caliIdx)
  assert.deepEqual(offered(false), [1, 7])
  // A position of 0 is the toolhead, so it is this hotend only while this hotend is mounted.
  assert.deepEqual(offered(true), [1, 6, 7])
  // A hotend that reports no serial is told apart by the rest.
  assert.deepEqual(offered(false, ''), [1, 3, 7])
})

test('an older printer lists the profiles of the nozzle\'s flow and size, however they were filed', () => {
  const row = (cali_idx: number, fields: Record<string, unknown>) => ({ cali_idx, filament_id: 'GFA00', setting_id: '', name: `P${cali_idx}`, k_value: '0.02', ...fields })
  const reply = { nozzle_diameter: '0.4', filaments: [
    row(1, { nozzle_id: 'HH00-0.4', nozzle_diameter: '0.4' }),
    // Filed by PrintStream under the nozzle's exact type before it named nozzles as Bambu Studio does.
    row(2, { nozzle_id: 'HH01-0.4', nozzle_diameter: '0.4' }),
    row(3, { nozzle_id: 'HARDENED_STEEL-0.4', nozzle_diameter: '0.4' }),
    row(4, { nozzle_id: 'STAINLESS_STEEL-0.4', nozzle_diameter: '0.4' }),
    row(5, { nozzle_id: 'HS00-0.4', nozzle_diameter: '0.4' }),
    row(6, { nozzle_id: 'HS00-0.6', nozzle_diameter: '0.6' }),
    row(7, {})
  ] }
  const listed = (flow: 'standard' | 'high' | null) => parsePressureAdvanceProfiles(reply, { diameter: '0.4', extruderId: null, flow, hotend: null }).map((profile) => profile.caliIdx)
  assert.deepEqual(listed('standard'), [3, 4, 5, 7])
  assert.deepEqual(listed('high'), [1, 2, 4, 7])
  // A P1 that reports stainless steel says nothing about flow, so nothing is hidden for it.
  assert.deepEqual(listed(null), [1, 2, 3, 4, 5, 7])

  const sides = { filaments: [row(1, { extruder_id: 0 }), row(2, { extruder_id: 1 }), row(3, {})] }
  const onSide = (extruderId: number | null) => parsePressureAdvanceProfiles(sides, { diameter: '0.4', extruderId, flow: null, hotend: null }).map((profile) => profile.caliIdx)
  assert.deepEqual(onSide(1), [2, 3])
  assert.deepEqual(onSide(null), [1, 2, 3], 'one extruder, whatever number the printer gives it')
})

test('a rack says which positions are docking-calibrated, and an H2C is not asked', () => {
  const parse = (holder: Record<string, unknown>, model: 'H3C' | 'H2C' = 'H3C', current?: PrinterStatus) =>
    parseReport({ print: { device: { holder } } }, { ...printer, model }, current)?.nozzleRack
  assert.deepEqual(parse({ stat: 0, info2: 1 << 1 })?.dockingCalibratedPositions, [])
  assert.deepEqual(parse({ stat: 0, info2: (1 << 1) | (1 << 5) | (1 << 13) })?.dockingCalibratedPositions, [0, 8])
  assert.equal(parse({ stat: 0 })?.dockingCalibratedPositions, null)
  const known = { ...makeOfflineStatus({ ...printer, model: 'H3C' }), nozzleRack: parse({ stat: 0, info2: 1 << 1 }) } as PrinterStatus
  assert.deepEqual(parse({ stat: 0 }, 'H3C', known)?.dockingCalibratedPositions, [], 'a report without it changes nothing')
  assert.equal('dockingCalibratedPositions' in (parse({ stat: 0, info2: 0 }, 'H2C') ?? {}), false)
})

test('a stopped load on a P1S is finishing until its own stage ends', () => {
  const p1s = { ...printer, model: 'P1S' } as typeof printer
  let status = { ...makeOfflineStatus(p1s), online: true, stage: 'idle' } as PrinterStatus
  const stageAfter = (report: Record<string, unknown>) => {
    status = { ...status, ...parseReport({ print: report }, p1s, status) }
    return status.filamentChange.printerStage
  }
  // Recorded from a P1S on firmware 01.10: the heating sub-stage hides the stage from `subStage`.
  assert.equal(stageAfter({ stg_cur: 24, mc_print_sub_stage: 1 }), 'changing', 'the first step follows two seconds later')
  assert.equal(stageAfter({ ams_status: 258 }), 'changing')
  assert.equal(stageAfter({ mc_print_sub_stage: 2, ams_status: 0 }), 'finishing', 'stopped')
  assert.equal(status.filamentChange.currentStepLabel, null)
  assert.equal(stageAfter({ stg_cur: 24, mc_print_sub_stage: 2, ams_status: 0 }), 'finishing')
  assert.equal(stageAfter({ nozzle_target_temper: 210 }), 'finishing')
  assert.equal(stageAfter({ stg_cur: 0 }), undefined)

  // One that runs to its end leaves the stage with its last step.
  assert.equal(stageAfter({ stg_cur: 24, ams_status: 263 }), 'changing')
  assert.equal(stageAfter({ stg_cur: 0, ams_status: 768 }), undefined)
})

test('an X1 on the older protocol shows an idle filament change from ams_status', () => {
  const step = (report: Record<string, unknown>, over: Partial<PrinterStatus> = {}) => {
    const base = { ...makeOfflineStatus(printer), online: true, stage: 'idle', ...over } as PrinterStatus
    return (parseReport({ print: report }, printer, base)?.filamentChange ?? base.filamentChange).currentStepLabel
  }
  const running = { currentStepIndex: null, currentStepLabel: 'Cut filament', steps: [] }
  assert.equal(step({ ams_status: 0x0102 }), 'Heat the nozzle')
  assert.equal(step({ ams_status: 0x0107, gcode_state: 'FINISH' }), 'Purge old filament')
  assert.equal(step({ ams_status: 0x010b }), 'Check filament location')
  assert.equal(step({ ams_status: 0x0109 }, { filamentChange: running }), 'Cut filament', 'still running, with no new step')
  for (const unnamed of [0x0100, 0x0101, 0x0109, 0x010a, 0x010c]) {
    assert.equal(step({ ams_status: unnamed }), 'Changing filament', 'a change is a change, named step or not')
    assert.equal(step({ ams_status: unnamed }, { filamentChange: running }), 'Cut filament')
  }
  assert.equal(step({ ams_status: 0 }, { filamentChange: running }), null)
  assert.equal(step({ ams_status: 0x0200 }, { filamentChange: running }), null, 'reading a tag is no change')
  // During a job these printers keep the controls they had.
  for (const stage of ['printing', 'paused', 'unknown'] as const) assert.equal(step({ ams_status: 0x0102 }, { stage }), null, stage)

  // The newer protocol says it per extruder, and ams_status is not asked.
  const newer = { commandTransport: { ...makeOfflineStatus(printer).commandTransport, newFanControl: true } }
  assert.equal(step({ ams_status: 0x0102 }, newer), null)
  assert.equal(step({ ams_status: 0x0102, cfg: '0', fun: '0', aux: '0', stat: '0' }), null)
  assert.equal(step({ ams_status: 0x0102, device: { extruder: { info: [{ id: 0, stat: 4 }] } } }), 'Pull back current filament')
  assert.equal(step({ bed_temper: 30 }, { filamentChange: running }), 'Cut filament')
})

test('a printer on the older protocol names the slot and the steps of an idle filament change', () => {
  const follow = (model: Printer['model'], reports: Array<Record<string, unknown>>) => {
    const machine = { ...printer, model }
    let status = { ...makeOfflineStatus(machine), online: true, stage: 'idle' } as PrinterStatus
    return reports.map((print) => {
      status = { ...status, ...parseReport({ print }, machine, status) } as PrinterStatus
      const { steps, currentStepIndex, slots, direction } = status.filamentChange
      return { steps: steps.length, at: currentStepIndex === null ? null : steps[currentStepIndex], slots, direction }
    })
  }
  const slot = [{ amsId: 0, slotId: 1 }]

  // Nothing loaded yet: no cutting, and a step outside the list leaves it where it was.
  assert.deepEqual(follow('P1S', [
    { ams: { tray_now: '255', tray_tar: '255' }, ams_status: 0 },
    { ams: { tray_now: '255', tray_tar: '1' }, ams_status: 0x0102 },
    { ams_status: 0x0105 }, { ams_status: 0x0108 }, { ams_status: 0x0107 }
  ]).map(({ steps, at }) => [steps, at]), [[0, null], [3, 'Heat the nozzle'], [3, 'Push new filament into extruder'], [3, 'Push new filament into extruder'], [3, 'Purge old filament']])

  // Another filament is in the way, which the printer stops naming once it is out.
  const replacing = follow('P1S', [
    { ams: { tray_now: '2', tray_tar: '1' }, ams_status: 0x0102 },
    { ams: { tray_now: '255', tray_tar: '1' }, ams_status: 0x0104 }
  ])
  assert.deepEqual(replacing[1], { steps: 5, at: 'Pull back current filament', slots: slot, direction: 'load' })
  assert.equal(follow('P1S', [{ ams: { tray_now: '255', tray_tar: '1' }, ams_status: 0x0102 }, { ams_status: 0x0103 }])[1]?.steps, 5, 'or found out on the way')

  const unloading = follow('P1S', [
    { ams: { tray_now: '1', tray_tar: '255' }, ams_status: 0x0102 },
    { ams: { tray_now: '255', tray_tar: '255' }, ams_status: 0x0104 },
    { ams: { tray_now: '255', tray_tar: '255' }, ams_status: 0 }
  ])
  assert.deepEqual(unloading[1], { steps: 3, at: 'Pull back current filament', slots: slot, direction: 'unload' })
  assert.equal(unloading[2]?.at, null)

  assert.deepEqual(follow('P1S', [{ ams: { tray_now: '255', tray_tar: '254' }, ams_status: 0x0106 }]),
    [{ steps: 4, at: 'Grab new filament', slots: [{ amsId: 255, slotId: 0 }], direction: 'load' }])
  assert.equal(follow('A1', [{ ams: { tray_now: '255', tray_tar: '1' }, ams_status: 0x0108 }])[0]?.steps, 6, 'an AMS lite has steps of its own')
  // Steps the printer names itself are its own.
  assert.equal(follow('P1S', [{ ams: { tray_now: '255', tray_tar: '1', cfs: [2, 5] }, ams_status: 0x0105 }])[0]?.steps, 2)
})

test('parseReport reads a cutter, pen, laser or fan in the rack as that tool, never as a hotend', () => {
  const types = ['HS01-0.4', 'CA01', 'CE00', 'LS01-0.4', 'FH01', 'N/A', undefined]
  const info = types.map((type, index) => ({ id: 0x10 | index, addr_id: index, diameter: 0.4, stat: 0, ...(type === undefined ? {} : { type }) }))
  const delta = parseReport({ print: { device: { holder: { stat: 0 }, nozzle: { exist: 0x7f << 16, info } } } }, { ...printer, model: 'H3C' })
  assert.deepEqual(delta?.nozzleRack?.nozzles.map(({ tool, flow, typeCode }) => [tool, flow, typeCode]), [
    ['nozzle', 'standard', 'HS01'], ['cutter', null, 'CA01'], ['pen', null, 'CE00'], ['laser', null, 'LS01'], ['fan', null, 'FH01'],
    ['nozzle', null, null], [undefined, null, null]
  ])
})

test('an X1, P1 or A1 nozzle keeps its type, and stainless steel is not read as a 2.85 mm TPU hotend', () => {
  const nozzle = (nozzle_type: string) => parseReport({ print: { nozzle_type, nozzle_diameter: '0.4' } }, printer)?.nozzles?.[0]
  assert.deepEqual([nozzle('stainless_steel')?.typeCode, nozzle('stainless_steel')?.flow], ['STAINLESS_STEEL', null])
  assert.deepEqual([nozzle('hardened_steel')?.typeCode, nozzle('hardened_steel')?.flow], ['HARDENED_STEEL', 'standard'])
  assert.deepEqual([nozzle('HH01')?.typeCode, nozzle('HH01')?.flow], ['HH01', 'high'])
})

test('a filament step is forgotten when a job starts or ends, and kept through a pause', () => {
  const stepped = (stage: PrinterStatus['stage']) => {
    const base = makeOfflineStatus(printer)
    const delta = parseReport({ print: { gcode_state: 'IDLE', device: { extruder: { info: [{ id: 0, stat: 4 }] } } } }, printer, base)
    return { ...base, ...delta, stage, online: true } as PrinterStatus
  }
  const label = (stage: PrinterStatus['stage'], report: Record<string, unknown>) => {
    const status = stepped(stage)
    assert.ok(status.filamentChange.currentStepLabel)
    const delta = parseReport({ print: report }, printer, status)
    return (delta?.filamentChange ?? status.filamentChange).currentStepLabel
  }

  assert.equal(label('idle', { gcode_state: 'RUNNING' }), null)
  assert.equal(label('printing', { gcode_state: 'FINISH' }), null)
  assert.equal(label('printing', { gcode_state: 'FAILED', ams: { tray_now: '255' } }), null, 'a report about the AMS does not bring it back')
  // The "did it come out?" prompt of a paused print is read from this step.
  assert.notEqual(label('printing', { gcode_state: 'PAUSE' }), null)
  assert.notEqual(label('paused', { gcode_state: 'RUNNING' }), null)
  assert.notEqual(label('idle', { gcode_state: 'IDLE' }), null)
  assert.notEqual(label('idle', { bed_temper: 30 }), null)
  // The same report may carry a new step, which counts.
  assert.notEqual(label('idle', { gcode_state: 'RUNNING', device: { extruder: { info: [{ id: 0, stat: 5 }] } } }), null)
})
