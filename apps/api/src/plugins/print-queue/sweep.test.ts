/**
 * The rules of one "start all" pass: who gets which item, and what a refused start means for the item
 * and for the printer.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sweepQueue, type QueueSweepHost } from './sweep.js'

type Item = { id: string }
class Refusal extends Error {}

/** A pass over printers and items named by letters; `fails` names the starts that throw, as "printer:item". */
async function sweep(printers: string[], items: string[], options: { fails?: Record<string, Error>; taken?: string[]; failAfterAccept?: string } = {}) {
  const log: string[] = []
  const host: QueueSweepHost<Item, string> = {
    match: () => ({ amsMapping: [0] }),
    claim: async (item) => !options.taken?.includes(item.id),
    release: async (item, printer) => { log.push(`release ${printer}:${item.id}`) },
    start: async (item, printer, _mapping, onAccepted) => {
      const key = `${printer}:${item.id}`
      const failure = options.fails?.[key]
      if (failure) throw failure
      onAccepted()
      if (options.failAfterAccept === key) throw new Error('could not record the job')
      return `job-${key}`
    },
    isRefusal: (error) => error instanceof Refusal,
    onFailure: (item, printer) => { log.push(`fail ${printer}:${item.id}`) }
  }
  const started = await sweepQueue(printers, items.map((id) => ({ id })), host)
  return { started: started.map(({ jobId }) => jobId), log }
}

test('each idle printer gets one item, in order', async () => {
  assert.deepEqual((await sweep(['a', 'b'], ['1', '2', '3'])).started, ['job-a:1', 'job-b:2'])
})

test('an item one printer refuses goes to the next, and the refusing printer takes another', async () => {
  const { started, log } = await sweep(['a', 'b'], ['1', '2'], { fails: { 'a:1': new Refusal() } })
  assert.deepEqual(started, ['job-a:2', 'job-b:1'])
  assert.deepEqual(log, ['fail a:1', 'release a:1'])
})

test('an item every printer refuses holds up neither the queue nor a printer', async () => {
  const fails = { 'a:1': new Refusal(), 'b:1': new Refusal() }
  assert.deepEqual((await sweep(['a', 'b'], ['1', '2', '3'], { fails })).started, ['job-a:2', 'job-b:3'])
})

test('any other failure is not tried again on every printer', async () => {
  const { started, log } = await sweep(['a', 'b'], ['1', '2'], { fails: { 'a:1': new Error('bridge timed out') } })
  assert.deepEqual(started, ['job-b:2'])
  assert.deepEqual(log, ['fail a:1', 'release a:1'])
})

test('a print that was accepted is never given back, and an item someone else took is left to them', async () => {
  const accepted = await sweep(['a', 'b'], ['1'], { failAfterAccept: 'a:1' })
  assert.deepEqual([accepted.started, accepted.log], [[], ['fail a:1']])
  assert.deepEqual((await sweep(['a', 'b'], ['1', '2'], { taken: ['1'] })).started, ['job-b:2'])
})
