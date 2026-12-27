import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { prepareMixedNozzleArgs, requestedNozzleSizes } from './mixed-nozzle-args.js'

const project = {
  printer_model: 'Bambu Lab H3C', nozzle_diameter: ['0.4'], extruder_max_nozzle_count: ['3'],
  filament_settings_id: ['Walls', 'Letters'], filament_ids: ['GFA00', 'GFA01'],
  multi_nozzle_diameter_mode: '1', filament_diameter_map: ['0.4', '0.2']
}

test('mixed sizes reach the engine with presets that carry no settings', async (context) => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'mixed-nozzles-'))
  context.after(() => rm(workDir, { recursive: true, force: true }))
  const args = await prepareMixedNozzleArgs({ projectSettings: project, engineVersion: '2.9.2.65', loadsFilamentPresets: false, workDir })

  assert.deepEqual(args.slice(0, 5), ['--filament-diameter-map', '0.4;0.2', '--extruder-nozzle-diameter', '0.4,0.2,0.4', '--load-filaments'])
  const [, letters] = args[5]!.split(';')
  assert.deepEqual(JSON.parse(await readFile(letters!, 'utf8')), {
    type: 'filament', from: 'system', name: 'Letters', filament_id: 'GFA01', compatible_printers: ['Bambu Lab H3C 0.2 nozzle']
  })
})

test('a slice that loads its own presets keeps them', async () => {
  const args = await prepareMixedNozzleArgs({ projectSettings: project, engineVersion: '2.10.0.1', loadsFilamentPresets: true, workDir: '/nowhere' })
  assert.equal(args.includes('--load-filaments'), false)
})

test('ordinary projects and other printers get nothing, and an older engine is refused', async () => {
  const run = (projectSettings: Record<string, unknown> | null, engineVersion = '2.9.2.65') =>
    prepareMixedNozzleArgs({ projectSettings, engineVersion, loadsFilamentPresets: true, workDir: '/nowhere' })
  assert.deepEqual(await run(null), [])
  assert.deepEqual(await run({ ...project, multi_nozzle_diameter_mode: '0' }), [])
  assert.deepEqual(await run({ ...project, printer_model: 'Bambu Lab P1S' }, '2.8.2.61'), [])
  await assert.rejects(run(project, '2.8.2.61'))
  assert.notDeepEqual(await run(project, '2.9.1.70'), [])
  await assert.rejects(run({ ...project, printer_model: 'Bambu Lab H2D' }, '2.9.1.70'), 'this engine would print one size and say nothing')
})

test('more sizes than nozzles are refused, because the engine would print one of them wrong', async () => {
  const h2d = { ...project, printer_model: 'Bambu Lab H2D', nozzle_diameter: ['0.4', '0.4'], extruder_max_nozzle_count: ['1', '1'] }
  const run = (filament_diameter_map: string[]) => prepareMixedNozzleArgs({
    projectSettings: { ...h2d, filament_diameter_map }, engineVersion: '2.9.2.65', loadsFilamentPresets: true, workDir: '/nowhere'
  })
  assert.deepEqual((await run(['0.2', '0.4', '0.2'])).slice(-2), ['--extruder-nozzle-diameter', '0.2,0.4'])
  await assert.rejects(run(['0.2', '0.4', '0.6']))
})

test('a hand-made grouping with two sizes on a one-nozzle extruder is refused, an automatic one is not', async () => {
  const h2d = {
    ...project, printer_model: 'Bambu Lab H2D', nozzle_diameter: ['0.4', '0.4'], extruder_max_nozzle_count: ['1', '1'],
    physical_extruder_map: ['1', '0'], filament_diameter_map: ['0.2', '0.4']
  }
  const run = (grouping: Record<string, unknown>) => prepareMixedNozzleArgs({
    projectSettings: { ...h2d, ...grouping }, engineVersion: '2.9.2.65', loadsFilamentPresets: true, workDir: '/nowhere'
  })

  await assert.rejects(run({ filament_map_mode: 'Manual', filament_map: ['1', '1'] }), /more nozzle sizes/)
  assert.deepEqual((await run({ filament_map_mode: 'Manual', filament_map: ['1', '2'] })).slice(-2), ['--extruder-nozzle-diameter', '0.2,0.4'])
  // The engine regroups an automatic project around the sizes, so a stale map says nothing.
  assert.notDeepEqual(await run({ filament_map_mode: 'Auto For Flush', filament_map: ['1', '1'] }), [])
})

test('the real hotend sizes replace the assumed ones, and are passed by their own module', async () => {
  const args = await prepareMixedNozzleArgs({
    projectSettings: project, engineVersion: '2.9.2.65', loadsFilamentPresets: true, workDir: '/nowhere', installedSizes: ['0.4', '0.2']
  })
  assert.deepEqual(args, ['--filament-diameter-map', '0.4;0.2'])
})

test('the sizes of a request are laid out by filament slot, and a request without any has none', () => {
  assert.deepEqual(requestedNozzleSizes([{ projectFilamentId: 3, nozzleDiameter: 0.2 }, { projectFilamentId: 1, nozzleDiameter: null }]), [null, null, 0.2])
  assert.equal(requestedNozzleSizes([{ projectFilamentId: 1, nozzleDiameter: null }, { projectFilamentId: 2 }]), null)
  assert.equal(requestedNozzleSizes(undefined), null)
})
