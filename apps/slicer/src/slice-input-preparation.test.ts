import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { prepareInputThreeMf } from './slice-input-preparation.js'
import { readZipEntryText, writeZip } from './zip-io.js'

test('legacy input sanitizes stale nozzle groups in a rewritten project copy', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-input-prep-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const inputPath = path.join(directory, 'input.3mf')
  const outputPath = path.join(directory, 'prepared.3mf')
  await writeZip(inputPath, [
    { name: 'Metadata/project_settings.config', buffer: Buffer.from('{"printer_model":"Generic"}') },
    { name: 'Metadata/slice_info.config', buffer: Buffer.from('<config><plate><filament id="1" group_id="0"/></plate></config>') }
  ])
  const outputLines: Array<{ stream: 'system' | 'stdout' | 'stderr'; text: string; createdAt: string }> = []

  const result = await prepareInputThreeMf({
    slicerTarget: { id: 'test', profileDir: directory } as never,
    inputPath,
    outputPath,
    request: {
      sourceFileId: 'source-1',
      target: { mode: 'manualProfile', printerModel: 'Generic', filamentMappings: [] },
      plate: 0
    } as never,
    profileFiles: [],
    stripEmbeddedProfileRefs: false,
    processSettingOverrides: {},
    outputLines
  })

  assert.equal(result.inputPath, outputPath)
  assert.equal(result.rewroteProjectSettings, true)
  assert.doesNotMatch(await readZipEntryText(outputPath, 'Metadata/slice_info.config'), /group_id/)
  const dropped = outputLines.find((line) => /Dropped a previous slice's nozzle groups/.test(line.text))
  // A diagnostic goes to the engine log, never to the system lines the web shows as the status.
  assert.equal(dropped?.stream, 'stdout')
})

/** Prepare a legacy project and return what the engine would be handed. */
async function prepareLegacy(t: { after: (fn: () => Promise<void>) => void }, input: {
  settings: Record<string, unknown>
  modelSettings: string
  target?: Record<string, unknown>
}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-input-prep-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const inputPath = path.join(directory, 'input.3mf')
  const outputPath = path.join(directory, 'prepared.3mf')
  await writeZip(inputPath, [
    { name: 'Metadata/project_settings.config', buffer: Buffer.from(JSON.stringify(input.settings)) },
    { name: 'Metadata/model_settings.config', buffer: Buffer.from(input.modelSettings) }
  ])
  const outputLines: Array<{ stream: 'system' | 'stdout' | 'stderr'; text: string; createdAt: string }> = []
  const run = () => prepareInputThreeMf({
    slicerTarget: { id: 'test', profileDir: directory } as never,
    inputPath,
    outputPath,
    request: { sourceFileId: 'source-1', target: { mode: 'manualProfile', printerModel: 'H3C', ...input.target }, plate: 1 } as never,
    profileFiles: [],
    stripEmbeddedProfileRefs: false,
    processSettingOverrides: {},
    outputLines
  })
  return { run, outputPath, outputLines }
}

const nozzleManualPlate = '<config><plate><metadata key="plater_id" value="1"/><metadata key="filament_map_mode" value="Nozzle Manual"/><metadata key="filament_maps" value="1 1"/></plate></config>'

// The engine refuses "Nozzle Manual" on a single plate unless five maps come with it (review
// slices 12 and 13, exit 254), and nothing rewrote the mode on a one-extruder rack.
test('a Nozzle Manual project for a one-extruder rack is handed to the slicer, and says so', async (t) => {
  const { run, outputPath, outputLines } = await prepareLegacy(t, {
    settings: { printer_model: 'Bambu Lab H3C', physical_extruder_map: ['0'], filament_colour: ['#111111', '#222222'], filament_map_mode: 'Nozzle Manual', filament_map: ['1', '1'] },
    modelSettings: nozzleManualPlate
  })
  const result = await run()

  assert.equal(result.manualFilamentMap, null)
  assert.doesNotMatch(await readZipEntryText(outputPath, 'Metadata/model_settings.config'), /filament_map_mode|filament_maps/)
  const settings = JSON.parse(await readZipEntryText(outputPath, 'Metadata/project_settings.config')) as Record<string, unknown>
  assert.deepEqual([settings.filament_map_mode, settings.filament_map], [undefined, ['1', '1']])
  assert.ok(outputLines.some((line) => line.stream === 'system' && /cannot be kept here/.test(line.text)))
})

test('on a two-extruder rack printer a Nozzle Manual project keeps each material on its extruder', async (t) => {
  const { run, outputPath, outputLines } = await prepareLegacy(t, {
    settings: { printer_model: 'Generic Rack', physical_extruder_map: ['1', '0'], filament_colour: ['#111111', '#222222'], filament_map_mode: 'Nozzle Manual', filament_map: ['2', '1'] },
    modelSettings: nozzleManualPlate
  })
  const result = await run()

  assert.deepEqual(result.manualFilamentMap, ['2', '1'], 'the map goes on the command line')
  const modelSettings = await readZipEntryText(outputPath, 'Metadata/model_settings.config')
  assert.match(modelSettings, /key="filament_map_mode" value="Manual"/)
  assert.match(modelSettings, /key="filament_maps" value="2 1"/)
  assert.doesNotMatch(modelSettings, /Nozzle Manual/)
  const settings = JSON.parse(await readZipEntryText(outputPath, 'Metadata/project_settings.config')) as Record<string, unknown>
  assert.equal(settings.filament_map_mode, 'Manual')
  assert.ok(outputLines.some((line) => /stays on its nozzle/.test(line.text)))
})

// The engine tests only the printable bits of a hand-made grouping, so a material sent to a nozzle
// of a flow it has no profile for was sliced with the wrong one. The web refuses it; so must we.
test('a hand-made grouping onto a nozzle that cannot print the material is refused', async (t) => {
  const settings = {
    printer_model: 'Generic Dual', physical_extruder_map: ['1', '0'], nozzle_volume_type: ['Standard', 'High Flow'],
    filament_settings_id: ['Bambu PLA Basic @BBL H2D', 'Bambu TPU 85A @BBL H2D'], filament_colour: ['#111111', '#222222'],
    filament_vendor: ['Bambu Lab', 'Bambu Lab'], filament_printable: ['3', '3'],
    filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard'], filament_self_index: ['1', '1', '2']
  }
  const plate = '<config><plate><metadata key="plater_id" value="1"/></plate></config>'
  const mappings = (second: string) => ({
    printerModel: 'Generic Dual',
    filamentMappings: [
      { projectFilamentId: 1, source: 'manual', toolheadId: 'nozzle-1' },
      { projectFilamentId: 2, source: 'manual', toolheadId: second }
    ]
  })

  // Runtime nozzle 0 is the right one: this machine's second extruder, which is High Flow.
  await assert.rejects((await prepareLegacy(t, { settings, modelSettings: plate, target: mappings('nozzle-0') })).run(), /Material 2 \(Bambu TPU 85A @BBL H2D\) is grouped onto a nozzle that cannot print it/)
  await assert.doesNotReject((await prepareLegacy(t, { settings, modelSettings: plate, target: mappings('nozzle-1') })).run())
})

// The library's print dialog offers "Mixed sizes" for a project the browser did not prepare.
test('a nozzle size per material on a request is written into the project the engine reads', async (t) => {
  const target = { filamentMappings: [{ projectFilamentId: 1, nozzleDiameter: 0.2 }, { projectFilamentId: 2, nozzleDiameter: 0.4 }] }
  const settings = { printer_model: 'Bambu Lab H3C', nozzle_diameter: ['0.4'], filament_settings_id: ['A', 'B'] }
  const { run, outputPath } = await prepareLegacy(t, { settings, modelSettings: '<config/>', target })

  const result = await run()
  assert.deepEqual([result.inputPath, result.rewroteProjectSettings], [outputPath, true])
  const written = JSON.parse(await readZipEntryText(outputPath, 'Metadata/project_settings.config')) as Record<string, unknown>
  assert.deepEqual([written.multi_nozzle_diameter_mode, written.filament_diameter_map], ['1', ['0.2', '0.4']])
})

test('a nozzle size per material is refused where there are no project settings to write it into', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-input-prep-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const inputPath = path.join(directory, 'input.3mf')
  await writeZip(inputPath, [{ name: 'Metadata/model_settings.config', buffer: Buffer.from('<config/>') }])
  await assert.rejects(prepareInputThreeMf({
    slicerTarget: { id: 'test', profileDir: directory } as never,
    inputPath,
    outputPath: path.join(directory, 'prepared.3mf'),
    request: { sourceFileId: 'source-1', target: { mode: 'manualProfile', printerModel: 'H3C', filamentMappings: [{ projectFilamentId: 1, nozzleDiameter: 0.2 }] }, plate: 1 } as never,
    profileFiles: [],
    stripEmbeddedProfileRefs: false,
    processSettingOverrides: {},
    outputLines: []
  }), /saved in the project/)
})
