process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { printerCommandSchema, renderText } from '@printstream/shared'

const { HttpError } = await import('./http-error.js')
const { validateCalibrationCommand } = await import('./printer-command-policy.js')

/** Parses a calibrate command with the given calibrations requested. */
function calibrate(flags: Record<string, boolean>) {
  const command = printerCommandSchema.parse({ type: 'calibrate', ...flags })
  assert.equal(command.type, 'calibrate')
  return command as Extract<typeof command, { type: 'calibrate' }>
}

/** Runs the check and returns the HttpError it throws. */
function refusal(model: string, flags: Record<string, boolean>) {
  try {
    validateCalibrationCommand(model, calibrate(flags))
  } catch (error) {
    assert.ok(error instanceof HttpError)
    return error
  }
  assert.fail('expected the calibrate command to be refused')
}

test('supported calibrations pass', () => {
  assert.doesNotThrow(() => validateCalibrationCommand('X1C', calibrate({ xcam: true, bedLeveling: true })))
})

test('one unsupported calibration is named in the singular', () => {
  const error = refusal('X1C', { bedLeveling: true, nozzleOffset: true })
  assert.equal(error.statusCode, 400)
  assert.deepEqual(error.text, {
    key: 'error.printer-commands.calibrations-not-supported',
    params: { count: 1, names: [{ key: 'printer.dialogs.calibrate-nozzle-offset' }], model: 'X1C' }
  })
  assert.equal(error.message, 'Nozzle offset calibration is not supported on X1C.')
})

test('several unsupported calibrations are passed as a list of catalog names, in dialog order', () => {
  const error = refusal('X1C', { nozzleClumping: true, nozzleOffset: true, highTempHeatbed: true })
  assert.equal(error.text?.key, 'error.printer-commands.calibrations-not-supported')
  assert.equal(error.text?.params?.count, 3)
  assert.deepEqual(error.text?.params?.names, [
    { key: 'printer.dialogs.calibrate-nozzle-offset' },
    { key: 'printer.dialogs.calibrate-high-temp-bed' },
    { key: 'printer.dialogs.calibrate-nozzle-clumping' }
  ])
  // The list join is the shared formatter's; only the plural form is asserted here.
  assert.match(renderText('en-US', error.text!), /^Nozzle offset calibration.+Nozzle clumping detection are not supported on X1C\.$/)
})
