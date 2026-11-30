import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FilamentSpool } from '@printstream/shared'
import {
  applyFilters, sortSpools, groupSpools, spoolTitle, spoolIdentityLabel, findLoadedSpoolForSlot,
  friendlyColorName, formatLoadedLocation, loadedLocationParts, deriveFacets, EMPTY_FILTERS
} from './filters'
import { applyLocale } from '../../localization/i18n'

function makeSpool(overrides: Partial<FilamentSpool> = {}): FilamentSpool {
  const base: FilamentSpool = {
    id: 'spool-1',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    deletedAt: null,
    archivedAt: null,
    brand: 'Bambu',
    filamentType: 'PLA',
    materialSubtype: null,
    colorName: 'Scarlet Red',
    colorHex: '#C12E1F',
    colors: ['#C12E1F'],
    trayInfoIdx: 'GFA00',
    bambuUuid: null,
    slicingPresetName: null,
  serial: null,
  productCode: null,
    nozzleTempMin: null,
    nozzleTempMax: null,
    diameterMm: 1.75,
    netWeightGrams: 1000,
    spoolCoreGrams: null,
    remainingGrams: 500,
    remainPercent: 50,
    remainSource: 'manual',
    status: 'available',
    costCents: null,
    currency: null,
    purchasedAt: null,
    vendor: null,
    notes: null,
    loadedPrinterId: null,
    loadedPrinterName: null,
    loadedPrinterModel: null,
    loadedAmsId: null,
    loadedSlotId: null,
    loadedAt: null,
    lastSeenAt: null
  }
  return { ...base, ...overrides }
}

test('spoolTitle combines brand, material and colour', () => {
  assert.equal(spoolTitle(makeSpool()), 'Bambu PLA: Scarlet Red')
  assert.equal(spoolTitle(makeSpool({ brand: null, colorName: null, colorHex: null })), 'PLA')
})

test('spoolIdentityLabel is brand + material, without colour', () => {
  assert.equal(spoolIdentityLabel(makeSpool({ brand: "Michael's", filamentType: 'PLA', materialSubtype: null })), "Michael's PLA")
  assert.equal(spoolIdentityLabel(makeSpool({ brand: 'Bambu', filamentType: 'PLA', materialSubtype: 'PLA Matte' })), 'Bambu PLA Matte')
  assert.equal(spoolIdentityLabel(makeSpool({ brand: null, filamentType: 'PETG', materialSubtype: null })), 'PETG')
})

test('findLoadedSpoolForSlot matches a manually-assigned custom spool by location (not RFID)', () => {
  const loaded = makeSpool({ id: 'm', brand: "Michael's", bambuUuid: null, loadedPrinterId: 'p1', loadedAmsId: 0, loadedSlotId: 3 })
  const other = makeSpool({ id: 'o', loadedPrinterId: 'p1', loadedAmsId: 0, loadedSlotId: 1 })
  const spools = [other, loaded]
  assert.equal(findLoadedSpoolForSlot(spools, { printerId: 'p1', amsId: 0, slotId: 3 })?.id, 'm')
  // wrong slot / printer / no match -> null
  assert.equal(findLoadedSpoolForSlot(spools, { printerId: 'p1', amsId: 0, slotId: 2 }), null)
  assert.equal(findLoadedSpoolForSlot(spools, { printerId: 'p9', amsId: 0, slotId: 3 }), null)
})

test('findLoadedSpoolForSlot matches an external tray (null slot) and guards missing inputs', () => {
  const ext = makeSpool({ id: 'e', loadedPrinterId: 'p1', loadedAmsId: 254, loadedSlotId: null })
  assert.equal(findLoadedSpoolForSlot([ext], { printerId: 'p1', amsId: 254, slotId: null })?.id, 'e')
  assert.equal(findLoadedSpoolForSlot([ext], { printerId: undefined, amsId: 254, slotId: null }), null)
  assert.equal(findLoadedSpoolForSlot(undefined, { printerId: 'p1', amsId: 254, slotId: null }), null)
})

test('friendlyColorName only uses Bambu palette names for Bambu spools', () => {
  // A stored name always wins.
  assert.equal(friendlyColorName(makeSpool({ colorName: 'My White' })), 'My White')
  // Custom (non-Bambu, no preset tray) white resolves to the plain common name, not "Jade White".
  assert.equal(
    friendlyColorName(makeSpool({ brand: 'Polymaker', trayInfoIdx: null, colorName: null, colorHex: '#FFFFFF' })),
    'White'
  )
  // A Bambu spool (preset tray) keeps Bambu's catalogue name for the same hex.
  assert.equal(
    friendlyColorName(makeSpool({ brand: 'Bambu', trayInfoIdx: 'GFA00', colorName: null, colorHex: '#FFFFFF' })),
    'Jade White'
  )
})

test('applyFilters honours search, type, and status', () => {
  const spools = [
    makeSpool({ id: 'a', filamentType: 'PLA', brand: 'Bambu', status: 'available' }),
    makeSpool({ id: 'b', filamentType: 'PETG', brand: 'Polymaker', status: 'loaded', colorName: 'Blue' })
  ]
  assert.deepEqual(applyFilters(spools, { ...EMPTY_FILTERS, search: 'polymaker' }).map((s) => s.id), ['b'])
  assert.deepEqual(applyFilters(spools, { ...EMPTY_FILTERS, types: ['PETG'] }).map((s) => s.id), ['b'])
  assert.deepEqual(applyFilters(spools, { ...EMPTY_FILTERS, statuses: ['available'] }).map((s) => s.id), ['a'])
  assert.equal(applyFilters(spools, EMPTY_FILTERS).length, 2)
})

test('sortSpools orders by remaining in both directions', () => {
  const spools = [makeSpool({ id: 'lo', remainingGrams: 100 }), makeSpool({ id: 'hi', remainingGrams: 900 })]
  assert.deepEqual(sortSpools(spools, 'remaining', 'asc').map((s) => s.id), ['lo', 'hi'])
  assert.deepEqual(sortSpools(spools, 'remaining', 'desc').map((s) => s.id), ['hi', 'lo'])
})

test('groupSpools buckets by material and "none" returns one group', () => {
  const spools = [makeSpool({ filamentType: 'PLA' }), makeSpool({ filamentType: 'PETG' }), makeSpool({ filamentType: 'PLA' })]
  const byType = groupSpools(spools, 'type')
  assert.deepEqual(byType.map((g) => `${g.label}:${g.spools.length}`), ['PETG:1', 'PLA:2'])
  assert.equal(groupSpools(spools, 'none').length, 1)
})

test('groupSpools keys a missing brand apart from a brand named like its label', () => {
  const spools = [makeSpool({ brand: null }), makeSpool({ brand: 'Unbranded' })]
  const byBrand = groupSpools(spools, 'brand')
  assert.equal(byBrand.length, 2)
  assert.deepEqual(byBrand.map((g) => g.key).sort(), ['none', 'value:unbranded'])
})

test('formatLoadedLocation describes AMS, external, and unloaded spools', () => {
  assert.equal(formatLoadedLocation(makeSpool()), null)
  assert.equal(
    formatLoadedLocation(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: 'X1C', loadedAmsId: 0, loadedSlotId: 1 })),
    'X1C · AMS A slot 2'
  )
  // Single-nozzle machines have one external spool, so a left/right side would
  // be noise (public issue #9's P1S showed "(right)"); only dual-nozzle
  // machines, which really have two, get the side suffix.
  assert.equal(
    formatLoadedLocation(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: 'P1S', loadedPrinterModel: 'P1S', loadedAmsId: 255, loadedSlotId: null })),
    'P1S · External spool'
  )
  assert.equal(
    formatLoadedLocation(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: 'H2D', loadedPrinterModel: 'H2D', loadedAmsId: 255, loadedSlotId: null })),
    'H2D · External spool (right)'
  )
  assert.equal(
    formatLoadedLocation(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: 'H2D', loadedPrinterModel: 'H2D', loadedAmsId: 254, loadedSlotId: null })),
    'H2D · External spool (left)'
  )
  // Unknown model -> conservative plain label rather than a guessed side.
  assert.equal(
    formatLoadedLocation(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: 'Printer', loadedPrinterModel: null, loadedAmsId: 255, loadedSlotId: null })),
    'Printer · External spool'
  )
})

test('loadedLocationParts splits the printer from its slot for the two-line list cell', () => {
  assert.equal(loadedLocationParts(makeSpool()), null)
  assert.deepEqual(
    loadedLocationParts(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: 'X1C', loadedAmsId: 1, loadedSlotId: 0 })),
    { printer: 'X1C', slot: 'AMS B slot 1' }
  )
  assert.deepEqual(
    loadedLocationParts(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: null, loadedAmsId: 0, loadedSlotId: null })),
    { printer: 'Unknown printer', slot: 'AMS A' }
  )
  assert.equal(
    formatLoadedLocation(makeSpool({ loadedPrinterId: 'p', loadedPrinterName: null, loadedAmsId: 0, loadedSlotId: null })),
    'Unknown printer · AMS A'
  )
})

test('deriveFacets returns sorted unique types and brands', () => {
  const facets = deriveFacets([
    makeSpool({ filamentType: 'PETG', brand: 'Polymaker' }),
    makeSpool({ filamentType: 'PLA', brand: 'Bambu' }),
    makeSpool({ filamentType: 'PLA', brand: null })
  ])
  assert.deepEqual(facets.types, ['PETG', 'PLA'])
  assert.deepEqual(facets.brands, ['Bambu', 'Polymaker'])
})

test('spool tag search composes with material facets', () => {
  const spools = [makeSpool({ id: 'a', filamentType: 'PLA' }), makeSpool({ id: 'b', filamentType: 'PETG' })]
  const extra = () => 'Workshop Location'
  assert.deepEqual(applyFilters(spools, { ...EMPTY_FILTERS, search: 'workshop', types: ['PLA'] }, extra).map((spool) => spool.id), ['a'])
  assert.equal(applyFilters(spools, { ...EMPTY_FILTERS, search: 'absent' }, extra).length, 0)
})

test('spoolTitle names common colours in the shown language and leaves out a colour nothing names', async () => {
  const unnamed = makeSpool({ brand: 'Bambu', filamentType: 'PETG HF', materialSubtype: 'PETG Translucent', colorName: null, colorHex: '#1C1C1C', trayInfoIdx: 'GFG01' })
  const custom = makeSpool({ brand: 'Polymaker', trayInfoIdx: null, colorName: null, colorHex: '#000000' })
  // English: the named title is unchanged; the off-palette hex is no longer appended.
  assert.equal(spoolTitle(makeSpool()), 'Bambu PLA: Scarlet Red')
  assert.equal(spoolTitle(custom), 'Polymaker PLA: Black')
  assert.equal(spoolTitle(unnamed), 'Bambu PETG Translucent')
  // Grouping still keys and labels the unnamed spool by its hex, not as "no colour".
  assert.equal(friendlyColorName(unnamed), '#1C1C1C')
  try {
    await applyLocale('ja-JP')
    assert.equal(spoolTitle(custom), 'Polymaker PLA：ブラック')
    assert.equal(spoolTitle(makeSpool()), 'Bambu PLA：Scarlet Red')
    // The stored value and the grouping key stay English.
    assert.equal(friendlyColorName(custom), 'Black')
    const [group] = groupSpools([custom], 'color')
    assert.equal(group?.key, 'value:black')
    assert.equal(group?.label, 'ブラック')
    // Search finds the colour by either name.
    assert.deepEqual(applyFilters([custom], { ...EMPTY_FILTERS, search: 'ブラック' }).map((s) => s.id), [custom.id])
    assert.deepEqual(applyFilters([custom], { ...EMPTY_FILTERS, search: 'black' }).map((s) => s.id), [custom.id])
  } finally {
    await applyLocale('en-US')
  }
})
