import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MaintenanceTaskDto } from '@printstream/shared'
import { applyLocale } from '../../localization/i18n'
import { formatDueSummary, formatIntervals, formatPrintHourInterval, formatPrintHourIntervalInline } from './maintenancePresentation'

test('exactly one print hour has its own wording, like Daily and Weekly', () => {
  assert.equal(formatPrintHourInterval(1), 'Every print hour')
  assert.equal(formatPrintHourIntervalInline(1), 'every print hour')
  assert.equal(formatPrintHourInterval(50), 'Every 50 print hours')
  assert.equal(formatPrintHourIntervalInline(50), 'every 50 print hours')
})

test('a fractional interval keeps its count where the singular form also covers fractions', async () => {
  try {
    await applyLocale('fr-FR')
    // French uses the singular plural form for 1.5, so only exactly 1 may drop the count.
    assert.equal(formatPrintHourInterval(1), 'Toutes les heures d’impression')
    assert.match(formatPrintHourInterval(1.5), /^Toutes les 1[.,]5\s?heure d’impression$/)
  } finally {
    await applyLocale('en-US')
  }
})

test('a task without an interval shows when it was last done, and promises no tracking', () => {
  const task = {
    status: 'not-logged', printerRequested: false, dueAt: null, lastCompletedAt: null, triggers: [],
    intervals: { days: null, printHours: null, filamentKilograms: null }
  } as unknown as MaintenanceTaskDto
  assert.equal(formatIntervals(task), 'No interval set')
  assert.equal(formatDueSummary(task), null)
  assert.match(formatDueSummary({ ...task, status: 'ok', lastCompletedAt: '2026-12-20T15:00:00.000Z' })!, /^Last marked done .*20/)
  assert.equal(formatDueSummary({ ...task, intervals: { ...task.intervals, days: 30 } }), 'Mark it done to start tracking')
})

test('a job the printer asks for shows when it was last marked done', () => {
  const task = { status: 'due', printerRequested: true, lastCompletedAt: null, dueAt: null, triggers: [] } as unknown as MaintenanceTaskDto
  assert.equal(formatDueSummary(task), 'The printer is asking for this')
  assert.match(formatDueSummary({ ...task, lastCompletedAt: '2026-12-20T15:00:00.000Z' })!, /^The printer is asking for this \(last marked done .*20.*\)$/)
})
