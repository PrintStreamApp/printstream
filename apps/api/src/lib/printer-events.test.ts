import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PRINTER_EVENT_MAX_LISTENERS, PrinterEventBus, printerEvents } from './printer-events.js'

test('the shared printer event bus has room for its startup subscribers', () => {
  // About a dozen modules subscribe to `status` at startup; Node's default of 10 warned falsely.
  assert.equal(printerEvents.getMaxListeners(), PRINTER_EVENT_MAX_LISTENERS)
  assert.ok(PRINTER_EVENT_MAX_LISTENERS > 10)
})

test('every new printer event bus gets the same listener ceiling', () => {
  assert.equal(new PrinterEventBus().getMaxListeners(), PRINTER_EVENT_MAX_LISTENERS)
})
