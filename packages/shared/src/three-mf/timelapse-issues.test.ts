import assert from 'node:assert/strict'
import test from 'node:test'
import { buildThreeMfIndex } from './index-parser.js'
import { toThreeMfIndexDto } from './index-dto.js'
import { bridgeLibraryThreeMfIndexSchema } from '../bridge-runtime.js'

/** One sliced plate with the warnings as BambuStudio writes them, space before `=` included. */
function slicedPlate(index: number, warnings: Array<[msg: string, code: string]>): string {
  const tags = warnings.map(([msg, code]) => `<warning msg="${msg}" level="1" error_code ="${code}"  />`).join('\n')
  return `<plate><metadata key="index" value="${index}"/><metadata key="prediction" value="60"/>
    <filament id="1" type="PLA" color="#FFFFFF" used_m="1" used_g="3"/>${tags}</plate>`
}

function issuesOf(...plates: string[]) {
  const index = buildThreeMfIndex(`<config>${plates.join('')}</config>`, null)
  // Through the bridge contract and the web's shape, either of which can drop a field silently.
  return toThreeMfIndexDto(bridgeLibraryThreeMfIndexSchema.parse(index)).plates.map((plate) => plate.timelapseIssues)
}

test('a sliced plate says what the slice means for recording a timelapse', () => {
  assert.deepEqual(issuesOf(
    // The engine writes this one twice, once per firmware generation.
    slicedPlate(1, [['not_support_traditional_timelapse', '10018003'], ['not_support_traditional_timelapse', '1000C003']]),
    slicedPlate(2, [['not_generate_timelapse', '10014001']]),
    slicedPlate(3, [['not_generate_timelapse', '10014002'], ['smooth_timelapse_without_prime_tower', '10018004']]),
    slicedPlate(4, [['not_generate_timelapse', '99999999'], ['the_actual_nozzle_hrc_smaller_than_the_required_nozzle_hrc', '1000C001']])
  ), [
    ['surfaceMarks'],
    ['noVideoSpiralVase'],
    ['noVideoByObject', 'smoothNeedsTower'],
    ['noVideo']
  ])
})

test('a plate without timelapse warnings says nothing', () => {
  assert.deepEqual(issuesOf(slicedPlate(1, []), slicedPlate(2, [['bed_temperature_too_high_than_filament', '1000C001']])), [undefined, undefined])
})
