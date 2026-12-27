import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { bridgeRpcSuccessMessageSchema } from './bridge-runtime.js'
import { partialWithoutDefaults } from './partial-without-defaults.js'
import { printFromLibrarySchema, printJobSchema } from './printer-contracts.js'

test('a field left out stays left out instead of taking its default', () => {
  const schema = partialWithoutDefaults(z.object({ level: z.enum(['on', 'off']).default('on'), name: z.string() }))
  assert.deepEqual(schema.parse({}), {})
  assert.deepEqual(schema.parse({ level: 'off' }), { level: 'off' })
  assert.equal(schema.safeParse({ level: 'sideways' }).success, false)
})

test('a saved print job does not gain print options it never recorded', () => {
  const printOptions = printJobSchema.shape.printOptions
  assert.deepEqual(printOptions.parse({ timelapse: true }), { timelapse: true })
  assert.equal(printOptions.parse(undefined), null)
})

test('a print request without nozzle sizes does not claim the printer has none', () => {
  const parsed = printFromLibrarySchema.parse({ fileId: 'file', printerId: 'printer' })
  assert.equal('currentNozzleDiameters' in parsed, false)
})

test('a bridge reply with no result is accepted, since JSON drops an undefined one', () => {
  const reply = JSON.parse(JSON.stringify({ type: 'bridge.rpc.success', id: '1', result: undefined })) as unknown
  assert.equal(bridgeRpcSuccessMessageSchema.safeParse(reply).success, true)
})
