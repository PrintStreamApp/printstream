import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import test from 'node:test'
import yazl from 'yazl'
import { isEntryTooLargeError } from './three-mf-internal.js'
import { readEntry } from './three-mf.js'

test('an entry over the limit is told apart from one that is missing', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'entry-limit-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'sliced.3mf')
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.alloc(64, 'G'), 'Metadata/plate_1.gcode')
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(file))

  const failure = async (entry: string, limit: number): Promise<unknown> =>
    readEntry(file, entry, undefined, limit).then(() => null, (error: unknown) => error)
  assert.equal(await failure('Metadata/plate_1.gcode', 64), null)
  assert.equal(isEntryTooLargeError(await failure('Metadata/plate_1.gcode', 63)), true)
  const missing = await failure('Metadata/plate_2.gcode', 64)
  assert.ok(missing)
  assert.equal(isEntryTooLargeError(missing), false)
})
