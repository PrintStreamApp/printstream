import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { makeEngineTreeReadOnlyToRunner } from './install.js'

test('a job can open an engine whose folders were packed for their owner alone', { skip: process.platform === 'win32' }, async (t) => {
  const engine = await mkdtemp(path.join(os.tmpdir(), 'engine-permissions-'))
  t.after(() => rm(engine, { recursive: true, force: true }))
  const bin = path.join(engine, 'app', 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(path.join(bin, 'bambu-studio'), '')
  await writeFile(path.join(bin, 'notes.txt'), '')
  await chmod(path.join(bin, 'bambu-studio'), 0o770)
  await chmod(path.join(bin, 'notes.txt'), 0o660)
  for (const folder of [bin, path.join(engine, 'app'), engine]) await chmod(folder, 0o700)

  await makeEngineTreeReadOnlyToRunner(engine)

  const mode = async (file: string) => ((await stat(file)).mode & 0o777).toString(8)
  assert.equal(await mode(engine), '755')
  assert.equal(await mode(bin), '755')
  assert.equal(await mode(path.join(bin, 'bambu-studio')), '755')
  assert.equal(await mode(path.join(bin, 'notes.txt')), '644', 'a plain file does not become executable')
})
