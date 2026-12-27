import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { createReminderChangeDetector } from './maintenanceReminders'

function status(printerId: string, ...codes: string[]): Pick<PrinterStatus, 'printerId' | 'hmsErrors'> {
  return { printerId, hmsErrors: codes.map((code) => ({ code, message: null })) as PrinterStatus['hmsErrors'] }
}

test('a printer that starts or stops asking for a job is noticed once', () => {
  const changed = createReminderChangeDetector()
  assert.equal(changed(status('a')), false)
  assert.equal(changed(status('a', '0501040000030002')), true)
  assert.equal(changed(status('a', '0501040000030002')), false)
  assert.equal(changed(status('b')), false)
  assert.equal(changed(status('a')), true)
})

test('other printer messages do not refresh the list', () => {
  const changed = createReminderChangeDetector()
  assert.equal(changed(status('a', '0C0003000002001C')), false)
})
