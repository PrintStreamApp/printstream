import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText } from './messages/catalogs.js'
import { zodErrorText } from './messages/validation.js'
import { maintenanceCustomTaskRequestSchema, maintenanceTaskPatchRequestSchema } from './printer-maintenance-contracts.js'

/** Parses one interval through both requests that can set it, and returns the two results. */
function parseBoth(intervals: Record<string, number | null>) {
  return [
    maintenanceTaskPatchRequestSchema.safeParse(intervals),
    maintenanceCustomTaskRequestSchema.safeParse({ title: 'Clean the fan', ...intervals })
  ]
}

test('days and print hours refuse a fraction, with a sentence that names both', () => {
  // The database would store 0.5 as 0, an interval that never comes due.
  for (const field of ['intervalDays', 'intervalPrintHours']) {
    for (const value of [0.5, 1.5]) {
      for (const parsed of parseBoth({ [field]: value })) {
        assert.equal(parsed.success, false, `${field} ${value}`)
        assert.equal(renderText('en-US', zodErrorText(parsed.error)), 'Days and print hours must be whole numbers.')
      }
    }
  }
})

test('whole intervals, cleared ones and fractional kilograms are accepted', () => {
  for (const parsed of parseBoth({ intervalDays: 30, intervalPrintHours: 1, intervalFilamentKilograms: 1.5 })) {
    assert.equal(parsed.success, true)
    assert.equal(parsed.data?.intervalFilamentKilograms, 1.5)
  }
  for (const parsed of parseBoth({ intervalDays: null, intervalPrintHours: null, intervalFilamentKilograms: null })) {
    assert.equal(parsed.success, true)
  }
})
