import assert from 'node:assert/strict'
import test from 'node:test'
import type { CreateSlicingJob, PrinterStatus } from '@printstream/shared'
import { sameNozzleInventory, withLiveNozzleInventory, withoutClientPinnedNozzle } from './slicing-nozzle-inventory.js'

const hotend = (address: number, overrides: Record<string, unknown> = {}) => ({
  nozzleId: address, onRack: address > 0, address, present: true, diameter: '0.4', typeCode: 'HS00',
  material: null, flow: 'standard', wear: null, loadedFilamentColor: null,
  presenceReported: true, infoReliable: true, health: 'normal', ...overrides
})

const rackStatus = (nozzles: unknown[], extra: Record<string, unknown> = {}, online = true) => ({
  ams: [],
  online,
  nozzleRack: { layout: 'direct', status: 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, nozzles, ...extra }
}) as unknown as PrinterStatus

const request = (target: Record<string, unknown>) => ({ sourceFileId: 'file', plate: 1, target }) as unknown as CreateSlicingJob

test('a real printer target gets the hotends the printer reports, never the ones a client sent', () => {
  const status = rackStatus([hotend(0), hotend(2, { flow: 'high' }), hotend(1, { present: false })])
  const stamped = withLiveNozzleInventory(
    request({ mode: 'realPrinter', printerId: 'p1', nozzleInventory: { nozzles: [], amsNozzleIndex: 4 } }),
    () => status
  )
  assert.deepEqual((stamped.target as { nozzleInventory?: unknown }).nozzleInventory, {
    nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }, { extruderId: 0, diameter: '0.4', flow: 'high' }],
    amsNozzleIndex: null
  })
})

test('an offline printer, a doubtful rack and a preset target carry no inventory', () => {
  const sent = { nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }], amsNozzleIndex: null }
  const real = request({ mode: 'realPrinter', printerId: 'p1', nozzleInventory: sent })
  const inventoryOf = (status: PrinterStatus | null) =>
    (withLiveNozzleInventory(real, () => status).target as { nozzleInventory?: unknown }).nozzleInventory

  assert.equal(inventoryOf(null), undefined)
  assert.equal(inventoryOf(rackStatus([hotend(0), hotend(1, { flow: null })])), undefined, 'a hotend of unknown flow')
  assert.equal(inventoryOf(rackStatus([hotend(0), hotend(1, { address: null })])), undefined, 'a hotend without a position')
  assert.equal(inventoryOf(rackStatus([hotend(0), hotend(1, { infoReliable: false })])), undefined, 'the printer does not vouch for it')
  assert.equal(inventoryOf(rackStatus([hotend(0)], { readingCount: 1 })), undefined, 'still reading its hotends')

  const preset = request({ mode: 'manualProfile', printerModel: 'H3C', printerProfileId: 'x' })
  assert.equal(withLiveNozzleInventory(preset, () => rackStatus([hotend(0)])), preset)
})

// The list was stamped once, when the job was queued. A hotend swapped while the job waited, or a
// printer that dropped offline, was sliced for the old set.
test('a job that waited is re-read when it starts, and a changed set is noticed', () => {
  const queued = withLiveNozzleInventory(request({ mode: 'realPrinter', printerId: 'p1' }), () => rackStatus([hotend(0), hotend(1)]))

  const unchanged = withLiveNozzleInventory(queued, () => rackStatus([hotend(0), hotend(1)]))
  assert.equal(sameNozzleInventory(queued, unchanged), true)

  const swapped = withLiveNozzleInventory(queued, () => rackStatus([hotend(0), hotend(1, { flow: 'high' })]))
  assert.equal(sameNozzleInventory(queued, swapped), false)

  const offline = withLiveNozzleInventory(queued, () => rackStatus([hotend(0), hotend(1)], {}, false))
  assert.equal((offline.target as { nozzleInventory?: unknown }).nozzleInventory, undefined, 'an offline printer vouches for nothing')
  assert.equal(sameNozzleInventory(queued, offline), false)

  const midSwap = withLiveNozzleInventory(queued, () => rackStatus([hotend(0), hotend(1)], { status: 'pickHotend' }))
  assert.equal(sameNozzleInventory(queued, midSwap), false)
})

test('a calibration shows the engine only its own hotend, and no client can ask for that', () => {
  const pinnedNozzle = { extruderId: 0, diameter: '0.4', flow: 'high' }
  const calibration = request({ mode: 'realPrinter', printerId: 'p1', pinnedNozzle })
  assert.deepEqual(withLiveNozzleInventory(calibration, () => rackStatus([hotend(0), hotend(1)])).target, { mode: 'realPrinter', printerId: 'p1', pinnedNozzle })
  assert.deepEqual(withoutClientPinnedNozzle(calibration).target, { mode: 'realPrinter', printerId: 'p1' })
})
