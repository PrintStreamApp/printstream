import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { prepareProfileArgs } from './cli-profile-materialization.js'
import { writeZip } from './zip-io.js'

test('two slots sharing a preset get separate materialized files and tunes', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-profile-args-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const profileDir = path.join(directory, 'catalogue')
  await mkdir(path.join(profileDir, 'filament_full'), { recursive: true })
  await writeFile(path.join(profileDir, 'filament_full', 'PLA.json'), JSON.stringify({ name: 'PLA' }))
  const inputPath = path.join(directory, 'input.3mf')
  await writeZip(inputPath, [{
    name: 'Metadata/project_settings.config',
    buffer: Buffer.from('{"filament_settings_id":["PLA","PLA"]}')
  }])

  const args = await prepareProfileArgs({
    profileFiles: [{ id: 'filament-pla', source: 'builtin', kind: 'filament', name: 'PLA' }],
    workDir: directory,
    profileDir,
    inputPath,
    filamentSlots: [
      { projectFilamentId: 1, profileId: 'filament-pla' },
      { projectFilamentId: 2, profileId: 'filament-pla' }
    ],
    perMaterialFilamentOverrides: {
      1: { nozzle_temperature: ['200'] },
      2: { nozzle_temperature: ['220'] }
    }
  })

  assert.equal(args[0], '--load-filaments')
  const paths = args[1]?.split(';') ?? []
  assert.equal(paths.length, 2)
  assert.notEqual(paths[0], paths[1])
  assert.deepEqual(JSON.parse(await readFile(paths[0] as string, 'utf8')).nozzle_temperature, ['200'])
  assert.deepEqual(JSON.parse(await readFile(paths[1] as string, 'utf8')).nozzle_temperature, ['220'])
})

test('prepared input skips request filament profiles before reading embedded settings', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-profile-args-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })

  const args = await prepareProfileArgs({
    profileFiles: [],
    workDir: directory,
    profileDir: directory,
    inputPath: path.join(directory, 'missing.3mf'),
    filamentSlots: [{ projectFilamentId: 1, profileId: null }],
    includeFilamentProfiles: false
  })

  assert.deepEqual(args, [])
})

// A library slice of an X1C project for an X2D. The API authored the project with the X2D preset
// and laid the carried wall speed by variant name; the CLI preset WINS over the project, so laying
// the override by position here would undo that. The project's authored value is used instead.
test('a per-nozzle process override takes the value the API authored for this preset', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'printstream-profile-args-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const profileDir = path.join(directory, 'catalogue')
  await mkdir(path.join(profileDir, 'process_full'), { recursive: true })
  const layout = {
    print_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive High Flow'],
    print_extruder_id: ['1', '1', '2', '2']
  }
  await writeFile(path.join(profileDir, 'process_full', 'H2D Standard.json'), JSON.stringify({
    name: 'H2D Standard', ...layout, outer_wall_speed: ['200', '300', '200', '300']
  }))
  const inputPath = path.join(directory, 'input.3mf')
  const authored = { print_settings_id: 'H2D Standard', ...layout, outer_wall_speed: ['250', '320', '250', '320'] }
  await writeZip(inputPath, [{ name: 'Metadata/project_settings.config', buffer: Buffer.from(JSON.stringify(authored)) }])

  const args = await prepareProfileArgs({
    profileFiles: [{ id: 'process-h2d', source: 'builtin', kind: 'process', name: 'H2D Standard' }],
    workDir: directory,
    profileDir,
    inputPath,
    filamentSlots: [],
    processSettingOverrides: { outer_wall_speed: ['250', '320'] },
    includeFilamentProfiles: false
  })
  const processPath = args[1]?.split(';')[0] as string
  assert.deepEqual(JSON.parse(await readFile(processPath, 'utf8')).outer_wall_speed, ['250', '320', '250', '320'],
    'both direct-drive nozzles carry the tuned speed, as Bambu Studio transfers it')

  // Authored with another preset (authoring failed, or a different process): positional fallback.
  await writeZip(inputPath, [{ name: 'Metadata/project_settings.config', buffer: Buffer.from(JSON.stringify({ ...authored, print_settings_id: 'Other' })) }])
  const fallback = await prepareProfileArgs({
    profileFiles: [{ id: 'process-h2d', source: 'builtin', kind: 'process', name: 'H2D Standard' }],
    workDir: path.join(directory, 'second'),
    profileDir,
    inputPath,
    filamentSlots: [],
    processSettingOverrides: { outer_wall_speed: ['250', '320'] },
    includeFilamentProfiles: false
  })
  assert.deepEqual(JSON.parse(await readFile(fallback[1]?.split(';')[0] as string, 'utf8')).outer_wall_speed, ['250', '320', '200', '300'])
})
