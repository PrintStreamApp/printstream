import assert from 'node:assert/strict'
import test from 'node:test'
import { renderText, type WorkspacePrinterOutcome } from '@printstream/shared'
import { groupOutcomesByModel, outcomeBarLabelText, outcomeSummaryText } from './printerReliability'

test('model reliability sums outcomes across printers and sorts by weighted success rate', () => {
  const printers: WorkspacePrinterOutcome[] = [
    { printerId: 'a1', name: 'A1', model: 'X1C', successfulPrints: 9, failedPrints: 1, cancelledPrints: 2 },
    { printerId: 'a2', name: 'A2', model: 'X1C', successfulPrints: 0, failedPrints: 1, cancelledPrints: 3 },
    { printerId: 'b1', name: 'B1', model: 'P1S', successfulPrints: 1, failedPrints: 1, cancelledPrints: 0 },
    { printerId: 'u1', name: 'Unknown', model: 'unknown', successfulPrints: 0, failedPrints: 0, cancelledPrints: 1 }
  ]

  assert.deepEqual(groupOutcomesByModel(printers), [
    { key: 'P1S', name: 'P1S', printerCount: 1, successfulPrints: 1, failedPrints: 1, cancelledPrints: 0 },
    { key: 'X1C', name: 'X1C', printerCount: 2, successfulPrints: 9, failedPrints: 2, cancelledPrints: 5 },
    { key: 'unknown', name: 'Unknown', printerCount: 1, successfulPrints: 0, failedPrints: 0, cancelledPrints: 1 }
  ])
})

test('outcome sentences give each count its own plural text and keep the English', () => {
  const outcome = { key: 'a1', name: 'A1', successfulPrints: 1, failedPrints: 2, cancelledPrints: 0 }
  const summary = outcomeSummaryText(outcome)
  assert.equal(renderText('en-US', summary), '1 successful, 2 failed')
  assert.deepEqual(summary.params?.successful, { key: 'printer.reliability.successful-count', params: { count: 1 } })

  const withCancelled = { ...outcome, cancelledPrints: 1 }
  assert.equal(renderText('en-US', outcomeSummaryText(withCancelled)), '1 successful, 2 failed, 1 cancelled')
  assert.equal(renderText('en-US', outcomeBarLabelText(withCancelled)), 'A1: 1 successful, 2 failed, and 1 cancelled prints')
})
