import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrinterCommand, PrinterStatus } from '@printstream/shared'
import { createRackCommandLatch, isRackCommand, RACK_COMMAND_HOLD_MS, RACK_COMMAND_SETTLE_MS } from './rack-command-gate.js'

const holder = (stat: number, job = 0) => ({ print: { device: { holder: { stat, job } } } })

/** A latch on a clock the test moves. */
function latchAt() {
  const clock = { now: 1_000 }
  return { clock, latch: createRackCommandLatch(() => clock.now) }
}

test('a second rack command waits for the printer to answer the first', () => {
  const { clock, latch } = latchAt()
  assert.equal(latch.isHeld('a'), false)
  latch.hold('a')
  assert.equal(latch.isHeld('a'), true)
  assert.equal(latch.isHeld('b'), false, 'another printer is not held')

  // A report with no word on the rack, and one that may have crossed the command on its way.
  latch.observeReport('a', { print: { nozzle_temper: 30 } })
  latch.observeReport('a', holder(0))
  assert.equal(latch.isHeld('a'), true)

  clock.now += RACK_COMMAND_SETTLE_MS
  latch.observeReport('a', holder(0))
  assert.equal(latch.isHeld('a'), false)
})

test('a report of the rack at work ends the hold at once, because the ordinary rules refuse from there', () => {
  for (const report of [holder(9), holder(0, 1)]) {
    const { latch } = latchAt()
    latch.hold('a')
    latch.observeReport('a', report)
    assert.equal(latch.isHeld('a'), false)
  }
})

test('the hold always ends by itself, and when the command never left', () => {
  const { clock, latch } = latchAt()
  latch.hold('a')
  clock.now += RACK_COMMAND_HOLD_MS - 1
  assert.equal(latch.isHeld('a'), true)
  clock.now += 1
  assert.equal(latch.isHeld('a'), false)

  latch.hold('a')
  latch.release('a')
  assert.equal(latch.isHeld('a'), false)
})

test('stopping is never a rack command, and loading counts only with a hotend per slot', () => {
  const rackPrinter = { nozzleRack: { layout: 'direct' }, ams: [], externalSpools: [] } as unknown as PrinterStatus
  const classic = { nozzleRack: null, ams: [{ unitId: 0 }], externalSpools: [{ amsId: 255 }, { amsId: 254 }] } as unknown as PrinterStatus
  const command = (type: PrinterCommand['type']) => ({ type }) as PrinterCommand

  for (const type of ['stopAmsFilamentChange', 'stop', 'pause', 'resume', 'retryAmsFilamentChange', 'confirmAmsFilamentExtruded'] as const) {
    assert.equal(isRackCommand(command(type), rackPrinter), false, type)
  }
  for (const type of ['controlNozzleRack', 'moveNozzleRackHotend'] as const) assert.equal(isRackCommand(command(type), classic), true, type)
  for (const type of ['loadAmsFilament', 'unloadAmsFilament', 'changeAmsSpools', 'loadExternalSpool', 'unloadExternalSpool'] as const) {
    assert.equal(isRackCommand(command(type), rackPrinter), true, type)
    assert.equal(isRackCommand(command(type), classic), false, type)
    assert.equal(isRackCommand(command(type), undefined), false, type)
  }
})
