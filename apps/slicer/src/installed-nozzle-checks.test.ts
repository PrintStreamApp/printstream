import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { InstalledNozzleLayout } from '@printstream/shared/three-mf'
import { assertNozzlesPrintMaterials, assertResultUsesInstalledNozzles, readFilamentPresetProfiles } from './installed-nozzle-checks.js'

const pla = (count: number) => ({
  printer_model: 'Bambu Lab H3C',
  filament_settings_id: Array.from({ length: count }, () => 'Bambu PLA Basic @BBL H3C'),
  filament_colour: Array.from({ length: count }, () => '#111111'),
  filament_vendor: Array.from({ length: count }, () => 'Bambu Lab'),
  filament_extruder_variant: Array.from({ length: count }, () => ['Direct Drive Standard', 'Direct Drive High Flow']).flat(),
  filament_self_index: Array.from({ length: count }, (_unused, slot) => [String(slot + 1), String(slot + 1)]).flat()
})

/** Two objects on plate 1 printing filaments 1 and 2; filament 3 is in the project and unused. */
const modelSettings = '<config>'
  + '<object id="1"><metadata key="extruder" value="1"/></object>'
  + '<object id="2"><metadata key="extruder" value="2"/></object>'
  + '<plate><metadata key="plater_id" value="1"/>'
  + '<model_instance><metadata key="object_id" value="1"/></model_instance>'
  + '<model_instance><metadata key="object_id" value="2"/></model_instance>'
  + '</plate></config>'

const rack = (flows: InstalledNozzleLayout['flows'], sizes?: string[]): InstalledNozzleLayout =>
  ({ counts: [flows.length], flows, sizes: sizes ?? flows.map(() => '0.4'), amsNozzleIndex: null })

// Review slice 7: an H3C with one TPU285 hotend and three PLA filaments sliced with exit 0, onto
// two Standard hotends the printer does not have.
test('a material no installed hotend can print is refused before slicing', () => {
  const check = (layout: InstalledNozzleLayout | null, projectSettings: Record<string, unknown> = pla(3)) =>
    assertNozzlesPrintMaterials({ projectSettings, modelSettingsXml: modelSettings, layout, plate: 1 })

  assert.throws(() => check(rack(['tpu-285'])), /installed hotends can print material 1 \(Bambu PLA Basic @BBL H3C\)/)
  assert.doesNotThrow(() => check(rack(['tpu-285', 'high'])))
  assert.doesNotThrow(() => check(null), 'an unknown rack refuses nothing')

  // Only a material the plate prints counts: slot 3 is the one that fits no hotend here.
  const tpuLast = { ...pla(3), filament_extruder_variant: [...pla(2).filament_extruder_variant, 'Direct Drive TPU285'], filament_self_index: ['1', '1', '2', '2', '3'] }
  assert.doesNotThrow(() => check(rack(['standard']), tpuLast))
})

test('more materials than hotends is not refused: the engine shares hotends of a kind the printer has', () => {
  // Review slice 8: three hotends, five materials. The result lists five nozzles, two of them added.
  const sliceInfo = '<config><plate>'
    + [0, 1, 2, 3, 4].map((id) => `<nozzle id="${id}" extruder_id="1" nozzle_diameter="0.4" volume_type="Standard"/>`).join('')
    + '</plate></config>'
  assert.doesNotThrow(() => assertResultUsesInstalledNozzles(sliceInfo, rack(['standard', 'high', 'standard'])))
})

test('a result that prints with a kind of hotend the printer lacks is failed, not handed back', () => {
  const sliceInfo = (size: string, flow: string, extruder = 1) =>
    `<config><plate><nozzle id="1" extruder_id="${extruder}" nozzle_diameter="${size}" volume_type="${flow}"/></plate></config>`

  assert.throws(() => assertResultUsesInstalledNozzles(sliceInfo('0.4', 'Standard'), rack(['tpu-285'])), /needs a 0\.4 mm, Standard flow hotend/)
  assert.throws(() => assertResultUsesInstalledNozzles(sliceInfo('0.6', 'Standard'), rack(['standard'])), /0\.6 mm/)
  assert.doesNotThrow(() => assertResultUsesInstalledNozzles(sliceInfo('0.40', 'Standard'), rack(['standard'])))
  assert.doesNotThrow(() => assertResultUsesInstalledNozzles(sliceInfo('0.4', 'Hybrid'), rack(['standard'])), 'a record that names no flow says nothing')
  assert.doesNotThrow(() => assertResultUsesInstalledNozzles(sliceInfo('0.4', 'Standard'), null), 'an unknown rack fails nothing')

  // H2C: the left nozzle is extruder 1, the rack extruder 2. A High Flow hotend on the left does not exist.
  const h2c: InstalledNozzleLayout = { counts: [1, 2], sizes: ['0.4', '0.4', '0.4'], flows: ['standard', 'high', 'standard'], amsNozzleIndex: null }
  assert.throws(() => assertResultUsesInstalledNozzles(sliceInfo('0.4', 'High Flow', 1), h2c))
  assert.doesNotThrow(() => assertResultUsesInstalledNozzles(sliceInfo('0.4', 'High Flow', 2), h2c))
})

test('without a rack, a material no nozzle flow of the project can print is refused', () => {
  const h2d = (nozzle_volume_type: string[] | undefined, filament_extruder_variant: string[] | undefined = ['Direct Drive TPU High Flow']) => ({
    nozzle_diameter: ['0.4', '0.4'], physical_extruder_map: ['1', '0'], extruder_max_nozzle_count: ['1', '1'], nozzle_volume_type,
    filament_settings_id: ['Bambu TPU 85A @BBL H2D 0.4 nozzle'], filament_colour: ['#111111'], filament_vendor: ['Bambu Lab'],
    filament_extruder_variant, filament_self_index: filament_extruder_variant?.map(() => '1')
  })
  const xml = modelSettings.replace('key="extruder" value="2"', 'key="extruder" value="1"')
  const check = (projectSettings: Record<string, unknown>, groupedByHand = false) =>
    assertNozzlesPrintMaterials({ projectSettings, modelSettingsXml: xml, layout: null, groupedByHand, plate: 1 })

  assert.throws(() => check(h2d(['Standard', 'High Flow'])), /nozzle flow being sliced for cannot print material 1 \(Bambu TPU 85A/)
  assert.throws(() => check(h2d(undefined)), /nozzle flow/, 'a project that states none is sliced at Standard')
  assert.throws(() => check(h2d(['Standard'])), /nozzle flow/, 'the engine exports one entry for two extruders')
  assert.doesNotThrow(() => check(h2d(['Standard', 'TPU High Flow'])))
  assert.doesNotThrow(() => check(h2d(['Standard', 'Standard']), true), 'a hand-made grouping is judged per nozzle elsewhere')
  assert.doesNotThrow(() => check({ ...h2d(['Standard', 'Standard']), filament_extruder_variant: undefined }), 'a project that lists no variants says nothing')
  assert.doesNotThrow(() => check({ ...h2d(['Standard', 'Standard']), filament_vendor: ['Generic'] }), 'another vendor may list only some')

  // X1C and A1, as their stock PLA lists them.
  const single = (variants: string[], flow: string) => ({ ...h2d([flow], variants), nozzle_diameter: ['0.4'], physical_extruder_map: ['0'], extruder_max_nozzle_count: ['1'] })
  assert.doesNotThrow(() => check(single(['Direct Drive Standard', 'Direct Drive High Flow'], 'High Flow')))
  assert.doesNotThrow(() => check(single(['Direct Drive Standard'], 'Standard')))
})

// A project moved to a machine lists every variant of it for each filament, so its rows accept all.
test('a system preset is judged by what it says itself, not by the rows a retarget wrote', async (context) => {
  const profileDir = await mkdtemp(path.join(tmpdir(), 'filament-presets-'))
  context.after(() => rm(profileDir, { recursive: true, force: true }))
  await mkdir(path.join(profileDir, 'filament_full'))
  const name = 'Bambu TPU 85A @BBL H2D 0.4 nozzle'
  await writeFile(path.join(profileDir, 'filament_full', `${name}.json`), JSON.stringify({ filament_vendor: ['Bambu Lab'], filament_extruder_variant: ['Direct Drive TPU High Flow'] }))
  const settings = {
    nozzle_diameter: ['0.4', '0.4'], physical_extruder_map: ['1', '0'], extruder_max_nozzle_count: ['1', '1'], nozzle_volume_type: ['Standard', 'High Flow'],
    filament_settings_id: ['Bambu TPU 85A', 'Mine'], filament_colour: ['#1', '#2'], filament_vendor: ['Bambu Lab', 'Bambu Lab'],
    filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive TPU High Flow', 'Direct Drive Standard', 'Direct Drive TPU High Flow'], filament_self_index: ['1', '1', '2', '2']
  }
  const files = [
    { id: 'tpu', source: 'builtin' as const, kind: 'filament' as const, name },
    { id: 'own', source: 'custom' as const, kind: 'filament' as const, name, content: '{}' }
  ]
  const read = (filaments: Array<{ projectFilamentId: number; profileId?: string }>, names = settings.filament_settings_id) =>
    readFilamentPresetProfiles({ settings: { ...settings, filament_settings_id: names }, profileDir, profileFiles: files, filaments })

  const presets = await read([{ projectFilamentId: 1, profileId: 'tpu' }, { projectFilamentId: 2, profileId: 'own' }])
  assert.deepEqual([...presets.keys()], [1], "a user's own preset is left to the project")
  assert.deepEqual([...(await read([], [name, 'Mine'])).keys()], [1], 'the name in the project will do')
  const check = (withPresets: typeof presets | undefined, nozzle_volume_type = settings.nozzle_volume_type) =>
    assertNozzlesPrintMaterials({ projectSettings: { ...settings, nozzle_volume_type }, modelSettingsXml: modelSettings, layout: null, presets: withPresets, plate: 1 })
  assert.doesNotThrow(() => check(undefined), 'the rows alone accept it')
  assert.throws(() => check(presets), /cannot print material 1/)
  assert.doesNotThrow(() => check(presets, ['Standard', 'TPU High Flow']))
})
