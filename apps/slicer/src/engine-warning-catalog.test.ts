import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText } from '@printstream/shared'
import { recogniseEngineWarningText, sliceInfoWarningMessage } from './engine-warning-catalog.js'

/** The recognised warnings as English, plus the text nothing recognised. */
function recognise(raw: string): { english: string[]; rest: string } {
  const { messages, rest } = recogniseEngineWarningText(raw)
  return { english: messages.map((message) => renderText('en-US', message)), rest }
}

// Engine texts as BambuStudio v02.09.02.65 builds them (the CLI loads no translation, so always
// English), each with the values the engine substitutes.
const RECOGNISED: Array<[engine: string, ours: string]> = [
  [
    'It seems object Cube has floating regions. Please re-orient the object or enable support generation.',
    '“Cube” has parts that start in mid-air, which will not print cleanly. Turn on “Enable support” or rotate the object.'
  ],
  [
    'It seems object Wing.has dots has floating cantilever. Please re-orient the object or enable support generation.',
    '“Wing.has dots” has a part that sticks out sideways with nothing under it. Turn on “Enable support” or rotate the object.'
  ],
  [
    'It seems object Arch has large overhangs. Please re-orient the object or enable support generation.',
    '“Arch” has large overhangs that may droop. Turn on “Enable support” or rotate the object.'
  ],
  [
    'Unsupported overhangs were detected.\nModel "Hook" has 1 overhang region(s) that could not get support. Try adjusting the support settings or re-orienting the object.',
    'Support could not reach 1 overhang on “Hook”, so it may droop. Adjust the support settings or rotate the object.'
  ],
  [
    'Unsupported overhangs were detected.\nModel "Hook" has 4 overhang region(s). Because "Support on build plate only" is enabled, supports cannot grow down to the build plate. Try turning this option off.',
    'Support could not reach 4 overhangs on “Hook”, because “On build plate only” is on. Turn it off so support can rest on the model.'
  ],
  [
    'The variable layer height profile has been reset because some layer heights exceed the allowed range of the current nozzle.',
    'The variable layer heights were reset, because some were outside what this nozzle can print. The object prints with its normal layer height.'
  ],
  [
    'Shrinkage compensation does not take effect on color-painted models.',
    'Shrinkage compensation is not applied to objects painted in several colours, so they may print slightly smaller than designed.'
  ],
  [
    "An object's XY size compensation will not be used because it is also color-painted.\nXY Size compensation can not be combined with color-painting.",
    '“X-Y hole compensation” and “X-Y contour compensation” are not applied to objects painted in several colours.'
  ],
  [
    'An object has enabled XY Size compensation which will not be used because it is also fuzzy skin painted.\nXY Size compensation cannot be combined with fuzzy skin painting.\nObject name: Grip',
    '“X-Y hole compensation” and “X-Y contour compensation” are not applied to “Grip”, because it has painted fuzzy skin.'
  ],
  [
    'Prime tower is required for clumping detection; otherwise, there may be flaws on the model.',
    'Clumping detection works best with a prime tower. Turn on “Enable” under Prime tower, or the model may show small flaws.'
  ],
  [
    'When the infill pattern is 3D Honeycomb, Honeycomb, or Gyroid, the printer produces significant vibration and noise when printing at high acceleration. It is recommended to reduce the infill acceleration.',
    'This infill pattern makes the printer shake and get loud at high acceleration. Set Sparse infill acceleration to 40% or less for a quieter print.'
  ]
]

test('every known engine warning is reworded, with its object name and count', () => {
  for (const [engine, ours] of RECOGNISED) {
    assert.deepEqual(recognise(engine), { english: [ours], rest: '' }, engine)
  }
})

test('text around a recognised warning is kept for showing as written', () => {
  const result = recognise('Something else first. Shrinkage compensation does not take effect on color-painted models. And a tail')
  assert.equal(result.english.length, 1)
  assert.equal(result.rest, 'Something else first. And a tail')
})

test('warnings are returned in the order the engine wrote them', () => {
  const result = recognise([
    'Support enforcers are used but support is not enabled. Please enable support.',
    'Prime Tower is too close to others, and collisions may be caused.'
  ].join('\n'))
  assert.deepEqual(result.english, [
    'Support was painted onto a model, but support is off, so none will print. Turn on “Enable support”.',
    'The prime tower is very close to an object, so the nozzle may hit it. Move them further apart.'
  ])
  assert.equal(result.rest, '')
})

test('an over-long object name is shortened, not passed through whole', () => {
  const { messages } = recogniseEngineWarningText(`It seems object ${'n'.repeat(500)} has large overhangs. Please re-orient the object or enable support generation.`)
  assert.ok(String(messages[0]?.params?.object).length <= 80)
})

test('slice_info codes: known ones have a sentence, unknown is null', () => {
  assert.ok(sliceInfoWarningMessage('the_actual_nozzle_hrc_smaller_than_the_required_nozzle_hrc'))
  assert.equal(sliceInfoWarningMessage('bed_temperature_too_high_than_filament'), null)
})
