import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseSpoolToAdoptTag, type DetectedSpool, type UntaggedSpoolCandidate } from './tag-adoption.js'

const detected: DetectedSpool = { trayUuid: 'UUID-A', trayInfoIdx: 'GFA00', color: '#00cfcfff', printerId: 'printer-1', amsId: 0, slotId: 2 }

function spool(id: string, over: Partial<UntaggedSpoolCandidate> = {}): UntaggedSpoolCandidate {
  return { id, bambuUuid: null, colorHex: '#00CFCF', loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null, ...over }
}

const here = (id: string, over: Partial<UntaggedSpoolCandidate> = {}) =>
  spool(id, { loadedPrinterId: 'printer-1', loadedAmsId: 0, loadedSlotId: 2, ...over })

test('a detected Bambu spool takes over the hand-entered spool the user assigned to that slot', () => {
  assert.equal(chooseSpoolToAdoptTag([spool('shelf'), here('here')], detected)?.id, 'here')
})

test('a look-alike the user did not assign to this slot is never matched', () => {
  // One part-used row on the shelf says nothing about a second, sealed spool of the same colour.
  assert.equal(chooseSpoolToAdoptTag([spool('shelf')], detected), null)
  assert.equal(chooseSpoolToAdoptTag([here('other-slot', { loadedSlotId: 3 })], detected), null)
  assert.equal(chooseSpoolToAdoptTag([here('other-printer', { loadedPrinterId: 'printer-2' })], detected), null)
})

test('the assigned spool must be the same colour, untagged, and the only one', () => {
  assert.equal(chooseSpoolToAdoptTag([here('red', { colorHex: '#FF0000' })], detected), null)
  assert.equal(chooseSpoolToAdoptTag([here('tagged', { bambuUuid: 'UUID-B' })], detected), null)
  assert.equal(chooseSpoolToAdoptTag([here('a'), here('b')], detected), null)
  assert.equal(chooseSpoolToAdoptTag([here('a')], { ...detected, color: null }), null)
})
