import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { Printer } from '@printstream/shared'
import { bridgeSessionManager } from './bridge-session-manager.js'
import { printerManager } from './printer-manager.js'

const printerManagerState = printerManager as unknown as {
  managed: Map<string, {
    printer: Printer
    status: { online: boolean }
    offlineSince?: number | null
    recycleTimer?: ReturnType<typeof setTimeout> | null
  }>
  bridgeIds: Map<string, string | null>
}
const printerManagerPrototype = Object.getPrototypeOf(printerManager) as typeof printerManager

afterEach(() => {
  printerManagerState.managed.clear()
  printerManagerState.bridgeIds.clear()
  mock.restoreAll()
})

function makePrinter(id: string, serial: string): Printer {
  return {
    id,
    name: id,
    host: `${id}.local`,
    serial,
    accessCode: 'secret',
    model: 'P1S',
    currentPlateType: null,
    currentNozzleDiameters: [],
    position: 0,
    createdAt: '2026-05-04T00:00:00.000Z',
    updatedAt: '2026-05-04T00:00:00.000Z'
  }
}

test('hintOnline reconnects offline copies on the reporting bridge and skips online/other-serial/other-bridge copies', () => {
  const online = makePrinter('printer-online', 'SERIAL123')
  const offlineOne = makePrinter('printer-offline-1', 'SERIAL123')
  const offlineTwo = makePrinter('printer-offline-2', 'SERIAL123')
  const otherSerial = makePrinter('printer-other', 'SERIAL999')
  // Same serial, different workspace/bridge: must never be touched by bridge-1's hint.
  const otherBridge = makePrinter('printer-other-bridge', 'SERIAL123')

  printerManagerState.managed.set(online.id, { printer: online, status: { online: true } })
  printerManagerState.managed.set(offlineOne.id, { printer: offlineOne, status: { online: false } })
  printerManagerState.managed.set(offlineTwo.id, { printer: offlineTwo, status: { online: false } })
  printerManagerState.managed.set(otherSerial.id, { printer: otherSerial, status: { online: false } })
  printerManagerState.managed.set(otherBridge.id, { printer: otherBridge, status: { online: false } })

  printerManagerState.bridgeIds.set(online.id, 'bridge-1')
  printerManagerState.bridgeIds.set(offlineOne.id, 'bridge-1')
  printerManagerState.bridgeIds.set(offlineTwo.id, 'bridge-1')
  printerManagerState.bridgeIds.set(otherSerial.id, 'bridge-1')
  printerManagerState.bridgeIds.set(otherBridge.id, 'bridge-2')

  const reconnects: string[] = []
  mock.method(printerManagerPrototype, 'reconnect', (printerId: string) => {
    reconnects.push(printerId)
    return true
  })

  assert.equal(printerManager.hintOnline('SERIAL123', 'bridge-1'), true)
  assert.deepEqual(reconnects, [offlineOne.id, offlineTwo.id])
})

test('hintOnline marks bridged offline printers online immediately when the bridge is connected', () => {
  const bridged = makePrinter('printer-bridge', 'SERIAL123')
  printerManagerState.managed.set(bridged.id, {
    printer: bridged,
    status: { online: false },
    offlineSince: Date.now(),
    recycleTimer: null
  })
  printerManagerState.bridgeIds.set(bridged.id, 'bridge-1')

  mock.method(bridgeSessionManager, 'isConnected', (bridgeId: string) => bridgeId === 'bridge-1')
  const reconnect = mock.method(printerManagerPrototype, 'reconnect', () => false)

  assert.equal(printerManager.hintOnline('SERIAL123', 'bridge-1'), true)
  assert.equal(printerManager.getStatus(bridged.id)?.online, true)
  assert.equal(reconnect.mock.callCount(), 0)
})
test('a rack\'s activity is unknown after the printer drops offline, even once it is seen again', () => {
  const racked = { ...makePrinter('printer-rack', 'SERIAL-RACK'), model: 'H3C' as const }
  const hotend = { nozzleId: 1, onRack: true, address: 1, present: true, presenceReported: true, toolConnected: true, health: 'normal' }
  printerManagerState.managed.set(racked.id, {
    printer: racked,
    status: {
      online: true, stage: 'idle', ams: [], externalSpools: [],
      filamentChange: { currentStepIndex: 1, currentStepLabel: 'Cut filament', steps: ['Heat the nozzle', 'Cut filament'] },
      nozzleRack: { layout: 'direct', status: 'idle', readingCount: 0, job: 0, dockingCalibratedPositions: [], nozzles: [hotend] }
    } as never
  })
  printerManagerState.bridgeIds.set(racked.id, 'bridge-1')
  mock.method(bridgeSessionManager, 'isConnected', () => true)
  mock.method(printerManagerPrototype, 'reconnect', () => false)

  printerManager.markBridgePrinterOffline(racked.id, 'bridge-1')
  // A discovery sighting marks it online again without any new report from the printer.
  assert.equal(printerManager.hintOnline('SERIAL-RACK', 'bridge-1'), true)

  const rack = printerManager.getStatus(racked.id)?.nozzleRack
  assert.equal(printerManager.getStatus(racked.id)?.online, true)
  assert.deepEqual([rack?.status, rack?.readingCount, rack?.job], ['unknown', null, null], 'nothing vouches for what the rack is doing')
  assert.equal(rack?.nozzles.length, 1, 'the hotends stay listed')
  assert.equal(rack?.dockingCalibratedPositions, null, 'it may have been calibrated meanwhile')
  const change = printerManager.getStatus(racked.id)?.filamentChange
  assert.deepEqual([change?.currentStepLabel, change?.currentStepIndex], [null, null], 'no step is left to stop')
})
