import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { hasPrintTrayIssues, printTrayIssueEntry, shownTrayIssues } from './printTrayIssues'

const entryFor = (status: PrinterStatus | undefined) => printTrayIssueEntry({
  printer: { id: 'printer-1', model: 'H3C' }, status, plateFilaments: [{ id: 1 }], amsMapping: [-1]
})
const onlineRack = { online: true, ams: [], externalSpools: [], nozzleRack: { layout: 'direct', nozzles: [] } } as unknown as PrinterStatus

test('an offline printer is not asked for a slot nobody can choose, and still cannot print', () => {
  for (const status of [undefined, { ...onlineRack, online: false }]) {
    const entry = entryFor(status)
    assert.deepEqual(shownTrayIssues(entry), [])
    assert.equal(hasPrintTrayIssues([entry]), true)
  }
})

test('an online printer whose slot decides the hotend asks for one', () => {
  assert.deepEqual(shownTrayIssues(entryFor(onlineRack)).map((issue) => issue.kind), ['unmapped'])
})
