import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyLocale } from '../../localization/i18n'
import { formatPrintHourInterval, formatPrintHourIntervalInline } from './maintenancePresentation'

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
