import assert from 'node:assert/strict'
import test from 'node:test'
import { renderText, text } from '@printstream/shared'
import { boundPlateFailures, failedOnItsPlate, plateFailureReason } from './plate-failure.js'

test('only the engine codes about a plate let the other plates go on', () => {
  const failed = (code: number) => failedOnItsPlate(`run found error, return ${code}, exit...`, 256 + code)
  // Toolpaths out of reach, an object over the edge, a material no nozzle can take.
  assert.deepEqual([-102, -52, -66].map(failed), [true, true, true])
  // A preset that does not fit the printer, an unreadable file, the slice cache's disk errors.
  assert.deepEqual([-17, -6, -53, -57].map(failed), [false, false, false, false])
  // A signal death says nothing about the plate by itself.
  assert.equal(failedOnItsPlate('', 139), false)
})

test('a plate’s reason leaves out the exit code and an engine line that only names the plate', () => {
  const explained = text('slicer.cli-exit.exited-explained', { code: 154, detail: text('slicer.cli-exit.code-102') })
  const failure = text('slicer.cli-exit.with-engine-line', { message: explained, engine: 'plate 1: found gcode unprintable! gcode_result->gcode_check_result.error_code = 1' })
  assert.deepEqual(plateFailureReason(failure), text('slicer.cli-exit.code-102'))

  // An engine line that says more is kept.
  const detailed = text('slicer.cli-exit.with-engine-line', { message: explained, engine: 'Object Bridge collides' })
  assert.match(renderText('en-US', plateFailureReason(detailed)), /^Toolpaths ended up in an area.*Object Bridge collides/)
})

test('every failed plate is named, and the reasons stay within the response header', () => {
  const reason = text('slicer.cli-exit.code-101')
  const failures = boundPlateFailures(Array.from({ length: 30 }, (_, index) => ({ plate: index + 1, reason })))
  assert.equal(failures.length, 30)
  assert.deepEqual(failures[0], { plate: 1, text: renderText('en-US', reason), message: reason })
  assert.deepEqual(failures.at(-1), { plate: 30 })
  assert.ok(Buffer.byteLength(JSON.stringify(failures)) < 2_600)
})
