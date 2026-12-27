import assert from 'node:assert/strict'
import { test } from 'node:test'
import { colorDistance, studioColorDistance } from './color-distance.js'

test("BambuStudio's distance is CIE76 with its own constants", () => {
  // Worked out from `ColorSpaceConvert.cpp`; one decimal is all the mapper's order depends on.
  const round = (value: number) => Math.round(value * 10) / 10
  assert.equal(round(studioColorDistance('#8B0000', '#A8ADB4')), 80.7)
  assert.equal(round(studioColorDistance('#FF0000', '#F5F5F3')), 112.8)
  assert.equal(studioColorDistance('#123456', '#123456FF'), 0)
  assert.equal(studioColorDistance('nope', '#000000'), Number.POSITIVE_INFINITY)
})

test('the two distances rank the walkthrough reds differently, which is why the mapper keeps Studio\'s', () => {
  const darkToGray = studioColorDistance('#8B0000', '#A8ADB4')
  const redToGray = studioColorDistance('#FF0000', '#A8ADB4')
  assert.ok(darkToGray < redToGray)
  assert.ok(colorDistance('#FF0000', '#A8ADB4') < colorDistance('#8B0000', '#A8ADB4'))
})
