import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { readMeasuredMixes } from './measured-mixes.js'

test('the engine\'s measured mixes are read from its resources, and may be missing', async (t) => {
  const appDir = await mkdtemp(path.join(tmpdir(), 'measured-mixes-'))
  t.after(() => rm(appDir, { recursive: true, force: true }))
  assert.equal(await readMeasuredMixes(appDir), null)
  assert.equal(await readMeasuredMixes(null), null)

  await mkdir(path.join(appDir, 'resources', 'filament_mixing'), { recursive: true })
  await writeFile(path.join(appDir, 'resources', 'filament_mixing', 'standard_color_recipes.json'), '{"entries":[]}')
  assert.equal(await readMeasuredMixes(appDir), '{"entries":[]}')
})
