/** The drying codes of BambuStudio's `DevAms::DryStatus`, wherever a report carries one. */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { makeOfflineStatus, parseReport } from './bambu-report-parser.js'

type PrinterOf = Parameters<typeof parseReport>[1]
const printer = (model: 'H2D' | 'H3C' | 'P3C') => ({ id: 'p', serial: 'TEST', model, currentNozzleDiameters: [] }) as unknown as PrinterOf

/** `info` bits: the AMS type in 0-3, the drying status in 4-7. */
const info = (type: number, code: number) => (type | (code << 4)).toString(16)

/** The three places a status code arrives in: the unit itself, a zone of an AMS-3H, the P3C's module. */
const CARRIERS: Array<[string, (code: number, current?: PrinterStatus) => PrinterStatus]> = [
  ['unit', (code, current) => read('H2D', { ams: { ams: [{ id: 0, info: info(3, code), dry_time: 30, tray: [] }] } }, current)],
  ['zone', (code, current) => read('H3C', { ams: { ams: [{ id: 32, info: info(6, 0), tray: [], zone_info: [{ zone_id: 1, zone_slots: [7, 8], dry_time: 30, info: info(6, code) }] }] } }, current)],
  ['module', (code, current) => read('P3C', { ams: { ams: [{ id: 33, info: info(7, 0), tray: [] }] }, device: { ht: { state: 1 | (code << 2), remain_time: 30 } } }, current)]
]

function read(model: 'H2D' | 'H3C' | 'P3C', print: Record<string, unknown>, current?: PrinterStatus): PrinterStatus {
  const base = current ?? makeOfflineStatus(printer(model))
  return { ...base, ...parseReport({ print }, printer(model), base) }
}

test('every carrier of a drying status reads it as Bambu Studio does', () => {
  const expected = [
    [0, false, 'idle', null],
    [1, true, 'starting', null],
    [2, true, 'drying', null],
    [3, false, 'cooling', null],
    [4, false, 'finishing', null],
    [5, true, 'unknown', 'error'],
    [6, true, 'unknown', 'heatOutOfControl'],
    [7, false, 'idle', null]
  ] as const
  for (const [name, report] of CARRIERS) {
    for (const [code, active, phase, fault] of expected) {
      const unit = report(code).ams[0]!
      assert.deepEqual([unit.dryingActive, unit.dryingPhase, unit.dryingFault ?? null], [active, phase, fault], `${name} ${code}`)
    }
  }
})

test('a fault lasts until a report says otherwise', () => {
  for (const [name, report] of CARRIERS) {
    const faulty = report(5)
    const { model } = { unit: printer('H2D'), zone: printer('H3C'), module: printer('P3C') }[name as 'unit' | 'zone' | 'module'] as { model: 'H2D' | 'H3C' | 'P3C' }
    const silent = read(model, { ams: { ams: [{ id: faulty.ams[0]!.unitId, temp: '27.0', tray: [] }] } }, faulty)
    assert.equal(silent.ams[0]?.dryingFault, 'error', name)
    assert.equal(report(2, faulty).ams[0]?.dryingFault ?? null, null, name)
  }
})
