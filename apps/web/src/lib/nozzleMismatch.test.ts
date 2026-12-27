import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isUnverifiedNozzle } from './nozzleMismatch'

test('a hotend that is not there is refused, not also called allowed with an unknown size', () => {
  const issue = { extruderId: 0, hotendAddress: 3, requiredDiameter: '0.4', selectedDiameter: null }
  const missing = { kind: 'hotendMissing', filamentId: 2, hotendAddress: 3 } as const
  assert.equal(isUnverifiedNozzle(issue, []), true)
  assert.equal(isUnverifiedNozzle(issue, [missing]), false)
  assert.equal(isUnverifiedNozzle(issue, [{ ...missing, hotendAddress: 4 }]), true, 'another hotend says nothing about this one')
  assert.equal(isUnverifiedNozzle({ ...issue, selectedDiameter: '0.6' }, []), false, 'a known other size is refused elsewhere')
})
