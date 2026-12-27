import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { preparePrimeTowerArgs } from './prime-tower-args.js'

/** Engine arguments that load one machine and a filament preset per name. */
async function loading(t: TestContext, names: string[], nozzles = ['0.4']): Promise<string[]> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'prime-tower-args-'))
  t.after(() => rm(folder, { recursive: true, force: true }))

  const write = async (fileName: string, content: unknown): Promise<string> => {
    const filePath = path.join(folder, fileName)
    await writeFile(filePath, JSON.stringify(content))
    return filePath
  }
  const machine = await write('machine.json', { type: 'machine', nozzle_diameter: nozzles })
  const filaments = await Promise.all(names.map((name, slot) => write(`filament-${slot}.json`, { type: 'filament', name })))
  return ['--load-settings', machine, '--load-filaments', filaments.join(';')]
}

test('two colours of one preset are passed, so the engine keeps the prime tower', async (t) => {
  const args = await loading(t, ['PLA', 'PLA'])
  assert.deepEqual(await preparePrimeTowerArgs(args, { filament_colour: ['#FFFFFF', '#D32941'] }), ['--filament-colour', '#FFFFFF;#D32941'])
})

test('the purge volumes of the project survive the colours', async (t) => {
  const settings = { filament_colour: ['#FFFFFF', '#D32941'], flush_volumes_matrix: ['0', '111', '222', '0'] }
  assert.deepEqual((await preparePrimeTowerArgs(await loading(t, ['PLA', 'PLA']), settings)).slice(2), ['--flush-volumes-matrix', '0,111,222,0'])
})

test('purge volumes made for another number of extruders are left for the engine to work out', async (t) => {
  const settings = { filament_colour: ['#FFFFFF', '#D32941'], flush_volumes_matrix: ['0', '111', '222', '0'], nozzle_diameter: ['0.4'] }
  const args = await preparePrimeTowerArgs(await loading(t, ['PLA', 'PLA'], ['0.4', '0.4']), settings)
  assert.equal(args.includes('--flush-volumes-matrix'), false)
})

test('slots that share a colour are still told apart', async (t) => {
  const args = await loading(t, ['PLA', 'PLA'])
  const coloursFor = async (colour: string): Promise<string | undefined> =>
    (await preparePrimeTowerArgs(args, { filament_colour: [colour, colour] }))[1]
  assert.equal(await coloursFor('#FFFFFF'), '#FFFFFF;#FFFFFFFF')
  assert.equal(await coloursFor('#D32941FF'), '#D32941FF;#D32941')
  assert.equal(await coloursFor('#D3294180'), '#D3294180;#D3294181')
})

test('nothing is added when the engine keeps the tower by itself or needs none', async (t) => {
  const settings = { filament_colour: ['#FFFFFF', '#D32941'] }
  assert.deepEqual(await preparePrimeTowerArgs(await loading(t, ['PLA', 'PETG']), settings), [], 'different presets')
  assert.deepEqual(await preparePrimeTowerArgs(await loading(t, ['PLA']), settings), [], 'one filament')
  assert.deepEqual(await preparePrimeTowerArgs(['--load-settings', 'x.json'], settings), [], 'the project drives the filaments')
  assert.deepEqual(await preparePrimeTowerArgs(await loading(t, ['PLA', 'PLA']), null), [], 'no settings to read colours from')
})
