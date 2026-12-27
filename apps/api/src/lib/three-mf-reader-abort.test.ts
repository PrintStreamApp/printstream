/**
 * A cancelled read must never be remembered as what the file holds. The readers treat a missing
 * entry as "this project has none", and a cancellation looks the same from inside, so one request
 * dropped by the browser used to leave the next reader a project without materials.
 */
import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import yazl from 'yazl'
import { readPlateIndex, readSceneManifest } from './three-mf-reader.js'

/** Enough turns of the event loop to cancel at every point of a small file's read. */
const CANCEL_POINTS = 40

const ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ['3D/3dmodel.model', '<model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices/><triangles/></mesh></object></resources><build><item objectid="1"/></build></model>'],
  ['Metadata/model_settings.config', '<config><object id="1"><metadata key="name" value="Block"/></object><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate></config>'],
  ['Metadata/project_settings.config', JSON.stringify({ filament_colour: ['#FFFFFF'], filament_type: ['PLA'], filament_settings_id: ['Generic PLA'] })],
  ['Metadata/brim_ear_points.txt', 'brim_points_format_version=0\nobject_id=1|1 2 0 5']
]

/** Write the sample project to a path no reader has cached yet. */
async function writeProject(filePath: string): Promise<void> {
  const zip = new yazl.ZipFile()
  for (const [name, content] of ENTRIES) zip.addBuffer(Buffer.from(content), name)
  zip.end()
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.pipe(createWriteStream(filePath)).on('close', resolve).on('error', reject)
  })
}

/** Cancel one read at every point in turn, then compare what the next reader is given. */
async function assertCancelledReadsLeaveNothing<T>(read: (filePath: string, signal?: AbortSignal) => Promise<T>): Promise<void> {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'three-mf-abort-'))
  try {
    const untouched = path.join(tempDir, 'untouched.3mf')
    await writeProject(untouched)
    const expected = await read(untouched)
    for (let turns = 0; turns < CANCEL_POINTS; turns += 1) {
      const filePath = path.join(tempDir, `cancelled-${turns}.3mf`)
      await writeProject(filePath)
      const controller = new AbortController()
      const cancelled = read(filePath, controller.signal).catch(() => null)
      for (let turn = 0; turn < turns; turn += 1) await nextTurn()
      controller.abort()
      await cancelled
      assert.deepEqual(await read(filePath), expected, `cancelled after ${turns} turns`)
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

test('a cancelled index read is not remembered as a project without materials', async () => {
  await assertCancelledReadsLeaveNothing(readPlateIndex)
})

test('a cancelled scene read is not remembered as a project without its extras', async () => {
  await assertCancelledReadsLeaveNothing((filePath, signal) => readSceneManifest(filePath, 1, signal))
})
