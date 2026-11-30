import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gcodeFeatureLabel } from './gcodeFeatureLabels'
import { GCODE_FEATURE_NAMES, GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'

test('every feature role has a shown name, matching the parser label in English', () => {
  for (const index of Object.values(GCODE_FEATURE_ROLES)) {
    assert.equal(gcodeFeatureLabel(index), GCODE_FEATURE_NAMES[index])
  }
})

test('an index outside the role table reads as Other', () => {
  assert.equal(gcodeFeatureLabel(999), 'Other')
})
