import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { Printer } from '@printstream/shared'
const mqtt = await import('mqtt')
import { bridgeSessionManager } from './bridge-session-manager.js'
import { printerEvents } from './printer-events.js'
import { printerManager } from './printer-manager.js'

const originalSendCommand = bridgeSessionManager.sendCommand

const printer: Printer = {
  id: 'bridge-printer-1',
  name: 'Bridge Printer',
  host: '192.168.1.50',
  serial: 'BRIDGE-SERIAL-1',
  accessCode: 'secret',
  model: 'P1S',
  currentPlateType: null,
  currentNozzleDiameters: [],
  position: 0,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString()
}

afterEach(() => {
  mock.restoreAll()
  bridgeSessionManager.sendCommand = originalSendCommand

  const manager = printerManager as unknown as {
    managed: Map<string, unknown>
    bridgeIds: Map<string, string | null>
  }
  manager.managed.clear()
  manager.bridgeIds.clear()
})

test('add does not open a local MQTT client for bridged printers', () => {
  const connect = mock.method(mqtt.default, 'connect', () => {
    throw new Error('bridged printers should not connect from the API process')
  })

  printerManager.add(printer, 'workspace-1', 'bridge-1')

  assert.equal(connect.mock.callCount(), 0)
  assert.equal(printerManager.getPrinter(printer.id)?.id, printer.id)
  assert.equal(printerManager.getStatus(printer.id)?.online, false)
})

test('publishCommand routes bridged printers through the bridge session and stamps sequence ids', () => {
  const manager = printerManager as unknown as {
    managed: Map<string, {
      printer: Printer
      client: null
      status: unknown
      lastStage: string
      lastJobName: string | null
      sequenceId: number
      offlineSince: number | null
      recycleTimer: ReturnType<typeof setTimeout> | null
      demoTimers: Set<ReturnType<typeof setTimeout>>
      demoAutoStartTimer: ReturnType<typeof setTimeout> | null
    }>
    bridgeIds: Map<string, string | null>
  }

  manager.managed.set(printer.id, {
    printer,
    client: null,
    status: { online: false },
    lastStage: 'unknown',
    lastJobName: null,
    sequenceId: 0,
    offlineSince: null,
    recycleTimer: null,
    demoTimers: new Set(),
    demoAutoStartTimer: null
  })
  manager.bridgeIds.set(printer.id, 'bridge-1')

  const calls: Array<{ bridgeId: string; printer: Printer; payload: Record<string, unknown> }> = []
  bridgeSessionManager.sendCommand = ((bridgeId, targetPrinter, payload) => {
    calls.push({ bridgeId, printer: targetPrinter, payload })
    return true
  }) as typeof bridgeSessionManager.sendCommand

  assert.equal(printerManager.publishCommand(printer.id, { print: { command: 'pause' } }), true)
  assert.equal(printerManager.publishCommand(printer.id, { info: { command: 'get_version' } }), true)

  assert.deepEqual(calls, [
    {
      bridgeId: 'bridge-1',
      printer,
      payload: { print: { command: 'pause', sequence_id: '1' } }
    },
    {
      bridgeId: 'bridge-1',
      printer,
      payload: { info: { command: 'get_version', sequence_id: '2' } }
    }
  ])
})

test('a printer with one nozzle is asked for its profiles by size, and lists those of every flow', async () => {
  const manager = printerManager as unknown as {
    managed: Map<string, {
      printer: Printer
      client: null
      status: unknown
      lastStage: string
      lastJobName: string | null
      sequenceId: number
      offlineSince: number | null
      recycleTimer: ReturnType<typeof setTimeout> | null
      demoTimers: Set<ReturnType<typeof setTimeout>>
      demoAutoStartTimer: ReturnType<typeof setTimeout> | null
    }>
    bridgeIds: Map<string, string | null>
  }
  manager.managed.set(printer.id, {
    printer,
    client: null,
    status: { online: true },
    lastStage: 'idle',
    lastJobName: null,
    sequenceId: 0,
    offlineSince: null,
    recycleTimer: null,
    demoTimers: new Set(),
    demoAutoStartTimer: null
  })
  manager.bridgeIds.set(printer.id, 'bridge-1')

  const sentPayloads: Array<Record<string, unknown>> = []
  bridgeSessionManager.sendCommand = ((_bridgeId, _printer, payload) => {
    sentPayloads.push(payload)
    return true
  }) as typeof bridgeSessionManager.sendCommand

  const pending = printerManager.requestPressureAdvanceProfiles(printer.id, {
    filamentId: 'GFA00',
    extruderId: 0,
    nozzleDiameter: '0.4',
    // `hardened_steel` reads as Standard, though a High Flow nozzle carries that name as well.
    nozzleFlow: 'standard'
  })

  assert.deepEqual(sentPayloads, [
    {
      print: {
        command: 'extrusion_cali_get',
        filament_id: 'GFA00',
        nozzle_diameter: '0.4',
        sequence_id: '1'
      }
    }
  ])

  printerManager.ingestBridgeReport(printer.id, {
    print: {
      command: 'extrusion_cali_get',
      sequence_id: '1',
      filaments: [
        {
          cali_idx: 3,
          filament_id: 'GFA00',
          setting_id: 'setting-1',
          name: 'Primary PLA',
          k_value: 0.021,
          nozzle_diameter: '0.4',
          nozzle_id: 'HH00-0.4',
          confidence: 92
        }
      ]
    }
  }, 'bridge-1')

  await assert.doesNotReject(async () => {
    assert.deepEqual(await pending, [
      {
        caliIdx: 3,
        filamentId: 'GFA00',
        settingId: 'setting-1',
        name: 'Primary PLA',
        kValue: 0.021,
        nCoef: null,
        nozzleDiameter: '0.4',
        confidence: 92,
        nozzleId: 'HH00-0.4'
      }
    ])
  })
})

test('a printer with several nozzles is asked for every profile, and lists those of the nozzle asked about', async () => {
  const manager = printerManager as unknown as { managed: Map<string, Record<string, unknown>>; bridgeIds: Map<string, string | null> }
  manager.managed.set(printer.id, {
    printer, client: null, lastStage: 'idle', lastJobName: null, sequenceId: 0, offlineSince: null, recycleTimer: null, demoTimers: new Set(), demoAutoStartTimer: null,
    status: { online: true, nozzles: [{ extruderId: 0, diameter: '0.4' }, { extruderId: 1, diameter: '0.4' }] }
  })
  manager.bridgeIds.set(printer.id, 'bridge-1')
  const sent: Array<Record<string, unknown>> = []
  bridgeSessionManager.sendCommand = ((_bridgeId, _printer, payload) => { sent.push(payload); return true }) as typeof bridgeSessionManager.sendCommand

  const pending = printerManager.requestPressureAdvanceProfiles(printer.id, { filamentId: 'GFA00', extruderId: 1, nozzleDiameter: '0.4', nozzleFlow: 'high' })
  assert.deepEqual(sent, [{ print: { command: 'extrusion_cali_get', filament_id: 'GFA00', sequence_id: '1' } }])

  const row = (cali_idx: number, extruder_id: number, nozzle_id: string, nozzle_diameter = '0.4') =>
    ({ cali_idx, extruder_id, nozzle_id, nozzle_diameter, filament_id: 'GFA00', setting_id: 's', name: `P${cali_idx}`, k_value: 0.02 })
  printerManager.ingestBridgeReport(printer.id, { print: { command: 'extrusion_cali_get', sequence_id: '1', filaments: [
    row(1, 1, 'HH00-0.4'), row(2, 1, 'HH01-0.4'), row(3, 0, 'HH00-0.4'), row(4, 1, 'HS00-0.4'), row(5, 1, 'HH00-0.6', '0.6')
  ] } }, 'bridge-1')
  assert.deepEqual((await pending).map((profile) => profile.caliIdx), [1, 2])
})

test('a command the printer answers with a failure is told as refused', async () => {
  const manager = printerManager as unknown as {
    managed: Map<string, {
      printer: Printer
      client: null
      status: unknown
      lastStage: string
      lastJobName: string | null
      sequenceId: number
      offlineSince: number | null
      recycleTimer: ReturnType<typeof setTimeout> | null
      demoTimers: Set<ReturnType<typeof setTimeout>>
      demoAutoStartTimer: ReturnType<typeof setTimeout> | null
    }>
    bridgeIds: Map<string, string | null>
  }
  manager.managed.set(printer.id, {
    printer,
    client: null,
    status: { online: true },
    lastStage: 'idle',
    lastJobName: null,
    sequenceId: 0,
    offlineSince: null,
    recycleTimer: null,
    demoTimers: new Set(),
    demoAutoStartTimer: null
  })
  manager.bridgeIds.set(printer.id, 'bridge-1')

  let answer: string | null = 'fail'
  bridgeSessionManager.sendCommand = ((_bridgeId, _printer, payload) => {
    const { print } = payload as { print: Record<string, unknown> }
    if (answer) setImmediate(() => printerManager.ingestBridgeReport(printer.id, { print: { ...print, result: answer, reason: '' } }, 'bridge-1'))
    return true
  }) as typeof bridgeSessionManager.sendCommand
  const load = () => printerManager.publishCommandHearingRefusal(printer.id, { command: 'ams_change_filament', ams_id: 0, slot_id: 1 })

  assert.equal(await load(), 'refused')
  answer = 'success'
  assert.equal(await load(), 'accepted')

  bridgeSessionManager.sendCommand = (() => false) as typeof bridgeSessionManager.sendCommand
  assert.equal(await load(), 'undelivered')

  mock.timers.enable({ apis: ['setTimeout'] })
  bridgeSessionManager.sendCommand = (() => true) as typeof bridgeSessionManager.sendCommand
  const silent = load()
  mock.timers.tick(3_000)
  assert.equal(await silent, 'accepted', 'a printer that says nothing took it')
  mock.timers.reset()
})

test('ingestBridgeReport reuses the API parser pipeline for bridged status', () => {
  const manager = printerManager as unknown as {
    managed: Map<string, {
      printer: Printer
      client: null
      status: { online: boolean; progressPercent: number | null }
      lastStage: string
      lastJobName: string | null
      sequenceId: number
      offlineSince: number | null
      recycleTimer: ReturnType<typeof setTimeout> | null
      demoTimers: Set<ReturnType<typeof setTimeout>>
      demoAutoStartTimer: ReturnType<typeof setTimeout> | null
    }>
    bridgeIds: Map<string, string | null>
  }

  manager.managed.set(printer.id, {
    printer,
    client: null,
    status: { online: false, progressPercent: null },
    lastStage: 'unknown',
    lastJobName: null,
    sequenceId: 0,
    offlineSince: Date.now(),
    recycleTimer: null,
    demoTimers: new Set(),
    demoAutoStartTimer: null
  })
  manager.bridgeIds.set(printer.id, 'bridge-1')

  printerManager.ingestBridgeReport(printer.id, {
    print: {
      mc_percent: 42
    }
  }, 'bridge-1')

  assert.equal(printerManager.getStatus(printer.id)?.online, true)
  assert.equal(printerManager.getStatus(printer.id)?.progressPercent, 42)
  // markBridgeDisconnected's offline behavior (now grace-debounced) is covered in
  // printer-manager.offline-grace.test.ts.
})

test('ingestBridgeReport retires a stale LAN connection warning once telemetry resumes', () => {
  printerManager.add(printer, 'workspace-1', 'bridge-1')

  // The periodic LAN probe flags a (false) rejection: e.g. a busy printer that
  // refused the probe's extra MQTT connection.
  printerManager.ingestBridgeConnectionValidation(printer.id, {
    ok: false,
    mqttReachable: true,
    developerModeEnabled: false,
    warnings: [{
      code: 'developerModeDisabled',
      message: 'The bridge reached the printer, but the printer rejected the LAN connection.'
    }]
  }, 'bridge-1')
  assert.equal(printerManager.getStatus(printer.id)?.connectionWarnings?.length, 1)

  // A real telemetry frame proves the LAN link works, so the warning is retired.
  printerManager.ingestBridgeReport(printer.id, {
    print: { gcode_state: 'RUNNING', subtask_name: 'Busy plate', mc_percent: 50 }
  }, 'bridge-1')

  assert.deepEqual(printerManager.getStatus(printer.id)?.connectionWarnings, [])
})

test('ingestBridgeReport ignores a report from a bridge that does not own the printer', () => {
  printerManager.add(printer, 'workspace-1', 'bridge-1')

  const statusEvents: string[] = []
  const onStatus = (status: { printerId: string }) => {
    statusEvents.push(status.printerId)
  }
  printerEvents.on('status', onStatus)

  try {
    // A different bridge (e.g. another workspace's) reports for this printer id.
    printerManager.ingestBridgeReport(
      printer.id,
      { print: { gcode_state: 'RUNNING', subtask_name: 'Spoofed', mc_percent: 73 } },
      'bridge-attacker'
    )

    assert.equal(statusEvents.length, 0)
    assert.notEqual(printerManager.getStatus(printer.id)?.progressPercent, 73)
  } finally {
    printerEvents.off('status', onStatus)
  }
})

test('ingestBridgeReport emits job.started when a printer first reports pre-print activity', () => {
  printerManager.add(printer, 'workspace-1', 'bridge-1')

  const startedEvents: Array<{ printer: { id: string }; jobName: string }> = []
  const onStarted = (event: { printer: { id: string }; jobName: string }) => {
    startedEvents.push(event)
  }
  printerEvents.on('job.started', onStarted)

  try {
    printerManager.ingestBridgeReport(printer.id, {
      print: {
        gcode_state: 'PREPARE',
        subtask_name: 'Early start plate',
        mc_print_sub_stage: 14
      }
    }, 'bridge-1')

    assert.equal(printerManager.getStatus(printer.id)?.stage, 'preparing')
    assert.deepEqual(startedEvents.map((event) => ({ printerId: event.printer.id, jobName: event.jobName })), [
      { printerId: printer.id, jobName: 'Early start plate' }
    ])

    printerManager.ingestBridgeReport(printer.id, {
      print: {
        gcode_state: 'RUNNING',
        subtask_name: 'Early start plate',
        mc_percent: 1
      }
    }, 'bridge-1')

    assert.equal(startedEvents.length, 1)
  } finally {
    printerEvents.off('job.started', onStarted)
  }
})

test('update resets bridge command sequencing when a printer moves to a different bridge', () => {
  const sent: Array<{ bridgeId: string; payload: Record<string, unknown> }> = []
  bridgeSessionManager.sendCommand = ((bridgeId, _printer, payload) => {
    sent.push({ bridgeId, payload })
    return true
  }) as typeof bridgeSessionManager.sendCommand

  printerManager.add(printer, 'workspace-1', 'bridge-1')
  assert.equal(printerManager.publishCommand(printer.id, { print: { command: 'pause' } }), true)

  printerManager.update({ ...printer, bridgeId: 'bridge-2' }, 'workspace-1', 'bridge-2')
  assert.equal(printerManager.publishCommand(printer.id, { print: { command: 'resume' } }), true)

  assert.deepEqual(sent, [
    {
      bridgeId: 'bridge-1',
      payload: { print: { command: 'pause', sequence_id: '1' } }
    },
    {
      bridgeId: 'bridge-2',
      payload: { print: { command: 'resume', sequence_id: '1' } }
    }
  ])
})

test('ingestBridgeReport suppresses status emits when the report carries no new information', () => {
  printerManager.add(printer, 'workspace-1', 'bridge-1')

  const statusEvents: Array<{ id: string }> = []
  const onStatus = (status: { printerId: string }) => {
    statusEvents.push({ id: status.printerId })
  }
  printerEvents.on('status', onStatus)

  try {
    printerManager.ingestBridgeReport(printer.id, {
      print: {
        gcode_state: 'RUNNING',
        subtask_name: 'Stable plate',
        mc_percent: 25
      }
    }, 'bridge-1')
    assert.equal(statusEvents.length, 1)

    // Identical report: only observedAt would change, so no new emit should fire.
    printerManager.ingestBridgeReport(printer.id, {
      print: {
        gcode_state: 'RUNNING',
        subtask_name: 'Stable plate',
        mc_percent: 25
      }
    }, 'bridge-1')
    assert.equal(statusEvents.length, 1)

    // A real change re-emits.
    printerManager.ingestBridgeReport(printer.id, {
      print: {
        gcode_state: 'RUNNING',
        subtask_name: 'Stable plate',
        mc_percent: 26
      }
    }, 'bridge-1')
    assert.equal(statusEvents.length, 2)
  } finally {
    printerEvents.off('status', onStatus)
  }
})
test('requestAmsBackupObstacles asks as BambuStudio does, and takes no answer or a failure as unknown', async () => {
  printerManager.add(printer, 'workspace-1', 'bridge-1')
  const sent: Array<Record<string, unknown>> = []
  bridgeSessionManager.sendCommand = ((_bridgeId, _printer, payload) => {
    sent.push((payload as { print: Record<string, unknown> }).print)
    return true
  }) as typeof bridgeSessionManager.sendCommand
  /** Ask, and let the printer answer with these fields beside the ones that tie the answer to the question. */
  const ask = async (main: { amsId: number; slotId: number } | null, answer: Record<string, unknown>) => {
    const pending = printerManager.requestAmsBackupObstacles(printer.id, main)
    const { command, sequence_id, refill_command } = sent.at(-1)!
    printerManager.ingestBridgeReport(printer.id, { print: { command, sequence_id, refill_command, ...answer } }, 'bridge-1')
    return await pending
  }

  const blocked = [{ pos: 8193, block: 22 }, { pos: 8194, block: 28 }, { pos: 3, block: 1 }, { pos: 4, block: 0 }]
  assert.deepEqual(await ask({ amsId: 32, slotId: 4 }, { result: 0, blocked }), [
    { amsId: 32, slotId: 1, reason: 'hotend-mismatch' },
    { amsId: 32, slotId: 2, reason: 'material-subtype' },
    { amsId: 0, slotId: 3, reason: 'empty-slot' }
  ])
  assert.deepEqual(sent.at(-1), { command: 'refill', version: 0, refill_command: 6, to_pos: 8196, sequence_id: '1' })
  assert.deepEqual(await ask(null, { result: 1 }), [], 'nothing is blocked')
  assert.deepEqual(sent.at(-1), { command: 'refill', version: 0, refill_command: 5, sequence_id: '2' })

  assert.equal(await ask(null, { result: -2 }), null)
  assert.equal(await ask(null, {}), null, 'no result code')
  assert.equal(await ask(null, { result: 0, blocked: 'none' }), null)

  bridgeSessionManager.sendCommand = (() => false) as typeof bridgeSessionManager.sendCommand
  assert.equal(await printerManager.requestAmsBackupObstacles(printer.id, null), null, 'the printer cannot be reached')
})
