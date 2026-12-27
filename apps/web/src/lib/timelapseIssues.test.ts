import assert from 'node:assert/strict'
import test from 'node:test'
import type { ConfirmDialogOptions } from '../components/PromptDialogProvider'
import { confirmTimelapseRisks, timelapseNeedsMemoryCard, timelapseUnavailableReason } from './timelapseIssues'

test('a plate the printer records nothing of says why, and any other does not', () => {
  assert.match(timelapseUnavailableReason(['noVideoSpiralVase']) ?? '', /spiral vase/)
  assert.match(timelapseUnavailableReason(['surfaceMarks', 'noVideoByObject']) ?? '', /by object/)
  assert.ok(timelapseUnavailableReason(['noVideo']))
  assert.equal(timelapseUnavailableReason(['surfaceMarks', 'smoothNeedsTower']), null)
  assert.equal(timelapseUnavailableReason(undefined), null)
})

test('only a print sent with timelapse on, and with something to lose, is confirmed', async () => {
  const asked: ConfirmDialogOptions[] = []
  const answer = (reply: boolean) => async (options: ConfirmDialogOptions) => { asked.push(options); return reply }

  assert.equal(await confirmTimelapseRisks(false, ['surfaceMarks'], answer(false)), true)
  assert.equal(await confirmTimelapseRisks(true, [], answer(false)), true)
  assert.equal(await confirmTimelapseRisks(true, undefined, answer(false)), true)
  assert.equal(asked.length, 0)

  assert.equal(await confirmTimelapseRisks(true, ['surfaceMarks', 'smoothNeedsTower'], answer(false)), false)
  assert.match(String(asked[0]?.description), /marks on the surface.*prime tower/s)
  assert.equal(await confirmTimelapseRisks(true, ['surfaceMarks'], answer(true)), true)
})

test('only a recording saved to built-in storage the printer has needs no memory card', () => {
  assert.equal(timelapseNeedsMemoryCard('internal', true), false)
  assert.equal(timelapseNeedsMemoryCard('external', true), true)
  assert.equal(timelapseNeedsMemoryCard('internal', false), true)
})
