import assert from 'node:assert/strict'
import test from 'node:test'
import { printerNozzleInventory } from './nozzle-inventory.js'
import type { PrinterStatus } from './printer-contracts.js'

type Status = Pick<PrinterStatus, 'nozzleRack' | 'ams'>

/** A hotend the printer vouches for: listed in its presence bitmap, reliable and healthy. */
const hotend = (overrides: Record<string, unknown>) => ({
  nozzleId: 0, onRack: true, address: null, present: true, diameter: '0.4', typeCode: 'HS00',
  material: null, flow: 'standard', wear: null, loadedFilamentColor: null,
  presenceReported: true, infoReliable: true, health: 'normal', ...overrides
})

/** An online printer whose rack is at rest, unless `extra` says otherwise. */
const status = (layout: 'ab' | 'direct', nozzles: unknown[], ams: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  ams,
  online: extra.online ?? true,
  nozzleRack: { layout, status: extra.rackStatus ?? 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, nozzles, readingCount: extra.readingCount ?? 0 }
}) as unknown as Status

test('a direct-feed rack lists its hotends in position order and skips empty positions', () => {
  const inventory = printerNozzleInventory(status('direct', [
    hotend({ address: 4, diameter: '0.2' }),
    hotend({ address: 0, onRack: false }),
    hotend({ address: 2, present: false }),
    hotend({ address: 1, flow: 'tpu-285' })
  ]))
  assert.deepEqual(inventory, {
    nozzles: [
      { extruderId: 0, diameter: '0.4', flow: 'standard' },
      { extruderId: 0, diameter: '0.4', flow: 'tpu-285' },
      { extruderId: 0, diameter: '0.2', flow: 'standard' }
    ],
    amsNozzleIndex: null
  })
})

test('an AMS beside the rack names the hotend it is plugged into, else the first position', () => {
  const beside = [{ unitId: 0 }, { unitId: 32 }]
  const plugged = [hotend({ address: 0 }), hotend({ address: 3, boundAmsIds: [0] })]
  assert.equal(printerNozzleInventory(status('direct', plugged, beside))?.amsNozzleIndex, 1)
  assert.equal(printerNozzleInventory(status('direct', [hotend({ address: 0 }), hotend({ address: 3 })], beside))?.amsNozzleIndex, 0)
  assert.equal(printerNozzleInventory(status('direct', [hotend({ address: 1 })], beside))?.amsNozzleIndex, null)
  // Only the rack's own AMS: every hotend has its own path.
  assert.equal(printerNozzleInventory(status('direct', plugged, [{ unitId: 32 }]))?.amsNozzleIndex, null)
  // Two AMS-fed hotends cannot be described to the engine.
  const two = [hotend({ address: 0, boundAmsIds: [0] }), hotend({ address: 1, boundAmsIds: [1] })]
  assert.equal(printerNozzleInventory(status('direct', two, [{ unitId: 0 }, { unitId: 1 }]))?.amsNozzleIndex, null)
  // Those two, and only those, leave the purge out of the estimate.
  assert.equal(printerNozzleInventory(status('direct', two, [{ unitId: 0 }, { unitId: 1 }]))?.amsNotDescribed, true)
  assert.equal(printerNozzleInventory(status('direct', [hotend({ address: 1 })], beside))?.amsNotDescribed, true)
  assert.equal(printerNozzleInventory(status('direct', plugged, beside))?.amsNotDescribed, undefined)
  assert.equal(printerNozzleInventory(status('direct', plugged, [{ unitId: 32 }]))?.amsNotDescribed, undefined)
})

test('the H2C counts its parked hotends with the right extruder', () => {
  const inventory = printerNozzleInventory(status('ab', [
    hotend({ nozzleId: 0, onRack: false, flow: 'high' }),
    hotend({ nozzleId: 1, onRack: false }),
    hotend({ nozzleId: 2 }),
    hotend({ nozzleId: 3, present: false })
  ]))
  assert.deepEqual(inventory?.nozzles.map((nozzle) => [nozzle.extruderId, nozzle.flow]), [[0, 'high'], [0, 'standard'], [1, 'standard']])
})

test('a report that leaves a doubt gives nothing', () => {
  assert.equal(printerNozzleInventory(null), null)
  assert.equal(printerNozzleInventory({ ams: [], nozzleRack: null } as unknown as Status), null)
  assert.equal(printerNozzleInventory(status('direct', [])), null)
  assert.equal(printerNozzleInventory(status('direct', [hotend({ address: 0 }), hotend({ address: 0 })])), null, 'two hotends at one position')
  assert.equal(printerNozzleInventory(status('direct', [hotend({ address: 0, diameter: null })])), null)
  assert.equal(printerNozzleInventory(status('ab', [hotend({ nozzleId: 0, onRack: false }), hotend({ nozzleId: 2 })])), null, 'no left nozzle')
  assert.equal(printerNozzleInventory(status('ab', [hotend({ nozzleId: 1, onRack: false }), hotend({ nozzleId: 5, onRack: false })])), null, 'a mounted hotend on no known extruder')
})

// The list was built from a printer that had gone offline, from a rack in the middle of a swap, and
// from hotends the printer did not vouch for. Each of those describes a set that may not be there.
test('only an online printer with a resting, fully reported rack gives a list', () => {
  const full = [hotend({ address: 0, onRack: false }), hotend({ address: 1 })]
  assert.notEqual(printerNozzleInventory(status('direct', full)), null)

  assert.equal(printerNozzleInventory(status('direct', full, [], { online: false })), null, 'offline')
  for (const rackStatus of ['pickHotend', 'placeHotend', 'refreshHotendInfo', 'unknown']) {
    assert.equal(printerNozzleInventory(status('direct', full, [], { rackStatus })), null, `rack is ${rackStatus}`)
  }
  assert.equal(printerNozzleInventory(status('direct', full, [], { readingCount: 1 })), null, 'still reading')

  const withOne = (overrides: Record<string, unknown>) => status('direct', [full[0], hotend({ address: 1, ...overrides })])
  assert.equal(printerNozzleInventory(withOne({ presenceReported: false })), null, 'no presence bitmap')
  assert.equal(printerNozzleInventory(withOne({ health: 'abnormal' })), null, 'an abnormal hotend')
  assert.equal(printerNozzleInventory(withOne({ health: null })), null, 'no word on its health')
  assert.equal(printerNozzleInventory(withOne({ infoReliable: null })), null, 'no word on its reading')
  assert.equal(printerNozzleInventory(withOne({ infoReliable: false })), null, 'an unreliable reading')

  // H2C with nothing on the right toolhead: a swap is under way, whatever the rack says.
  assert.equal(printerNozzleInventory(status('ab', [hotend({ nozzleId: 1, onRack: false }), hotend({ nozzleId: 2 })])), null)
})
