/**
 * The paused-print extrusion prompt (Retry and Continue) and the nozzle-rack check before a print
 * starts. The older step-label route into the prompt is covered in `printer.test.ts`.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getConfirmAmsFilamentExtrudedAvailability,
  getIgnoreHmsErrorAvailability,
  getPrintStartAvailability,
  getPausedPrinterActions,
  getPrinterRecoveryActions,
  getRetryAmsFilamentChangeAvailability,
  isFilamentExtrusionPromptOpen
} from './printer-actions.js'
import { evaluateQueuePlacementConstraints } from './print-queue.js'
import type { PrinterError, PrinterStatus } from './printer-contracts.js'

const noStep = { currentStepIndex: null, currentStepLabel: null, steps: [] }

function paused(deviceError: PrinterError | null, filamentChange = noStep) {
  return { online: true, stage: 'paused' as const, subStage: null, jobId: 'job-1', deviceError, hmsErrors: [], filamentChange }
}

test('an error whose vendor actions name the answers opens the extrusion prompt, whatever the step', () => {
  // BambuStudio's "filament extruded" and "retry" buttons belong to the error, not to a step code.
  const status = paused({ code: '07FF8007', message: 'Check the nozzle', actions: ['confirmAmsFilamentExtruded', 'retryAmsFilamentChange'] })
  assert.equal(isFilamentExtrusionPromptOpen(status), true)
  assert.equal(getConfirmAmsFilamentExtrudedAvailability(status).allowed, true)
  assert.equal(getRetryAmsFilamentChangeAvailability(status).allowed, true)
  assert.deepEqual(getPausedPrinterActions(status).map((action) => action.id), ['retryAmsFilamentChange', 'confirmAmsFilamentExtruded'])
})

test('only the answer the vendor names is offered, beside its other actions', () => {
  const retryOnly = paused({ code: '07FF8007', message: 'Check the nozzle', actions: ['retryAmsFilamentChange', 'ignoreHmsError', 'resume'] })
  assert.deepEqual(getPausedPrinterActions(retryOnly).map((action) => action.id), ['retryAmsFilamentChange', 'resume', 'ignoreHmsError'])
  assert.equal(getIgnoreHmsErrorAvailability(retryOnly).allowed, true)

  // Two buttons both reading "Continue" would be a guess for the user, so the prompt's wins.
  const both = paused({ code: '07FF8007', message: 'Check the nozzle', actions: ['confirmAmsFilamentExtruded', 'ignoreHmsError', 'resume'] })
  assert.deepEqual(getPausedPrinterActions(both).map((action) => action.id), ['confirmAmsFilamentExtruded', 'resume'])
})

test('the prompt stays closed without either signal, and off a paused print', () => {
  const plain = paused({ code: '07008011', message: 'Build plate mismatch', actions: ['ignoreHmsError'] })
  assert.equal(isFilamentExtrusionPromptOpen(plain), false)
  assert.equal(getConfirmAmsFilamentExtrudedAvailability(plain).allowed, false)

  // "Check filament location" is an ordinary step of any load, so it must not open the prompt.
  const checking = paused(null, { currentStepIndex: 0, currentStepLabel: 'Check filament location', steps: ['Check filament location'] })
  assert.equal(isFilamentExtrusionPromptOpen(checking), false)

  const printing = { ...paused({ code: '07FF8007', message: null, actions: ['confirmAmsFilamentExtruded'] }), stage: 'printing' as const }
  assert.equal(getConfirmAmsFilamentExtrudedAvailability(printing).allowed, false)
})

test('a health message that lingers beside another error does not open the prompt', () => {
  const lingering = {
    ...paused({ code: '07008011', message: 'Build plate mismatch', actions: ['ignoreHmsError'] }),
    hmsErrors: [{ code: '07FF8007', message: null, actions: ['retryAmsFilamentChange' as const] }]
  }
  assert.equal(isFilamentExtrusionPromptOpen(lingering), false)
})

test('a direct-feed rack\'s batch pull-back step is not mistaken for the prompt', () => {
  const pulling = paused(null, { currentStepIndex: 0, currentStepLabel: 'Batch pull back the filaments', steps: ['Batch pull back the filaments'] })
  assert.equal(isFilamentExtrusionPromptOpen(pulling), false)
})

const rack = (status: string | null, layout = 'direct') => ({ nozzleRack: status === null ? null : { status, layout } }) as unknown as Pick<PrinterStatus, 'nozzleRack'>

test('a print may not start while the nozzle rack is known to be moving', () => {
  assert.equal(getPrintStartAvailability(rack('pickHotend')).allowed, false)
  assert.equal(getPrintStartAvailability(rack('refreshHotendInfo')).allowed, false)
  assert.equal(getPrintStartAvailability(rack('idle')).allowed, true)
})

test('a printer without a rack, or with a rack that has not said what it is doing, is never refused', () => {
  assert.equal(getPrintStartAvailability(rack(null)).allowed, true)
  assert.equal(getPrintStartAvailability(rack('unknown')).allowed, true)
  assert.equal(getPrintStartAvailability(null).allowed, true)
  assert.equal(getPrintStartAvailability(rack('pickHotend', 'ab')).allowed, true, 'an idle H2C has never been captured')
})

test('the queue waits for a moving rack instead of dispatching into a refusal', () => {
  const item = { targetKind: 'any', targetPrinterId: null, targetModel: null, requiredFilaments: [], compatibleModels: [] }
  const context = (status: string) => ({
    printerId: 'p', model: 'H3C', status: { online: true, stage: 'idle', nozzleRack: { status, layout: 'direct', nozzles: [] } }
  })
  type Args = Parameters<typeof evaluateQueuePlacementConstraints>
  const evaluate = (status: string) => evaluateQueuePlacementConstraints(item as unknown as Args[0], context(status) as unknown as Args[1])
  assert.deepEqual(evaluate('placeHotend'), { eligible: true, idle: false, reason: null })
  assert.deepEqual(evaluate('idle'), { eligible: true, idle: true, reason: null })
})

test('no printer starts a print while it changes filament, and the queue waits for it', () => {
  const changing = (currentStepIndex: number | null) => ({ currentStepIndex, currentStepLabel: null, steps: [] })
  for (const nozzleRack of [null, { status: 'idle', layout: 'direct' }, { status: 'idle', layout: 'ab' }]) {
    const status = (step: number | null) => ({ nozzleRack, filamentChange: changing(step) }) as unknown as PrinterStatus
    assert.equal(getPrintStartAvailability(status(0)).reason?.key, 'printer.action-blocked.current-extruder-busy-changing-filament')
    assert.equal(getPrintStartAvailability(status(null)).allowed, true)
  }
  const item = { targetKind: 'any', targetPrinterId: null, targetModel: null, requiredFilaments: [], compatibleModels: [] }
  type Args = Parameters<typeof evaluateQueuePlacementConstraints>
  const evaluate = (step: number | null) => evaluateQueuePlacementConstraints(item as unknown as Args[0], {
    printerId: 'p', model: 'P1S', status: { online: true, stage: 'idle', nozzleRack: null, filamentChange: changing(step) }
  } as unknown as Args[1])
  assert.deepEqual(evaluate(2), { eligible: true, idle: false, reason: null })
  assert.deepEqual(evaluate(null), { eligible: true, idle: true, reason: null })
})

test('a load that got stuck outside a print can be retried', () => {
  const stuck = (failed: boolean) => ({
    online: true, stage: 'idle', filamentChange: { currentStepIndex: 0, currentStepLabel: 'Grab new filament', steps: [], failed }
  } as Parameters<typeof getRetryAmsFilamentChangeAvailability>[0])
  assert.equal(getRetryAmsFilamentChangeAvailability(stuck(true)).allowed, true)
  assert.equal(getRetryAmsFilamentChangeAvailability(stuck(false)).allowed, false)
  const recovery = getPrinterRecoveryActions({ ...stuck(true), subStage: null, deviceError: null, hmsErrors: [], jobId: null, ams: [], externalSpools: [] } as unknown as Parameters<typeof getPrinterRecoveryActions>[0])
  assert.deepEqual(recovery.filter((action) => /Filament/.test(action.id)), [], 'the card does not offer it twice')
})
