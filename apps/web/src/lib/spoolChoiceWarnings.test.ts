import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterStatus, ThreeMfProjectFilament } from '@printstream/shared'
import type { PrinterTrayOption } from './libraryViewHelpers'
import { mixesSourcesOnOneNozzle, spoolChoiceWarnings } from './spoolChoiceWarnings'

const filaments = [1, 2].map((id) => ({ id, filamentType: 'PLA', filamentName: null, color: '#FFFFFF', nozzleId: null })) as unknown as ThreeMfProjectFilament[]

function tray(mappingValue: number, kind: PrinterTrayOption['kind'], nozzleId: number | null = null, filamentType: string | null = 'PLA'): [number, PrinterTrayOption] {
  return [mappingValue, { mappingValue, kind, nozzleId, filamentType, trayInfoIdx: null } as unknown as PrinterTrayOption]
}

function choice(trays: Array<[number, PrinterTrayOption]>, status?: Partial<PrinterStatus>) {
  return { mapping: trays.map(([value]) => value), trayByMappingValue: new Map(trays), filaments, status: status as PrinterStatus | undefined }
}

test('one nozzle fed by the AMS and an external spool is warned about', () => {
  assert.equal(mixesSourcesOnOneNozzle(choice([tray(0, 'ams'), tray(255, 'external')])), true)
  assert.equal(mixesSourcesOnOneNozzle(choice([tray(0, 'ams'), tray(1, 'ams')])), false)
})

test('on two nozzles each source has its own, so nothing is swapped by hand', () => {
  assert.equal(mixesSourcesOnOneNozzle(choice([tray(0, 'ams', 0), tray(254, 'external', 1)])), false)
  assert.equal(mixesSourcesOnOneNozzle(choice([tray(0, 'ams', 0), tray(255, 'external', 0)])), true)
})

test('on a rack that feeds its hotends directly the hotend decides, not the one extruder', () => {
  const status = { nozzleRack: { layout: 'direct', nozzles: [] } } as unknown as Partial<PrinterStatus>
  // Built-in slot 9 beside the external spool of hotend 4, then of hotend 9.
  assert.equal(mixesSourcesOnOneNozzle(choice([tray(36, 'ams', 0), tray(252, 'external', 0)], status)), false)
  assert.equal(mixesSourcesOnOneNozzle(choice([tray(36, 'ams', 0), tray(247, 'external', 0)], status)), true)
})

test('a spool nobody described is warned about once', () => {
  assert.equal(spoolChoiceWarnings(choice([tray(0, 'ams', null, null), tray(1, 'ams', null, null)])).length, 1)
  assert.deepEqual(spoolChoiceWarnings(choice([tray(0, 'ams'), tray(1, 'ams')])), [])
})
