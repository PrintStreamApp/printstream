/** What the drying dialog and the card say about a unit, a fault above all. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AmsUnit } from '@printstream/shared'
import { amsDryingStateColor, formatAmsDryingPhaseDescription, formatAmsDryingPhaseLabel } from './amsDrying'

const unit = (over: Partial<AmsUnit>) => ({ dryingActive: true, dryingPhase: 'unknown', ...over }) as AmsUnit

test('a drying fault is named and red, never shown as cooling or as an ordinary cycle', () => {
  assert.deepEqual([formatAmsDryingPhaseLabel(unit({ dryingFault: 'error' })), amsDryingStateColor(unit({ dryingFault: 'error' }))], ['Drying error', 'danger'])
  assert.equal(formatAmsDryingPhaseLabel(unit({ dryingFault: 'heatOutOfControl' })), 'Heating fault')
  assert.match(formatAmsDryingPhaseDescription(unit({ dryingFault: 'heatOutOfControl' })), /cannot be stopped/)
  assert.deepEqual([formatAmsDryingPhaseLabel(unit({ dryingPhase: 'drying', dryingFault: null })), amsDryingStateColor(unit({}))], ['Drying', 'warning'])
  assert.equal(amsDryingStateColor(unit({ dryingActive: false, dryingPhase: 'cooling' })), 'neutral')
})
