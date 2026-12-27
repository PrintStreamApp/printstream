/**
 * The printer card's slot menu and the print dialog's slot menu both send these commands, so they
 * must address the slot that was clicked and heat to its filament, never to a stale default.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AmsSlot, AmsUnit, ExternalSpool } from '@printstream/shared'
import { FALLBACK_FILAMENT_CHANGE_TEMP, amsSlotQuickActionCommand, amsSlotQuickActionSuccessMessage, externalSpoolChangeCommand } from './amsSlotCommands'

const UNIT = { unitId: 1, nozzleId: 0, slots: [] } as unknown as AmsUnit

function makeSlot(overrides: Partial<AmsSlot> = {}): AmsSlot {
  return { slot: 2, filamentType: 'PLA', trayInfoIdx: null, ...overrides } as AmsSlot
}

test('rescan and reset address the clicked unit and slot', () => {
  assert.deepEqual(amsSlotQuickActionCommand('rescan', UNIT, makeSlot(), undefined), { type: 'rescanAmsSlot', amsId: 1, slotId: 2 })
  assert.deepEqual(amsSlotQuickActionCommand('reset', UNIT, makeSlot(), undefined), { type: 'resetAmsSlot', amsId: 1, slotId: 2 })
})

test('load and unload feed the unit\'s nozzle at the slot filament\'s temperature', () => {
  const load = amsSlotQuickActionCommand('load', UNIT, makeSlot({ filamentType: 'PETG' }), undefined)
  const unload = amsSlotQuickActionCommand('unload', UNIT, makeSlot({ filamentType: 'PETG' }), undefined)

  assert.equal(load.type, 'loadAmsFilament')
  assert.equal(unload.type, 'unloadAmsFilament')
  for (const command of [load, unload]) {
    assert.ok('extruderId' in command && command.extruderId === 0)
    assert.ok('nozzleTemp' in command && typeof command.nozzleTemp === 'number')
  }
})

test('a slot with no known filament falls back to the shared default heat', () => {
  const command = amsSlotQuickActionCommand('load', UNIT, makeSlot({ filamentType: null }), undefined)

  assert.ok('nozzleTemp' in command && command.nozzleTemp === FALLBACK_FILAMENT_CHANGE_TEMP)
})

test('only slot commands get a slot confirmation', () => {
  assert.ok(amsSlotQuickActionSuccessMessage({ type: 'rescanAmsSlot', amsId: 0, slotId: 0 }))
  assert.equal(amsSlotQuickActionSuccessMessage({ type: 'refresh' }), null)
})

test('a load also says what to pull the loaded filament back at, and only when the same nozzle has one', () => {
  const loadedWith = (filamentType: string | null, nozzleId = 0) => ({
    ams: [{ ...UNIT, nozzleId, slots: [makeSlot({ slot: 0, filamentType, active: true }), makeSlot()] }] as AmsUnit[],
    externalSpools: []
  })
  const load = (status: Parameters<typeof amsSlotQuickActionCommand>[3]) => amsSlotQuickActionCommand('load', UNIT, makeSlot({ filamentType: 'PLA' }), status)
  const petg = amsSlotQuickActionCommand('unload', UNIT, makeSlot({ filamentType: 'PETG' }), undefined)
  assert.ok('nozzleTemp' in petg)

  const replacing = load(loadedWith('PETG'))
  assert.ok('currentNozzleTemp' in replacing && replacing.currentNozzleTemp === petg.nozzleTemp)
  assert.ok('nozzleTemp' in replacing && replacing.nozzleTemp !== petg.nozzleTemp)
  for (const status of [undefined, { ams: [], externalSpools: [] }, loadedWith('PETG', 1), loadedWith(null)]) {
    assert.equal('currentNozzleTemp' in load(status), false)
  }

  const external = { amsId: 255, nozzleId: 0, filamentType: 'PLA', trayInfoIdx: null, active: false } as ExternalSpool
  assert.equal((externalSpoolChangeCommand('load', external, loadedWith('PETG')) as { currentNozzleTemp?: number }).currentNozzleTemp, petg.nozzleTemp)
  assert.equal('currentNozzleTemp' in externalSpoolChangeCommand('unload', external, loadedWith('PETG')), false)
  const fromHolder = load({ ams: [], externalSpools: [{ ...external, filamentType: 'PETG', active: true }] })
  assert.ok('currentNozzleTemp' in fromHolder && fromHolder.currentNozzleTemp === petg.nozzleTemp)
})
