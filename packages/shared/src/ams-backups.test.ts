import assert from 'node:assert/strict'
import { test } from 'node:test'
import { amsBackupGroupKey, shareAmsBackupGroup } from './ams-backups.js'
import { loadedSlotsFromStatus } from './print-queue.js'
import type { PrinterStatus } from './printer-contracts.js'

const at = (amsId: number, slotId: number) => ({ amsId, slotId })
const withGroups = (backupGroups: Array<{ slots: Array<{ amsId: number; slotId: number }> }> | undefined) => ({
  amsSettings: { backupGroups },
  ams: [{ unitId: 0, type: 'ams', nozzleId: null, slots: [0, 1, 2].map((slot) => ({ slot, filamentType: 'PLA' })) }],
  externalSpools: [{ amsId: 254, filamentType: 'PLA' }]
}) as unknown as PrinterStatus

test('a slot shares a key with its group, has none outside one, and is unknown when no groups are reported', () => {
  const status = withGroups([{ slots: [at(0, 0), at(254, 0)] }])
  assert.equal(shareAmsBackupGroup(status, at(0, 0), at(254, 0)), true)
  assert.equal(shareAmsBackupGroup(status, at(0, 0), at(0, 1)), false)
  assert.equal(amsBackupGroupKey(status, at(0, 1)), null)
  assert.equal(amsBackupGroupKey(withGroups(undefined), at(0, 0)), undefined)
  assert.deepEqual(loadedSlotsFromStatus(status).map((slot) => slot.backupGroup), ['0', null, null, '0'])
})
