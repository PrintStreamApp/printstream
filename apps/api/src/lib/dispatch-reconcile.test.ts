/**
 * When the uploads of cut-off dispatches may be deleted from a printer. They are deleted by name, and
 * another server or the printer itself may be printing a file of that name.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { maySweepUploads, removeInterruptedUploads } from './dispatch-reconcile.js'

test('nothing is deleted from a printer that prints or has not said what it does', () => {
  const may = (stage: PrinterStatus['stage'], online = true) => maySweepUploads({ online, stage })
  for (const stage of ['idle', 'finished', 'failed'] as const) assert.equal(may(stage), true, stage)
  // `unknown` is what a printer reads as until its first full report after a server start.
  for (const stage of ['printing', 'paused', 'preparing', 'heating', 'unknown'] as const) assert.equal(may(stage), false, stage)
  assert.equal(may('idle', false), false)
  assert.equal(maySweepUploads(undefined), false)
})

test('a print that begins during the sweep ends it, and what is left keeps its row', async () => {
  const deleted: string[] = []
  const orphans = [{ id: 'a', remoteName: 'A.3mf' }, { id: 'b', remoteName: 'B.3mf' }, { id: 'c', remoteName: 'C.3mf' }]
  const handled = await removeInterruptedUploads(orphans, () => deleted.length < 2, async (path) => { deleted.push(path) })
  assert.deepEqual(deleted, ['/A.3mf', '/B.3mf'])
  assert.deepEqual(handled, ['a', 'b'])
})

test('a file that is already gone counts as dealt with', async () => {
  const handled = await removeInterruptedUploads([{ id: 'a', remoteName: 'A.3mf' }], () => true, async () => { throw new Error('550 no such file') })
  assert.deepEqual(handled, ['a'])
})
