/**
 * The print dialog's "Set up spool" opens the printer card's slot editors, so the tray it was
 * clicked on must resolve to the same unit and slot the card would hand them, and the open
 * editor must follow live status the way the card's does.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AmsSlot, AmsUnit, ExternalSpool, PrinterStatus } from '@printstream/shared'
import { resolveLiveSlotEditTarget, slotEditTargetForTray } from './slotEditTarget'

/** Only the fields these helpers read; the rest of a status is irrelevant to them. */
function makeStatus(ams: AmsUnit[], externalSpools: ExternalSpool[] = []): PrinterStatus {
  return { ams, externalSpools } as unknown as PrinterStatus
}

function makeSlot(slot: number, overrides: Partial<AmsSlot> = {}): AmsSlot {
  return { slot, filamentType: null, color: null, occupied: true, ...overrides } as AmsSlot
}

function makeUnit(unitId: number, slots: AmsSlot[]): AmsUnit {
  return { unitId, slots } as unknown as AmsUnit
}

function makeExternal(amsId: number, overrides: Partial<ExternalSpool> = {}): ExternalSpool {
  return { amsId, filamentType: null, color: null, ...overrides } as ExternalSpool
}

test('an AMS tray resolves to its unit and slot, not slot 0 of unit 0', () => {
  const target = makeSlot(2)
  const status = makeStatus([makeUnit(0, [makeSlot(0), makeSlot(2)]), makeUnit(1, [makeSlot(0), target])])

  const resolved = slotEditTargetForTray(status, { kind: 'ams', mappingValue: 6, amsUnitId: 1, amsSlotId: 2 })

  assert.equal(resolved?.kind, 'ams')
  assert.equal(resolved?.kind === 'ams' ? resolved.unit.unitId : null, 1)
  assert.equal(resolved?.kind === 'ams' ? resolved.slot : null, target)
})

test('an external tray resolves by its virtual tray id', () => {
  const right = makeExternal(255)
  const status = makeStatus([], [makeExternal(254), right])

  const resolved = slotEditTargetForTray(status, { kind: 'external', mappingValue: 255 })

  assert.deepEqual(resolved, { kind: 'external', spool: right })
})

test('a tray status no longer reports opens nothing', () => {
  const status = makeStatus([makeUnit(0, [makeSlot(0)])])

  assert.equal(slotEditTargetForTray(status, { kind: 'ams', mappingValue: 3, amsUnitId: 0, amsSlotId: 3 }), null)
  assert.equal(slotEditTargetForTray(status, { kind: 'ams', mappingValue: 0 }), null)
  assert.equal(slotEditTargetForTray(status, { kind: 'external', mappingValue: 254 }), null)
  assert.equal(slotEditTargetForTray(undefined, { kind: 'external', mappingValue: 254 }), null)
})

test('an open editor follows the slot as status updates it', () => {
  const opened = { kind: 'ams' as const, unit: makeUnit(0, [makeSlot(1)]), slot: makeSlot(1) }
  const identified = makeSlot(1, { filamentType: 'PLA', color: '#00FF00' })
  const status = makeStatus([makeUnit(0, [identified])])

  const live = resolveLiveSlotEditTarget(status, opened)

  assert.equal(live.kind === 'ams' ? live.slot : null, identified)
})

test('an open editor keeps its snapshot through a status gap', () => {
  const opened = { kind: 'external' as const, spool: makeExternal(254, { filamentType: 'PETG' }) }

  assert.equal(resolveLiveSlotEditTarget(undefined, opened), opened)
  assert.equal(resolveLiveSlotEditTarget(makeStatus([]), opened), opened)
})
