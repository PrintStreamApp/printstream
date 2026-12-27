import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrinterPressureAdvanceProfile } from '@printstream/shared'
import { findSavedPressureAdvanceProfile, pressureAdvanceDraftProblems, profileWithSameName } from './pressureAdvanceProfileDraft'

const profile = (caliIdx: number, name: string | null, kValue = 0.02): PrinterPressureAdvanceProfile => ({
  caliIdx, name, kValue, filamentId: 'GFA00', settingId: '', nCoef: 1.4, nozzleDiameter: '0.4', confidence: 0, nozzleId: 'HS00-0.4'
})

test('a draft needs a name of at most 40 characters and a K value above 0 and below 2', () => {
  const problems = (name: string, kValue: string) => pressureAdvanceDraftProblems({ name, kValue }, [], null)
  assert.deepEqual(problems('Mine', '0.025'), { name: null, kValue: null })
  assert.deepEqual(problems('  ', ''), { name: 'missing', kValue: 'missing' })
  assert.deepEqual(problems('x'.repeat(40), '1.999'), { name: null, kValue: null })
  assert.deepEqual(problems('x'.repeat(41), '2'), { name: 'too-long', kValue: 'out-of-range' })
  assert.deepEqual(['0', '-0.1', 'abc'].map((kValue) => problems('Mine', kValue).kValue), ['out-of-range', 'out-of-range', 'out-of-range'])
})

test('a taken name stops an edit, while a new profile may replace the one that has it', () => {
  const profiles = [profile(3, 'Mine'), profile(5, 'Other'), profile(6, null)]
  const draft = { name: ' Mine ', kValue: '0.02' }
  assert.equal(pressureAdvanceDraftProblems(draft, profiles, 5).name, 'taken')
  assert.equal(pressureAdvanceDraftProblems(draft, profiles, 3).name, null)
  assert.equal(pressureAdvanceDraftProblems(draft, profiles, null).name, null)
  assert.equal(profileWithSameName('Mine', profiles, null)?.caliIdx, 3)
  assert.equal(profileWithSameName('New', profiles, null), null)
})

test('a saved profile is found under its own index first, then as the newest match', () => {
  const saved = { filamentId: 'GFA00', name: 'Mine', kValue: 0.025, replacedCaliIdx: null }
  const profiles = [profile(3, 'Mine', 0.025), profile(9, 'Mine ', 0.0252), profile(10, 'Mine', 0.03)]
  assert.equal(findSavedPressureAdvanceProfile(profiles, saved)?.caliIdx, 9)
  assert.equal(findSavedPressureAdvanceProfile(profiles, { ...saved, replacedCaliIdx: 3 })?.caliIdx, 3)
  assert.equal(findSavedPressureAdvanceProfile(profiles, { ...saved, kValue: 0.04 }), null)
  assert.equal(findSavedPressureAdvanceProfile(profiles, { ...saved, filamentId: 'GFG02' }), null)
})
