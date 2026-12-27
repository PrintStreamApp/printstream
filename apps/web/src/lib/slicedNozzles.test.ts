import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { mixesNozzleSizes, slicedNozzlesByFilament, slotHotendIssue } from './slicedNozzles'

/** The H3C built-in AMS slots are trays 28 on, and slot `n` feeds hotend `n`. */
const FIRST_SLOT = 28

/** An H3C whose first hotend is 0.4 mm and second 0.2 mm; the third does not vouch for its size. */
function h3c(): Pick<PrinterStatus, 'nozzles' | 'nozzleRack'> {
  const hotend = (address: number, diameter: string, infoReliable = true) => ({
    nozzleId: address, address, onRack: true, present: true, diameter, flow: 'standard', infoReliable, health: 'normal', tool: 'nozzle'
  })
  return {
    nozzles: [],
    nozzleRack: { layout: 'direct', status: 'idle', nozzles: [hotend(0, '0.4'), hotend(1, '0.2'), hotend(2, '0.6', false)] }
  } as unknown as Pick<PrinterStatus, 'nozzles' | 'nozzleRack'>
}

test('a file of one size gives it to every material, and does not name it per row', () => {
  const nozzles = slicedNozzlesByFilament([{ id: 1 }, { id: 2 }], ['0.4'])
  assert.equal(nozzles.get(2)?.nozzleDiameter, '0.4')
  assert.equal(mixesNozzleSizes(nozzles), false)
})

test('a file of several sizes names each material its own', () => {
  const nozzles = slicedNozzlesByFilament([{ id: 1, nozzleDiameter: '0.2' }, { id: 2, nozzleDiameter: '0.4' }], ['0.2', '0.4'])
  assert.equal(nozzles.get(1)?.nozzleDiameter, '0.2')
  assert.equal(mixesNozzleSizes(nozzles), true)
  assert.equal(slicedNozzlesByFilament([{ id: 1 }], ['0.2', '0.4']).get(1)?.nozzleDiameter, null)
})

test('a slot is marked only when its hotend is known to be wrong', () => {
  const needs = { nozzleDiameter: '0.2', nozzleFlow: null }
  assert.equal(slotHotendIssue(h3c(), FIRST_SLOT, needs)?.selectedDiameter, '0.4')
  assert.equal(slotHotendIssue(h3c(), FIRST_SLOT + 1, needs), null)
  assert.equal(slotHotendIssue(h3c(), FIRST_SLOT + 2, needs), null)
})

test('a printer whose slots do not choose the nozzle marks none', () => {
  assert.equal(slotHotendIssue({ nozzles: [], nozzleRack: null }, 0, { nozzleDiameter: '0.2', nozzleFlow: null }), null)
})
