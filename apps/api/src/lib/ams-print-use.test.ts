import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { applyPrintUse } from './ams-print-use.js'

type Units = PrinterStatus['ams']
const units = (...used: Array<boolean | undefined>): Units => [{
  unitId: 32, slots: used.map((usedByPrint, slot) => ({ slot, ...(usedByPrint === undefined ? {} : { usedByPrint }) }))
}] as unknown as Units
const usedOf = (result: Units) => result[0]!.slots.map((slot) => slot.usedByPrint)
const trays = (...status: number[]) => ({ ams: { ams: [{ id: '32', tray: status.map((print_status, id) => ({ id: String(id), print_status })) }] } })

test('the job mapping says which slots are used, and an empty one says nothing', () => {
  const mapped = applyPrintUse(units(undefined, undefined, undefined), { mapping: [(32 << 8) | 1, 0xffff, (1 << 8) | 2] }, [])
  assert.deepEqual(usedOf(mapped), [false, true, false])
  assert.deepEqual(usedOf(applyPrintUse(mapped, { mapping: [] }, mapped)), [undefined, undefined, undefined])
})

test('what a tray says of itself wins over the mapping, a waiting refill included', () => {
  assert.deepEqual(usedOf(applyPrintUse(units(undefined, undefined, undefined), { ...trays(0, 1, 2), mapping: [32 << 8] }, [])), [false, true, true])
})

test('a report about something else keeps what was known', () => {
  const rebuilt = units(undefined, undefined)
  assert.deepEqual(usedOf(applyPrintUse(rebuilt, {}, units(true, false))), [true, false])
  const same = units(true, false)
  assert.equal(applyPrintUse(same, { nozzle_temper: 200 }, same), same)
})
