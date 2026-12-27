import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import test from 'node:test'
import yazl from 'yazl'
import { dropIgnoredFeatureMaterialsFromInput } from './slice-input-materials.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'
import { readZipEntryText } from './zip-io.js'

async function writeProject(file: string, settings: object | null): Promise<void> {
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from('<model/>'), '3D/3dmodel.model')
  if (settings) zip.addBuffer(Buffer.from(JSON.stringify(settings)), 'Metadata/project_settings.config')
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(file))
}

test('an old project reaches the engine without its ignored materials, and others untouched', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'slice-input-materials-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const input = path.join(folder, 'in.3mf')
  const output = path.join(folder, 'out.3mf')

  await writeProject(input, { version: '02.00.02.01', wall_filament: '1', solid_infill_filament: '2' })
  assert.equal(await dropIgnoredFeatureMaterialsFromInput(input, output), output)
  const settings = await readThreeMfProjectSettings(output)
  assert.equal(settings?.wall_filament, '0')
  assert.equal(settings?.solid_infill_filament, '2')
  assert.equal(await readZipEntryText(output, '3D/3dmodel.model'), '<model/>')

  for (const untouched of [{ version: '02.09.02.65', wall_filament: '1' }, null]) {
    await writeProject(input, untouched)
    assert.equal(await dropIgnoredFeatureMaterialsFromInput(input, output), input)
  }
})
