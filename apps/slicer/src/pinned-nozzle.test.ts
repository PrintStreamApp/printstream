/**
 * A calibration test reaches the engine for the nozzle the user picked.
 *
 * The first tests run the service's own preparation, up to and including the engine's command line,
 * on the project the API really builds for a pressure advance tower. Only the engine is a stand-in:
 * it exports the settings BambuStudio 2.9.2.65 exports for the machine and records what it is told.
 * Real slices with 2.8.2.61 and 2.9.2.65 gave G-code for the pinned extruder and flow type.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createSlicingJobSchema, type SliceNotice, type SlicingInstalledNozzle, type SlicingNozzleInventory, type SlicingPresetFile, type SlicingToolhead } from '@printstream/shared'
import { pinProjectToNozzle, assertResultPrintsOnPinnedNozzle } from './pinned-nozzle.js'
import { slicerInputPolicy } from './prepared-input-policy.js'
import { runCli } from './slice-cli-runner.js'
import { SliceFailure } from './slice-failure.js'
import { prepareInputThreeMf } from './slice-input-preparation.js'
import type { RuntimeSlicerTarget } from './slicer-targets.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'
import { readZipEntryText, writeZip } from './zip-io.js'

const TWO_EXTRUDER_VARIANTS = ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive High Flow']

/** The nozzle-related part of what 2.9.2.65 exports for a stock H2D. Note the one-nozzle leftovers. */
const H2D_SETTINGS = {
  printable_area: ['0x0', '350x0', '350x320', '0x320'],
  layer_height: '0.2',
  nozzle_temperature: ['220'],
  nozzle_diameter: ['0.4', '0.4'],
  physical_extruder_map: ['1', '0'],
  extruder_max_nozzle_count: ['1', '1'],
  printer_extruder_id: ['1', '1', '2', '2'],
  printer_extruder_variant: TWO_EXTRUDER_VARIANTS,
  nozzle_volume_type: ['Standard', 'Standard'],
  extruder_nozzle_count: ['1'],
  extruder_nozzle_stats: [],
  filament_map: ['1'],
  filament_map_mode: 'Auto For Flush',
  filament_type: ['PLA'],
  filament_vendor: ['Bambu Lab'],
  filament_settings_id: ['Bambu PLA Basic @BBL H2D'],
  filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'],
  filament_self_index: ['1', '1'],
  filament_printable: ['3']
}

const H3C_SETTINGS = {
  ...H2D_SETTINGS,
  nozzle_diameter: ['0.6'],
  physical_extruder_map: ['0'],
  extruder_max_nozzle_count: ['9'],
  printer_extruder_id: ['1', '1'],
  printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'],
  nozzle_volume_type: ['Standard']
}

/** What the API makes for a pressure advance tower: its project on disk. */
async function buildCalibrationProject(outputPath: string, printerModel: string): Promise<void> {
  // Loaded by address, because the slicer does not depend on the API and only this test needs both.
  const { buildPressureAdvanceThreeMf } = await import(new URL('../../api/src/plugins/calibration/build-3mf.ts', import.meta.url).href) as {
    buildPressureAdvanceThreeMf: (input: { outputPath: string; printerModel: string; parameters: object }) => Promise<void>
  }
  await buildPressureAdvanceThreeMf({ outputPath, printerModel, parameters: { kind: 'pressureAdvance', startK: 0, endK: 0.02, step: 0.002 } })
}

/** An engine that exports `settings` when asked to, and otherwise keeps its arguments and its input. */
async function writeRecordingEngine(dir: string, settings: object): Promise<string> {
  await writeFile(path.join(dir, 'engine.cjs'), `
    const { copyFileSync, writeFileSync } = require('node:fs')
    const args = process.argv.slice(2)
    const exported = args.indexOf('--export-settings')
    if (exported >= 0) writeFileSync(args[exported + 1], ${JSON.stringify(JSON.stringify(settings))})
    else {
      writeFileSync(${JSON.stringify(path.join(dir, 'args.json'))}, JSON.stringify(args))
      copyFileSync(args.at(-1), ${JSON.stringify(path.join(dir, 'engine-input.3mf'))})
    }
  `)
  const cliPath = path.join(dir, 'engine.sh')
  await writeFile(cliPath, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'engine.cjs')}" "$@"\n`, { mode: 0o755 })
  return cliPath
}

/** Built-in presets by name, as the profile catalogue holds them. */
async function writePresets(profileDir: string): Promise<SlicingPresetFile[]> {
  const presets = [['machine', 'Machine'], ['process', 'Process'], ['filament', 'Filament']] as const
  for (const [kind, name] of presets) {
    await mkdir(path.join(profileDir, `${kind}_full`), { recursive: true })
    await writeFile(path.join(profileDir, `${kind}_full`, `${name}.json`), JSON.stringify({ type: kind, name, from: 'system', compatible_printers: ['Machine'] }))
  }
  return presets.map(([kind, name]) => ({ id: kind, source: 'builtin', kind, name }))
}

/** Take a calibration through the service up to the engine, and return what the engine was given. */
async function sliceCalibration(model: string, settings: object, pinnedNozzle: SlicingInstalledNozzle | undefined, options: { toolheads?: SlicingToolhead[]; nozzleInventory?: SlicingNozzleInventory | null } = {}) {
  const notices: SliceNotice[] = []
  const dir = await mkdtemp(path.join(tmpdir(), 'pinned-nozzle-'))
  try {
    const sourcePath = path.join(dir, 'input.3mf')
    await buildCalibrationProject(sourcePath, model)
    const profileDir = path.join(dir, 'profiles')
    const profileFiles = await writePresets(profileDir)
    const slicerTarget = {
      id: 'test', version: '2.9.2.65', cliPath: await writeRecordingEngine(dir, settings), cliArgsPrefix: [], profileDir,
      cliArgsTemplate: '--slice {plate} --outputdir {outputDir} {input}'
    } as unknown as RuntimeSlicerTarget
    const request = createSlicingJobSchema.parse({
      sourceFileId: 'file',
      plate: 1,
      target: {
        mode: 'realPrinter', printerId: 'printer', printerProfileId: 'machine', processProfileId: 'process',
        filamentMappings: [{ projectFilamentId: 1, source: 'manual', profileId: 'filament', ...(pinnedNozzle && model === 'H2D' ? { toolheadId: `nozzle-${pinnedNozzle.extruderId}` } : {}) }],
        pinnedNozzle
      }
    })

    const prepared = await prepareInputThreeMf({
      slicerTarget, inputPath: sourcePath, outputPath: path.join(dir, 'prepared.3mf'), request, profileFiles,
      stripEmbeddedProfileRefs: false, processSettingOverrides: {}, outputLines: []
    })
    await runCli({
      slicerTarget, inputPath: prepared.inputPath, outputPath: path.join(dir, 'out.gcode.3mf'), outputFileName: 'out.gcode.3mf',
      outputLines: [], plate: 1, profileFiles, processSettingOverrides: {}, machineSettingOverrides: {}, filamentSettingOverrides: {},
      perMaterialFilamentOverrides: {}, filamentSlots: request.target.filamentMappings ?? [], metadata: null, supportedFlags: new Set(),
      rewroteProjectSettings: prepared.rewroteProjectSettings, manualFilamentMap: prepared.manualFilamentMap,
      nozzleInventory: options.nozzleInventory ?? null, toolheads: options.toolheads, notices, pinnedNozzle: request.target.mode === 'realPrinter' ? request.target.pinnedNozzle : null,
      targetsRealPrinter: true, allowNewerProjectFile: false, inputPolicy: slicerInputPolicy(request), executionPrinterModel: model,
      bambuHomeDir: dir, bambuConfigDir: dir, bambuCacheDir: dir, bambuDataDir: dir, jobKey: 'pinned', jobTempDir: dir, maxOutputBytes: 1024 * 1024
    })

    const args = JSON.parse(await readFile(path.join(dir, 'args.json'), 'utf8')) as string[]
    const engineInput = path.join(dir, 'engine-input.3mf')
    return {
      notices,
      arg: (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined),
      loadsMachinePreset: (args[args.indexOf('--load-settings') + 1] ?? '').includes('machine'),
      settings: await readThreeMfProjectSettings(engineInput),
      plates: await readZipEntryText(engineInput, 'Metadata/model_settings.config'),
      perLayer: await readZipEntryText(engineInput, 'Metadata/custom_gcode_per_layer.xml')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a real calibration project reaches the engine for the chosen H2D extruder and its flow type', async () => {
  const right = await sliceCalibration('H2D', H2D_SETTINGS, { extruderId: 0, diameter: '0.4', flow: 'high' })
  // The H2D counts its left nozzle first, so the right one is the engine's extruder 2.
  assert.equal(right.arg('--filament-map'), '2')
  assert.equal(right.arg('--nozzle-volume-type'), 'Standard,High Flow')
  assert.equal(right.arg('--extruder-nozzle-count'), '1,1')
  assert.equal(right.arg('--extruder-nozzle-volume-type'), 'Standard,High Flow')
  // The plate carries the mode, which is where the engine reads it, and the settings agree.
  assert.match(right.plates, /key="filament_map_mode" value="Manual"/)
  assert.match(right.plates, /key="filament_maps" value="2"/)
  assert.deepEqual(right.settings?.filament_map, ['2'])
  assert.equal(right.settings?.filament_map_mode, 'Manual')
  assert.deepEqual(right.settings?.nozzle_volume_type, ['Standard', 'High Flow'])
  // The rest of the project is untouched: the steps in K are what the test is made of.
  assert.match(right.perLayer, /M900/)

  const left = await sliceCalibration('H2D', H2D_SETTINGS, { extruderId: 1, diameter: '0.4', flow: 'standard' })
  assert.equal(left.arg('--filament-map'), '1')
  assert.equal(left.arg('--nozzle-volume-type'), 'Standard,Standard')
  assert.match(left.plates, /key="filament_maps" value="1"/)
})

test('a rack calibration leaves the engine exactly one hotend, of the resolved size and flow', async () => {
  const hotend = await sliceCalibration('H3C', H3C_SETTINGS, { extruderId: 0, diameter: '0.6', flow: 'high' })
  assert.equal(hotend.arg('--extruder-nozzle-count'), '1')
  assert.equal(hotend.arg('--extruder-nozzle-volume-type'), 'High Flow')
  assert.equal(hotend.arg('--extruder-nozzle-diameter'), '0.6')
  // Without this the result names a High Flow hotend and is still sliced with Standard values.
  assert.equal(hotend.arg('--nozzle-volume-type'), 'High Flow')
  assert.equal(hotend.arg('--filament-map'), undefined)
})

test('a calibration for a printer with one nozzle is handed over as it always was', async () => {
  const single = await sliceCalibration('P1S', { ...H3C_SETTINGS, extruder_max_nozzle_count: ['1'] }, undefined)
  for (const flag of ['--filament-map', '--nozzle-volume-type', '--extruder-nozzle-count', '--extruder-nozzle-volume-type', '--extruder-nozzle-diameter']) {
    assert.equal(single.arg(flag), undefined, flag)
  }
  assert.equal(single.loadsMachinePreset, true)
  assert.doesNotMatch(single.plates, /filament_map/)
  assert.equal(single.settings?.filament_map_mode, 'Auto For Flush')
})

/**
 * Pin a bare project with these settings and return the refusal's catalog key, if any.
 *
 * @param preset The bundled filament preset the request picked.
 */
async function pinRefusal(settings: object, nozzle: SlicingInstalledNozzle, engineVersion = '2.9.2.65', preset?: { name: string }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pinned-nozzle-'))
  try {
    const inputPath = path.join(dir, 'in.3mf')
    await writeZip(inputPath, [{ name: 'Metadata/project_settings.config', buffer: Buffer.from(JSON.stringify(settings)), mtime: new Date(0) }])
    const profileDir = path.join(dir, 'profiles')
    await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
    if (preset) await writeFile(path.join(profileDir, 'filament_full', `${preset.name}.json`), JSON.stringify(preset))
    const pinned = await pinProjectToNozzle({
      inputPath, outputPath: path.join(dir, 'out.3mf'), nozzle, engineVersion,
      presets: { profileDir, profileFiles: preset ? [{ id: 'filament', source: 'builtin', kind: 'filament', name: preset.name }] : [], filaments: [{ projectFilamentId: 1, profileId: 'filament' }] }
    })
    return { key: null, nozzleArgs: pinned.nozzleArgs }
  } catch (error) {
    if (!(error instanceof SliceFailure)) throw error
    return { key: error.text.key, nozzleArgs: [] as string[] }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a machine or filament that does not fit the nozzle is refused before slicing', async () => {
  const right: SlicingInstalledNozzle = { extruderId: 0, diameter: '0.4', flow: 'high' }
  assert.equal((await pinRefusal(H2D_SETTINGS, right)).key, null)
  assert.equal((await pinRefusal(H2D_SETTINGS, { ...right, diameter: '0.6' })).key, 'slicer.error.pinned-nozzle-unavailable')
  assert.equal((await pinRefusal(H2D_SETTINGS, { ...right, flow: 'tpu-high' })).key, 'slicer.error.pinned-nozzle-unavailable')
  assert.equal((await pinRefusal({ ...H2D_SETTINGS, physical_extruder_map: undefined }, right)).key, 'slicer.error.pinned-nozzle-unavailable')
  const standardOnly = { ...H2D_SETTINGS, filament_extruder_variant: ['Direct Drive Standard'], filament_self_index: ['1'] }
  assert.equal((await pinRefusal(standardOnly, right)).key, 'slicer.error.pinned-nozzle-cannot-print')
  // An engine that predates a size per hotend is not handed a flag it would reject.
  assert.equal((await pinRefusal(H2D_SETTINGS, right, '2.8.2.61')).nozzleArgs.includes('--extruder-nozzle-diameter'), false)
})

test('a filament is judged by its preset, not by the machine variants an H3C calibration project lists', async () => {
  // What the API writes for the test, over the engine's export: every variant of the H3C, and the short name.
  const project = {
    ...H3C_SETTINGS,
    nozzle_diameter: ['0.4'],
    printer_extruder_id: ['1', '1', '1'],
    printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive TPU285'],
    filament_settings_id: ['Bambu PLA Basic'],
    filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive TPU285'],
    filament_self_index: ['1', '1', '1']
  }
  const preset = {
    name: 'Bambu PLA Basic @BBL H3C', inherits: 'Bambu PLA Basic @base', filament_vendor: ['Bambu Lab'], filament_printable: ['3'],
    filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow']
  }
  const hotend = (flow: SlicingInstalledNozzle['flow']): SlicingInstalledNozzle => ({ extruderId: 0, diameter: '0.4', flow })
  assert.equal((await pinRefusal(project, hotend('standard'), '2.9.2.65', preset)).key, null)
  assert.equal((await pinRefusal(project, hotend('high'), '2.9.2.65', preset)).key, null)
  assert.equal((await pinRefusal(project, hotend('tpu-285'), '2.9.2.65', preset)).key, 'slicer.error.pinned-nozzle-cannot-print')
})

test('a finished slice that prints on another nozzle is discarded', () => {
  const nozzle: SlicingInstalledNozzle = { extruderId: 0, diameter: '0.4', flow: 'high' }
  const sliced = { ...H2D_SETTINGS, nozzle_volume_type: ['Standard', 'High Flow'] }
  const check = (sliceInfo: string | null, settings: Record<string, unknown> = sliced) => () => assertResultPrintsOnPinnedNozzle(sliceInfo, settings, nozzle)
  const listed = (extruder: number, flow: string) => `<plate><nozzle id="1" extruder_id="${extruder}" nozzle_diameter="0.4" volume_type="${flow}"/></plate>`
  assert.doesNotThrow(check(listed(2, 'High Flow')))
  assert.throws(check(listed(1, 'High Flow')), SliceFailure)
  assert.throws(check(listed(2, 'Standard')), SliceFailure)
  assert.doesNotThrow(check('<plate><metadata key="filament_maps" value="2"/></plate>'))
  assert.throws(check('<plate><metadata key="filament_maps" value="1"/></plate>'), SliceFailure)
  assert.throws(check(null), SliceFailure)
  // The engine can name a High Flow hotend and still use Standard values.
  assert.throws(check(listed(2, 'High Flow'), H2D_SETTINGS), SliceFailure)
})

test('an ordinary slice hands the chosen nozzle flows over in the project, and a pinned one keeps its own', async () => {
  const toolheads = [{ id: 'nozzle-1', label: 'Left', nozzleFlow: 'high' as const }, { id: 'nozzle-0', label: 'Right', nozzleFlow: 'standard' as const }]
  const asked = await sliceCalibration('H2D', H2D_SETTINGS, undefined, { toolheads })
  assert.deepEqual(asked.settings?.nozzle_volume_type, ['High Flow', 'Standard'])
  const pinned = await sliceCalibration('H2D', H2D_SETTINGS, { extruderId: 0, diameter: '0.4', flow: 'high' }, { toolheads })
  assert.deepEqual(pinned.settings?.nozzle_volume_type, ['Standard', 'High Flow'])
})

test('a slice that could not use the printer\'s hotends says so on the result', async () => {
  const inventory = (diameter: string, extra = {}) => ({ nozzles: [{ extruderId: 0, diameter, flow: 'standard' as const }], amsNozzleIndex: null, ...extra })
  const run = async (nozzleInventory: SlicingNozzleInventory | null) => (await sliceCalibration('H3C', H3C_SETTINGS, undefined, { nozzleInventory })).notices.map((notice) => notice.message.key)
  assert.deepEqual(await run(null), ['slicing.progress.printer-hotends-not-used'])
  assert.deepEqual(await run(inventory('0.2')), ['slicing.notice.nozzle-size-not-installed'], 'not called unreadable when only the size is missing')
  assert.deepEqual(await run(inventory('0.6')), [])
  assert.deepEqual(await run(inventory('0.6', { amsNotDescribed: true })), [], 'one material never purges')
})

test('a mixed-size project whose size the rack lacks is sliced, and the result names the size and material', async () => {
  const mixed = {
    ...H3C_SETTINGS, printer_model: 'Bambu Lab H3C', nozzle_diameter: ['0.4'], multi_nozzle_diameter_mode: '1', filament_diameter_map: ['0.4', '0.2'],
    filament_colour: ['#FFFFFF', '#000000'], filament_type: ['PLA', 'PLA'], filament_vendor: ['Bambu Lab', 'Bambu Lab'],
    filament_settings_id: ['Walls', 'Letters'], filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive Standard'], filament_self_index: ['1', '2']
  }
  const nozzleInventory = { nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' as const }], amsNozzleIndex: null }
  const { notices, arg } = await sliceCalibration('H3C', mixed, undefined, { nozzleInventory })
  assert.deepEqual(notices.map((notice) => notice.message), [
    { key: 'slicing.notice.material-nozzle-size-not-installed', params: { size: '0.2', number: 2, material: 'Letters' } }
  ])
  assert.equal(arg('--filament-diameter-map'), '0.4;0.2')
})
