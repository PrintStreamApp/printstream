import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { addAmsBackupPayload, parseAmsBackupObstacles } from './ams-spool-command-payloads.js'
import { resolvePressureAdvanceCommandContext } from './printer-command-payloads.js'

const slot = (slotId: number) => ({ amsId: 0, slotId })

test('one odd entry in the answer about backups does not cost the others', () => {
  const answer = (blocked: unknown) => parseAmsBackupObstacles({ refill_command: 5, result: 0, blocked })
  assert.deepEqual(answer([{ pos: 1, block: 2 }, { pos: -4, block: 2 }, 'odd', { pos: 0xffff, block: 1 }, { pos: 2, block: 1 }]), [
    { ...slot(1), reason: 'refused' },
    { ...slot(2), reason: 'empty-slot' }
  ])
})

test('a refusal wins over a warning about the same slot, and an unknown code refuses', () => {
  const answer = (...codes: number[]) => parseAmsBackupObstacles({ refill_command: 6, result: 0, blocked: codes.map((block) => ({ pos: 1, block })) })
  assert.deepEqual(answer(28, 22), [{ ...slot(1), reason: 'hotend-mismatch' }])
  assert.deepEqual(answer(22, 28), [{ ...slot(1), reason: 'hotend-mismatch' }])
  assert.deepEqual(answer(29), [{ ...slot(1), reason: 'visible-layers' }])
  assert.deepEqual(answer(99), [{ ...slot(1), reason: 'refused' }])
  assert.deepEqual(answer(0, 21), [], 'the slot holds that place already')
})

test('pressure advance is refused on a rack printer that does not say which hotend the slot feeds', () => {
  const status = { ams: [{ unitId: 0, slots: [] }], externalSpools: [], nozzles: [], nozzleRack: { layout: 'direct', nozzles: [] } } as unknown as PrinterStatus
  assert.throws(() => resolvePressureAdvanceCommandContext(status, 0, 0))
})

test('a third spool joins a backup chain behind its last spool, and a first backup starts one', () => {
  const pair = { amsSettings: { backupGroups: [{ slots: [slot(0), slot(1)] }] } } as unknown as PrinterStatus
  // A position is the unit in the high byte and the slot in the low byte.
  assert.deepEqual(addAmsBackupPayload(pair, slot(0), slot(2)), {
    print: { command: 'refill', version: 0, refill_command: 3, pos: 2, to_pos: 1, as_head: false }
  })
  assert.deepEqual(addAmsBackupPayload(undefined, slot(0), slot(2)), {
    print: { command: 'refill', version: 1, refill_command: 3, to_pos: 0, pos: [2] }
  })
})
