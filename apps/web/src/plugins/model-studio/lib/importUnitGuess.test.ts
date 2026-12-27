import assert from 'node:assert/strict'
import { test } from 'node:test'
import { meshVolume } from '@printstream/shared/three-mf'
import { likelyImportUnit } from './importUnitGuess'
import { primitiveTriangleSoup } from './primitives'

test('a model too small to be in millimetres is guessed as inches or metres', () => {
  assert.equal(likelyImportUnit({ format: 'stl', volume: 2 }), 'inch')
  assert.equal(likelyImportUnit({ format: 'obj', volume: 0.0005 }), 'meter')
  assert.equal(likelyImportUnit({ format: 'amf', volume: 2 }), 'inch', 'an AMF may leave its unit out')
  assert.equal(likelyImportUnit({ format: 'stl', volume: 8 }), null)
})

test('nothing is guessed for a format that states its unit, or a mesh that encloses nothing', () => {
  assert.equal(likelyImportUnit({ format: 'step', volume: 2 }), null)
  assert.equal(likelyImportUnit({ format: 'stl', volume: 0 }), null)
  assert.equal(likelyImportUnit({ format: 'stl' }), null)
})

test('a volume does not depend on where the mesh sits or which way its faces point', () => {
  const soup = [...primitiveTriangleSoup('cube')]
  const indices = soup.slice(0, soup.length / 3).map((_, index) => index)
  const volume = meshVolume({ positions: soup, indices })
  assert.ok(volume > 0)
  const moved = soup.map((value) => value + 500)
  assert.ok(Math.abs(meshVolume({ positions: moved, indices: [...indices].reverse() }) - volume) < volume * 1e-6)
})
