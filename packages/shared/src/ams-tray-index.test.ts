import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  amsTrayIndex,
  amsUnitLetter,
  amsUnitTypeFromCode,
  isPhysicalAmsTrayIndex,
  mappingNeedsExternalSpoolChangeAssist,
  trayIndexToAmsSlot,
  AMS_HT_TRAY_INDEX_MIN,
  AMS_TRAY_UNMAPPED,
  amsSlotBadge,
  amsUnitCode,
  isAmsHtUnitId,
  isExternalTrayIndex
} from './ams-tray-index.js'
import { amsSlotLabelText, amsUnitNameText, externalSpoolLabelText } from './print-compatibility.js'
import { formatAmsDryingRiskLabel } from './ams-drying.js'
import { renderText } from './messages/catalogs.js'
import { amsMappingEntrySchema, printerTrayMappingSchema } from './printer-contracts.js'

test('amsUnitTypeFromCode maps DevAmsType codes', () => {
  assert.equal(amsUnitTypeFromCode(0), 'ext-spool')
  assert.equal(amsUnitTypeFromCode(1), 'ams')
  assert.equal(amsUnitTypeFromCode(2), 'ams-lite')
  assert.equal(amsUnitTypeFromCode(3), 'ams-2-pro')
  assert.equal(amsUnitTypeFromCode(4), 'ams-ht')
  assert.equal(amsUnitTypeFromCode(5), 'ams-lite-mixed')
  assert.equal(amsUnitTypeFromCode(6), 'ams-3h')
  assert.equal(amsUnitTypeFromCode(7), 'ams-3p')
  assert.equal(amsUnitTypeFromCode(null), 'unknown')
  assert.equal(amsUnitTypeFromCode(99), 'unknown')
})

test('amsTrayIndex matches BambuStudio GetTrayIndexMap for classic AMS', () => {
  // unitId * 4 + slotId; a classic 4-unit layout spans 0-15.
  assert.equal(amsTrayIndex('ams', 0, 0), 0)
  assert.equal(amsTrayIndex('ams', 0, 3), 3)
  assert.equal(amsTrayIndex('ams-2-pro', 3, 3), 15)
  assert.equal(amsTrayIndex('ams-lite', 1, 2), 6)
})

test('amsTrayIndex uses the raw unit id for AMS HT (N3S)', () => {
  // The unit id itself (128-152) is the global tray index; slot is always 0.
  assert.equal(amsTrayIndex('ams-ht', 128, 0), 128)
  assert.equal(amsTrayIndex('ams-ht', 135, 0), 135)
})

test('amsTrayIndex offsets AMS Lite Mixed by 24', () => {
  assert.equal(amsTrayIndex('ams-lite-mixed', 0, 0), 24)
  assert.equal(amsTrayIndex('ams-lite-mixed', 0, 3), 27)
})

test('trayIndexToAmsSlot reverses the forward mapping', () => {
  assert.deepEqual(trayIndexToAmsSlot(0), { amsId: 0, slotId: 0 })
  assert.deepEqual(trayIndexToAmsSlot(15), { amsId: 3, slotId: 3 })
  assert.deepEqual(trayIndexToAmsSlot(128), { amsId: 128, slotId: 0 })
  assert.deepEqual(trayIndexToAmsSlot(152), { amsId: 152, slotId: 0 })
  // External virtual trays round-trip untouched.
  assert.deepEqual(trayIndexToAmsSlot(254), { amsId: 254, slotId: null })
  assert.deepEqual(trayIndexToAmsSlot(255), { amsId: 255, slotId: null })
  // Gaps between bands and negatives are rejected.
  assert.equal(trayIndexToAmsSlot(160), null)
  assert.equal(trayIndexToAmsSlot(-1), null)
})

test('round-trip forward then reverse for the H2 AMS HT band', () => {
  for (let unitId = AMS_HT_TRAY_INDEX_MIN; unitId <= AMS_HT_TRAY_INDEX_MIN + 5; unitId++) {
    const index = amsTrayIndex('ams-ht', unitId, 0)
    assert.deepEqual(trayIndexToAmsSlot(index), { amsId: unitId, slotId: 0 })
  }
})

test('isPhysicalAmsTrayIndex accepts real slots and rejects the gaps', () => {
  assert.equal(isPhysicalAmsTrayIndex(0), true)
  assert.equal(isPhysicalAmsTrayIndex(15), true)
  assert.equal(isPhysicalAmsTrayIndex(127), true)
  assert.equal(isPhysicalAmsTrayIndex(128), true)
  assert.equal(isPhysicalAmsTrayIndex(152), true)
  assert.equal(isPhysicalAmsTrayIndex(153), false)
  assert.equal(isPhysicalAmsTrayIndex(200), false)
  assert.equal(isPhysicalAmsTrayIndex(-1), false)
  assert.equal(isPhysicalAmsTrayIndex(1.5), false)
})

test('printerTrayMappingSchema accepts H2 AMS HT indices (regression for max(15) cap)', () => {
  // The bug: an 8-color H2C print mapped a color to an AMS HT tray (128+) and
  // the old max(15) cap rejected it with "Number must be less than or equal to 15".
  assert.equal(printerTrayMappingSchema.safeParse(128).success, true)
  assert.equal(printerTrayMappingSchema.safeParse(152).success, true)
  assert.equal(printerTrayMappingSchema.safeParse(15).success, true)
  assert.equal(printerTrayMappingSchema.safeParse(254).success, true)
  assert.equal(printerTrayMappingSchema.safeParse(255).success, true)
  // Still rejects the invalid gap between bands.
  assert.equal(printerTrayMappingSchema.safeParse(160).success, false)
  // -1 is not a tray. It is a legitimate ENTRY of a mapping array, which is a different
  // question and a different schema (below).
  assert.equal(printerTrayMappingSchema.safeParse(-1).success, false)
})

test('amsMappingEntrySchema accepts the unmapped sentinel that a tray index rejects', () => {
  // The bug: `ams_mapping` is positional over the project's filaments, so a plate that skips
  // one carries -1 at that index (BambuStudio does the same). Validating those entries as
  // TRAY INDICES made an override-less re-print of any such job throw "Invalid AMS tray
  // index" before it could dispatch.
  assert.equal(amsMappingEntrySchema.safeParse(AMS_TRAY_UNMAPPED).success, true)
  assert.equal(amsMappingEntrySchema.safeParse(-1).success, true)
  // Everything a tray index accepts, an entry still accepts.
  assert.equal(amsMappingEntrySchema.safeParse(0).success, true)
  assert.equal(amsMappingEntrySchema.safeParse(128).success, true)
  assert.equal(amsMappingEntrySchema.safeParse(255).success, true)
  // And the sentinel is exactly -1: no other negative, and no widening of the invalid gap.
  assert.equal(amsMappingEntrySchema.safeParse(-2).success, false)
  assert.equal(amsMappingEntrySchema.safeParse(160).success, false)
  assert.equal(amsMappingEntrySchema.safeParse(-1.5).success, false)
})

test('external spool change assist requires multiple filaments on one external spool', () => {
  assert.equal(mappingNeedsExternalSpoolChangeAssist([255]), false)
  assert.equal(mappingNeedsExternalSpoolChangeAssist([254]), false)
  assert.equal(mappingNeedsExternalSpoolChangeAssist([255, 254]), false)
  assert.equal(mappingNeedsExternalSpoolChangeAssist([255, 255]), true)
  assert.equal(mappingNeedsExternalSpoolChangeAssist([254, 254]), true)
  assert.equal(mappingNeedsExternalSpoolChangeAssist([0, 255, -1, 255]), true)
  assert.equal(mappingNeedsExternalSpoolChangeAssist(undefined), false)
})

test('amsUnitLetter folds the AMS HT band (128+) back to A-Y', () => {
  assert.equal(amsUnitLetter(0), 'A')
  assert.equal(amsUnitLetter(25), 'Z')
  assert.equal(amsUnitLetter(26), 'AA')
  // AMS HT units are numbered from 128; Bambu labels them A-Y by (id - 128).
  assert.equal(amsUnitLetter(128), 'A')
  assert.equal(amsUnitLetter(130), 'C')
})

test('an AMS HT is named HT-A, as BambuStudio labels it, never AMS A', () => {
  assert.equal(isAmsHtUnitId(128), true)
  assert.equal(isAmsHtUnitId(0), false)
  assert.equal(amsUnitCode(0), 'A')
  assert.equal(amsUnitCode(128), 'HT-A')
  assert.equal(amsUnitCode(129), 'HT-B')
  assert.equal(amsSlotBadge(0, 1), 'A2')
  assert.equal(amsSlotBadge(128, 0), 'HT-A')
  // The API's refusals and the dialogs' slot names, through the catalog.
  assert.equal(renderText('en-US', amsSlotLabelText(0, 1)), 'AMS A slot 2')
  assert.equal(renderText('en-US', amsSlotLabelText(129, 0)), 'HT-B')
  assert.equal(renderText('en-US', amsUnitNameText(128)), amsUnitCode(128))
  // The drying warning names the slot the same way.
  assert.equal(renderText('en-US', formatAmsDryingRiskLabel(128, { slot: 0, filamentType: 'PLA', maxSafeTemperature: 45 })), 'HT-A, PLA: safe up to 45 °C')
})

test('rack-built AMS slots use their own index bands and round-trip', () => {
  // BambuStudio `DevFilaSystem::GetTrayIndexMap`: ZMULTI_A = 28 + slot, ZMULTI_B = 37 + slot.
  for (let slot = 0; slot < 9; slot += 1) {
    assert.equal(amsTrayIndex('ams-3h', 32, slot), 28 + slot)
    assert.deepEqual(trayIndexToAmsSlot(28 + slot), { amsId: 32, slotId: slot })
  }
  for (let slot = 0; slot < 7; slot += 1) {
    assert.equal(amsTrayIndex('ams-3p', 33, slot), 37 + slot)
    assert.deepEqual(trayIndexToAmsSlot(37 + slot), { amsId: 33, slotId: slot })
  }
  assert.equal(renderText('en-US', amsUnitNameText(32)), 'AMS-3H')
  assert.equal(renderText('en-US', amsSlotLabelText(33, 2)), 'AMS-3P slot 3')
  assert.equal(amsSlotBadge(32, 8), '9')
})

test('a nozzle rack has one external spool per hotend, numbered down from 255', () => {
  assert.deepEqual([246, 247, 253, 255, 256].map(isExternalTrayIndex), [false, true, true, true, false])
  assert.deepEqual(trayIndexToAmsSlot(247), { amsId: 247, slotId: null })
  assert.equal(printerTrayMappingSchema.safeParse(247).success, true)
  assert.equal(printerTrayMappingSchema.safeParse(246).success, false)
  assert.equal(renderText('en-US', externalSpoolLabelText(253, 9)), 'Ext-3')
  assert.equal(renderText('en-US', externalSpoolLabelText(254, 2)), 'Ext-L')
  assert.equal(mappingNeedsExternalSpoolChangeAssist([255, 254, 253]), false)
  assert.equal(mappingNeedsExternalSpoolChangeAssist([253, 253]), true)
})
