/**
 * The printer card's slot menu and the print dialog's slot menu both send these commands, so they
 * must address the slot that was clicked and heat to its filament, never to a stale default.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AmsSlot, AmsUnit } from '@printstream/shared'
import { FALLBACK_FILAMENT_CHANGE_TEMP, amsSlotQuickActionCommand, amsSlotQuickActionSuccessMessage } from './amsSlotCommands'

const UNIT = { unitId: 1, nozzleId: 0, slots: [] } as unknown as AmsUnit

function makeSlot(overrides: Partial<AmsSlot> = {}): AmsSlot {
  return { slot: 2, filamentType: 'PLA', trayInfoIdx: null, ...overrides } as AmsSlot
}

test('rescan and reset address the clicked unit and slot', () => {
  assert.deepEqual(amsSlotQuickActionCommand('rescan', UNIT, makeSlot()), { type: 'rescanAmsSlot', amsId: 1, slotId: 2 })
  assert.deepEqual(amsSlotQuickActionCommand('reset', UNIT, makeSlot()), { type: 'resetAmsSlot', amsId: 1, slotId: 2 })
})

test('load and unload feed the unit\'s nozzle at the slot filament\'s temperature', () => {
  const load = amsSlotQuickActionCommand('load', UNIT, makeSlot({ filamentType: 'PETG' }))
  const unload = amsSlotQuickActionCommand('unload', UNIT, makeSlot({ filamentType: 'PETG' }))

  assert.equal(load.type, 'loadAmsFilament')
  assert.equal(unload.type, 'unloadAmsFilament')
  for (const command of [load, unload]) {
    assert.ok('extruderId' in command && command.extruderId === 0)
    assert.ok('nozzleTemp' in command && typeof command.nozzleTemp === 'number')
  }
})

test('a slot with no known filament falls back to the shared default heat', () => {
  const command = amsSlotQuickActionCommand('load', UNIT, makeSlot({ filamentType: null }))

  assert.ok('nozzleTemp' in command && command.nozzleTemp === FALLBACK_FILAMENT_CHANGE_TEMP)
})

test('only slot commands get a slot confirmation', () => {
  assert.ok(amsSlotQuickActionSuccessMessage({ type: 'rescanAmsSlot', amsId: 0, slotId: 0 }))
  assert.equal(amsSlotQuickActionSuccessMessage({ type: 'refresh' }), null)
})
