import assert from 'node:assert/strict'
import test from 'node:test'
import { FILAMENT_CHANGE_STEP_LABELS, BATCH_PULL_BACK_STEP_LABEL, UNNAMED_FILAMENT_STEP_LABEL, filamentChangeSlots, filamentChangeStepText, filamentHandPrompt } from './filament-change-steps.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'

const PULL_BACK = FILAMENT_CHANGE_STEP_LABELS[4]!
const PUSH = FILAMENT_CHANGE_STEP_LABELS[5]!

function hotend(address: number, filamentAtInlet: boolean): NozzleRackSlot {
  return { nozzleId: address, address, onRack: address !== 0, present: true, tool: 'hotend', filamentAtInlet, feedingSlot: null, boundAmsIds: [] } as unknown as NozzleRackSlot
}

/** A rack printer in the middle of a change. */
function changing(currentStepLabel: string, over: Partial<PrinterStatus['filamentChange']>, loaded: number[] = []): PrinterStatus {
  const nozzles = Array.from({ length: 9 }, (_, address) => hotend(address, loaded.includes(address)))
  const slots = (count: number) => Array.from({ length: count }, (_, slot) => ({ slot }))
  return {
    filamentChange: { currentStepLabel, currentStepIndex: 0, steps: [], ...over }, externalSpools: [],
    ams: [{ unitId: 32, type: 'ams-3h', slots: slots(9) }, { unitId: 33, type: 'ams-3p', slots: slots(7) }],
    nozzleRack: { layout: 'direct', nozzles }
  } as unknown as PrinterStatus
}

test('every step the parser can name has a text of its own', () => {
  for (const label of [...Object.values(FILAMENT_CHANGE_STEP_LABELS), BATCH_PULL_BACK_STEP_LABEL, UNNAMED_FILAMENT_STEP_LABEL]) {
    assert.ok(filamentChangeStepText(label), label)
  }
  assert.equal(filamentChangeStepText('Something new'), null)
})

test('the slots of a change are done, under way or still to come', () => {
  const slots = [0, 2, 4].map((slotId) => ({ amsId: 32, slotId }))
  const states = (index: number | null) => filamentChangeSlots(changing(PUSH, { slots, currentSlotIndex: index })).map((slot) => slot.state)
  assert.deepEqual(states(1), ['done', 'active', 'pending'])
  assert.deepEqual(states(null), ['pending', 'pending', 'pending'])
  assert.deepEqual(filamentChangeSlots(changing(PUSH, { slots, currentSlotIndex: 1, currentStepLabel: null, currentStepIndex: null })), [], 'no change runs')
})

test('someone is told what to do only where the printer cannot move the filament itself', () => {
  const prompt = (label: string, amsId: number, slotId: number) => filamentHandPrompt(changing(label, { slots: [{ amsId, slotId }], currentSlotIndex: 0 }))
  assert.deepEqual(prompt(PULL_BACK, 32, 2), { key: 'filament.change.pull-from-slot', params: { number: 3 } })
  assert.equal(prompt(PUSH, 32, 2), null, 'an AMS-3H feeds by itself')
  assert.equal(prompt(PUSH, 33, 2)?.key, 'filament.change.push-from-slot', 'an AMS-3P does not')
  assert.equal(prompt(PULL_BACK, 253, 0)?.key, 'filament.change.pull-from-hotend')
  assert.deepEqual(prompt(PUSH, 253, 0), { key: 'filament.change.push-into-hotend', params: { number: 3 } })
  assert.equal(prompt(FILAMENT_CHANGE_STEP_LABELS[2]!, 253, 0), null)
})

test('filaments pulled out together are ticked off as their hotends come empty', () => {
  const slots = [0, 2, 4].map((slotId) => ({ amsId: 32, slotId }))
  const status = changing(BATCH_PULL_BACK_STEP_LABEL, { slots, currentSlotIndex: null }, [2, 4])
  assert.deepEqual(filamentChangeSlots(status).map((slot) => slot.state), ['done', 'active', 'active'])
  assert.deepEqual(filamentHandPrompt(status), { key: 'filament.change.pull-several', params: { slots: '3, 5' } })
})
