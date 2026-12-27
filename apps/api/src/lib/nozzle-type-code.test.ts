import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nozzleSizeInTypeCode, parseRackToolType, parseToolheadNozzleType } from './nozzle-type-code.js'

test('every type string an older printer sends still means a nozzle', () => {
  const names = ['hardened_steel', 'stainless_steel', 'tungsten_carbide', 'brass', 'E3D', 'undefine', 'Hardened_Steel']
  const codes = ['HS00', 'HS01', 'HS05', 'HH00', 'HH01', 'HA00', 'HX01', 'HE01', 'HU00', 'HT01', 'HB01', 'hs01', 'HS01-0.4', 'N/A']
  for (const type of [...names, ...codes]) assert.equal(parseRackToolType(type)?.tool, 'nozzle', type)
})

test('the first letter says what the tool is, and the flow letter counts for a nozzle only', () => {
  const read = (type: string) => {
    const { tool, flow, material } = parseRackToolType(type)!
    return [tool, flow, material]
  }
  // BambuStudio's `s_parse_nozzle_type`: C is a cut tool (E a pen), L a laser, F a fan.
  assert.deepEqual(read('CA01'), ['cutter', null, null])
  assert.deepEqual(read('CP00'), ['cutter', null, null])
  assert.deepEqual(read('CU00'), ['cutter', null, null])
  assert.deepEqual(read('C000'), ['cutter', null, null])
  assert.deepEqual(read('CE00'), ['pen', null, null])
  assert.deepEqual(read('LS01-0.4'), ['laser', null, null])
  assert.deepEqual(read('FH01'), ['fan', null, null])
  assert.deepEqual(read('XH01'), ['other', null, null])
  assert.deepEqual(read('HS'), ['other', null, null], 'too short to be a code')
  assert.deepEqual(read('HH01'), ['nozzle', 'high', 'hardened-steel'])
  assert.deepEqual(read('HT05-0.6'), ['nozzle', 'tpu-285', 'tungsten-carbide'])
  assert.deepEqual(read('HZ99'), ['nozzle', null, null], 'a nozzle of a kind we do not know')
  assert.deepEqual(read('stainless_steel'), ['nozzle', null, 'stainless-steel'])
  // A nozzle the printer cannot name has nothing to file a profile under.
  assert.deepEqual(parseRackToolType('N/A'), { tool: 'nozzle', typeCode: null, material: null, flow: null })
  assert.equal(parseRackToolType('CE00-0.4')?.typeCode, 'CE00')
  for (const missing of [undefined, null, '', '  ', 5]) assert.equal(parseRackToolType(missing), null)
})

test('a toolhead nozzle publishes what it always did for the legacy names', () => {
  // `stainless_steel` must not be read by its second letter: T is the 2.85 mm TPU hotend, which
  // forbids every ordinary filament.
  assert.deepEqual(parseToolheadNozzleType('stainless_steel'), { typeCode: 'STAINLESS_STEEL', material: null, flow: null })
  assert.deepEqual(parseToolheadNozzleType('hardened_steel'), { typeCode: 'HARDENED_STEEL', material: null, flow: 'standard' })
  assert.deepEqual(parseToolheadNozzleType('tungsten_carbide'), { typeCode: 'TUNGSTEN_CARBIDE', material: null, flow: null })
  assert.deepEqual(parseToolheadNozzleType('brass'), { typeCode: 'BRASS', material: null, flow: null })
  assert.deepEqual(parseToolheadNozzleType('HS01'), { typeCode: 'HS01', material: 'hardened-steel', flow: 'standard' })
  assert.deepEqual(parseToolheadNozzleType('HH00'), { typeCode: 'HH00', material: 'stainless-steel', flow: 'high' })
  assert.equal(parseToolheadNozzleType(''), null)
})

test('a size written into the code is read from it', () => {
  assert.equal(nozzleSizeInTypeCode('HS01-0.4'), '0.4')
  assert.equal(nozzleSizeInTypeCode('HS01'), null)
  assert.equal(nozzleSizeInTypeCode(undefined), null)
})
