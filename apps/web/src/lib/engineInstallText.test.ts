import assert from 'node:assert/strict'
import { test } from 'node:test'
import { engineInstallFailureReason, engineInstallProgressLabel } from './engineInstallText.js'

test('an install step reads from its catalog text, with the percentage when there is one', () => {
  const labelText = { key: 'slicer.engine-install.downloading-engine', params: { engine: 'Bambu Studio 2.3.0' } }
  assert.equal(engineInstallProgressLabel({ label: 'ignored', labelText }), 'Downloading Bambu Studio 2.3.0')
  assert.equal(engineInstallProgressLabel({ label: 'ignored', labelText, fraction: 0.42 }), 'Downloading Bambu Studio 2.3.0: 42%')
})

test('an older slicer service without catalog text shows its English', () => {
  assert.equal(engineInstallProgressLabel({ label: 'Unpacking', fraction: 0.5 }), 'Unpacking: 50%')
  assert.equal(engineInstallFailureReason({ error: 'disk full' }), 'disk full')
  assert.equal(engineInstallFailureReason({}), null)
})

test('the not-enough-space sizes come from the byte counts, so they follow the reader\'s number format', () => {
  const errorText = {
    key: 'slicer.engine-install.not-enough-space',
    params: { required: '1.7 GB', available: '0.4 GB', requiredBytes: 1_700_000_000, availableBytes: 412_000_000 }
  }
  const expected = `This engine needs about ${new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }).format(1.7)} GB free, and ${new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }).format(0.412)} GB is available.`
  assert.equal(engineInstallFailureReason({ error: 'ignored', errorText }), expected)
  // An older slicer sent only the formatted English values: shown as sent.
  const older = { key: 'slicer.engine-install.not-enough-space', params: { required: '1.7 GB', available: '0.4 GB' } }
  assert.equal(engineInstallFailureReason({ error: 'ignored', errorText: older }), 'This engine needs about 1.7 GB free, and 0.4 GB is available.')
})
