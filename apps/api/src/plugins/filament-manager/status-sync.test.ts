/**
 * Behavioural cover for the status observer: the half of spool tracking that reacts to
 * what the AMS reports. `collectPresences`/`signature` were the only tested parts, so
 * "the printer reports a removal" was covered while "the library reacts to it" was not.
 */
process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import type { ApiPluginContext } from '../../plugin/types.js'
import { rootPrisma } from '../../lib/prisma.js'
import { printerManager } from '../../lib/printer-manager.js'
import { usePrismaStubs } from '../../test-utils/prisma-stubs.js'
import { collectPresences, createStatusObserver, FIRST_READ_GRACE_MS, isFirstReadIncomplete } from './status-sync.js'

const stub = usePrismaStubs()

const PRINTER_ID = 'printer-1'
const WORKSPACE_ID = 'workspace-1'

const originalGetWorkspaceId = printerManager.getWorkspaceId.bind(printerManager)
afterEach(() => {
  printerManager.getWorkspaceId = originalGetWorkspaceId
})

/** A spool row as the unassign loop reads it: RFID-tagged and bound to a slot. */
function loadedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'spool-1',
    workspaceId: WORKSPACE_ID,
    bambuUuid: 'UUID-A',
    brand: 'Bambu',
    filamentType: 'PLA',
    materialSubtype: 'PLA Basic',
    colorName: 'Turquoise',
    colorHex: '#00CFCF',
    trayInfoIdx: 'GFA00',
    archivedAt: null,
    netWeightGrams: 1000,
    remainingGrams: 0,
    remainSource: 'printer',
    loadedPrinterId: PRINTER_ID,
    loadedAmsId: 0,
    loadedSlotId: 3,
    ...overrides
  }
}

function amsStatus(slots: Array<Record<string, unknown>>, overrides: Partial<PrinterStatus> = {}): PrinterStatus {
  return {
    printerId: PRINTER_ID,
    online: true,
    ams: [{ unitId: 0, type: 'ams', slots }],
    externalSpools: [],
    ...overrides
  } as unknown as PrinterStatus
}

interface Harness {
  observe: (status: PrinterStatus) => void
  /** Every `updateMany` the pass issued, so a test can assert what it cleared. */
  updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>
  loadedQueries: Array<{ where: Record<string, unknown> }>
  settle: () => Promise<void>
}

function harness(options: {
  findFirst?: () => unknown
  loadedHere?: () => unknown[]
  /** Hand-entered spools with the detected preset, for the tag-adoption lookup. */
  untagged?: () => unknown[]
  onUpdate?: () => void
  autoAdd?: boolean
  /** The observer's clock, for the first-read wait. */
  now?: () => number
} = {}): Harness {
  const updates: Harness['updates'] = []
  const loadedQueries: Harness['loadedQueries'] = []
  printerManager.getWorkspaceId = (() => WORKSPACE_ID) as typeof printerManager.getWorkspaceId

  stub(rootPrisma.filamentSpool, 'findFirst', async () => options.findFirst?.() ?? null)
  stub(rootPrisma.filamentSpool, 'findMany', async (args: { where: Record<string, unknown> }) => {
    // The tag-adoption lookup asks for untagged spools; every other query is the cleanup's.
    if (args.where.bambuUuid === null) return options.untagged?.() ?? []
    loadedQueries.push(args)
    return options.loadedHere?.() ?? []
  })
  stub(rootPrisma.filamentSpool, 'create', async () => ({ id: 'created' }))
  stub(rootPrisma.filamentSpool, 'updateMany', async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    options.onUpdate?.()
    updates.push(args)
    return { count: 1 }
  })

  const context = {
    logger: { error() {}, warn() {}, info() {}, debug() {} },
    settings: { forWorkspace: () => ({ get: async () => options.autoAdd === false ? 'false' : null, set: async () => {}, delete: async () => {} }) },
    ws: { broadcast() {} },
    printerEvents: { emit() {} },
    isEnabledForWorkspace: () => true
  } as unknown as ApiPluginContext

  return {
    observe: createStatusObserver(context, options.now),
    updates,
    loadedQueries,
    // The observer is fire-and-forget; let its promise chain drain.
    settle: async () => { await new Promise((resolve) => setImmediate(resolve)) }
  }
}

/** The AMS-less placeholder a fresh `ManagedPrinter` starts from (`makeOfflineStatus`). */
const noAmsStatus = (overrides: Partial<PrinterStatus> = {}): PrinterStatus =>
  ({ ...amsStatus([]), ams: [], ...overrides }) as PrinterStatus

const LOADED_SLOT = { slot: 3, trayUuid: 'UUID-A', remainPercent: 0, filamentType: 'PLA', color: '#00CFCF', colors: ['#00CFCF'], trayInfoIdx: 'GFA00' }
const EMPTY_SLOT = { slot: 3, trayUuid: null, remainPercent: null, filamentType: null, color: null, colors: [], trayInfoIdx: null }

for (const autoAdd of [true, false]) {
  test(`RFID replacement detaches custom A4 assignment with auto-add ${autoAdd ? 'on' : 'off'}`, async () => {
    const custom = loadedRow({ id: 'custom-petg', bambuUuid: null, brand: 'eSUN', filamentType: 'PETG', colorHex: '#FF0000' })
    const test = harness({ loadedHere: () => [custom], autoAdd })

    test.observe(amsStatus([{ ...LOADED_SLOT, color: '#FFFFFF', colors: ['#FFFFFF'] }]))
    await test.settle()

    assert.deepEqual(test.loadedQueries[0]?.where, { workspaceId: WORKSPACE_ID, loadedPrinterId: PRINTER_ID, deletedAt: null },
      'the cleanup query must include manual spools, scoped to this workspace and printer')
    const cleared = test.updates.filter((update) => update.data.loadedPrinterId === null)
    assert.equal(cleared.length, 1)
    const { OR, ...location } = cleared[0]!.where
    assert.deepEqual(location, { id: 'custom-petg', workspaceId: WORKSPACE_ID, loadedPrinterId: PRINTER_ID, loadedAmsId: 0, loadedSlotId: 3 })
    assert.ok(Array.isArray(OR))
    assert.deepEqual(OR[0], { loadedAt: null })
    assert.ok(OR[1].loadedAt.lt instanceof Date)
    assert.deepEqual(cleared[0]?.data, { loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null, loadedAt: null })
  })
}

for (const scenario of [
  { name: 'a newer assignment with an unreadable status queued behind it', assignedAt: 2010, duringWrite: false, queueUnreadable: true },
  { name: 'an assignment in the same millisecond as the observation', assignedAt: 2000, duringWrite: false, queueUnreadable: false },
  { name: 'an assignment made between the cleanup read and write', assignedAt: 2010, duringWrite: true, queueUnreadable: false }
]) {
  test(`stale RFID preserves ${scenario.name}`, async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: 2000 })
    const custom = { ...loadedRow({ bambuUuid: null }), loadedAt: new Date(1000) as Date | null }
    let release!: () => void
    let started!: () => void
    const paused = new Promise<void>((resolve) => { release = resolve })
    const entered = new Promise<void>((resolve) => { started = resolve })
    const test = harness({
      autoAdd: false,
      findFirst: async () => { started(); await paused; return null },
      loadedHere: () => [{ ...custom }]
    })
    let assignedDuringWrite = false
    let cleared = 0
    stub(rootPrisma.filamentSpool, 'updateMany', async (args: Harness['updates'][number]) => {
      test.updates.push(args)
      if (scenario.duringWrite && !assignedDuringWrite) {
        custom.loadedAt = new Date(scenario.assignedAt)
        assignedDuringWrite = true
      }
      // Model Prisma's time predicate against the CURRENT row, not the earlier
      // findMany snapshot, so removing the atomic guard makes this test fail.
      const alternatives = args.where.OR as Array<{ loadedAt: null | { lt: Date } }> | undefined
      const matches = !alternatives || alternatives.some(({ loadedAt }) => loadedAt === null
        ? custom.loadedAt === null
        : custom.loadedAt !== null && custom.loadedAt < loadedAt.lt)
      if (!matches) return { count: 0 }
      custom.loadedAt = null
      cleared += 1
      return { count: 1 }
    })

    test.observe(amsStatus([LOADED_SLOT]))
    await entered
    context.mock.timers.setTime(scenario.assignedAt)
    if (!scenario.duringWrite) custom.loadedAt = new Date()
    if (scenario.queueUnreadable) test.observe(amsStatus([{ ...LOADED_SLOT, trayUuid: null }]))
    // Processing occurs later than BOTH the old observation and the assignment.
    context.mock.timers.setTime(2020)
    release()
    await test.settle()
    assert.equal(cleared, 0, 'queued evidence must not undo a newer user assignment')
    assert.equal(custom.loadedAt?.getTime(), scenario.assignedAt)

    context.mock.timers.setTime(2030)
    test.observe(amsStatus([LOADED_SLOT]))
    await test.settle()
    assert.equal(cleared, 1, 'later RFID evidence must be retried even when its signature is unchanged')
    assert.equal(custom.loadedAt, null)
  })
}

test('a known RFID spool repairs an existing duplicate custom assignment at its slot', async () => {
  const tagged = loadedRow()
  const custom = loadedRow({ id: 'old-custom', bambuUuid: null })
  const test = harness({ findFirst: () => tagged, loadedHere: () => [custom, tagged] })
  test.observe(amsStatus([LOADED_SLOT]))
  await test.settle()
  assert.deepEqual(test.updates.filter((update) => update.data.loadedPrinterId === null).map((update) => update.where.id), ['old-custom'])
})

test('custom assignments survive empty slots, unreadable RFID, and RFID in another slot or AMS', async () => {
  const test = harness({ loadedHere: () => [loadedRow({ bambuUuid: null })] })
  for (const slots of [[EMPTY_SLOT], [{ ...LOADED_SLOT, trayUuid: '00000000000000000000000000000000' }], [{ ...LOADED_SLOT, slot: 2 }]]) {
    test.observe(amsStatus(slots))
    await test.settle()
  }
  const otherUnit = amsStatus([LOADED_SLOT])
  otherUnit.ams[0]!.unitId = 1
  test.observe(otherUnit)
  await test.settle()
  assert.deepEqual(test.updates, [])
})

test('RFID on an external spool detaches only the matching external assignment', async () => {
  const test = harness({ loadedHere: () => [
    loadedRow({ id: 'left', bambuUuid: null, loadedAmsId: 254, loadedSlotId: null }),
    loadedRow({ id: 'right', bambuUuid: null, loadedAmsId: 255, loadedSlotId: null })
  ] })
  test.observe(amsStatus([EMPTY_SLOT], { externalSpools: [{ ...LOADED_SLOT, amsId: 254 }] as unknown as PrinterStatus['externalSpools'] }))
  await test.settle()
  assert.deepEqual(test.updates.map((update) => update.where.id), ['left'])
})

test('all-zero RFID placeholders are not spool presences', () => {
  assert.deepEqual(collectPresences(amsStatus([{ ...LOADED_SLOT, trayUuid: '00000000' }], {
    externalSpools: [{ ...LOADED_SLOT, amsId: 255, trayUuid: '00000000' }] as unknown as PrinterStatus['externalSpools']
  })), [])
})

test('a spool removed from its slot loses its association', async () => {
  const test = harness({ loadedHere: () => [loadedRow()] })

  test.observe(amsStatus([EMPTY_SLOT]))
  await test.settle()

  const cleared = test.updates.find((update) => update.data.loadedPrinterId === null)
  assert.ok(cleared, 'expected the removed spool to be unassigned')
  assert.equal(cleared?.where.id, 'spool-1')
  assert.deepEqual(cleared?.data, { loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null, loadedAt: null })
})

test('a status carrying no AMS units never unassigns anything', async () => {
  // A fresh ManagedPrinter starts from `makeOfflineStatus`, which has no AMS at all.
  // Read as presences that would be "every slot is empty", and it used to be.
  const test = harness({ loadedHere: () => [loadedRow()] })

  // Both shapes of "told us nothing": no units at all, and a unit with no slots parsed.
  test.observe(noAmsStatus({ online: false }))
  await test.settle()
  test.observe(amsStatus([]))
  await test.settle()

  assert.deepEqual(test.updates, [], 'a status with no observed slots is not evidence that a slot is empty')
})

test('an ONLINE placeholder with no AMS units still never unassigns anything', async () => {
  // The trap an earlier `!status.online` guard missed entirely: `hintOnline` merges
  // `{ online: true }` onto the untouched AMS-less placeholder when a bridge's SSDP
  // sweep spots the printer, so the wipe was reachable with `online: true`, in exactly
  // the post-restart window the guard was written for.
  const test = harness({ loadedHere: () => [loadedRow()] })

  test.observe(noAmsStatus({ online: true }))
  await test.settle()

  assert.deepEqual(test.updates, [], 'an online status with no AMS units is still not evidence')
})

test('a unit reporting empty slots DOES unassign', async () => {
  // The other side of the guard: a real removal arrives as a unit WITH empty slots,
  // which must still get through. Guarding on "no AMS units" rather than "offline" is
  // what keeps these two apart.
  const test = harness({ loadedHere: () => [loadedRow()] })

  test.observe(amsStatus([EMPTY_SLOT], { online: true }))
  await test.settle()

  assert.ok(test.updates.some((update) => update.data.loadedPrinterId === null))
})

test('a placeholder frame does not suppress the real frame behind it', async () => {
  // Both frames carry the same (empty) signature. If the offline one recorded it, the
  // online one would short-circuit and the removal would never be applied.
  const test = harness({ loadedHere: () => [loadedRow()] })

  test.observe(noAmsStatus({ online: false }))
  await test.settle()
  test.observe(amsStatus([EMPTY_SLOT]))
  await test.settle()

  assert.ok(test.updates.some((update) => update.data.loadedPrinterId === null))
})

test('a pass that throws is retried by the next frame instead of being remembered', async () => {
  let attempts = 0
  const test = harness({
    loadedHere: () => [loadedRow()],
    onUpdate: () => {
      attempts += 1
      if (attempts === 1) throw new Error('database is busy')
    }
  })

  test.observe(amsStatus([EMPTY_SLOT]))
  await test.settle()
  // Identical frame: it must NOT short-circuit, because the first pass never finished.
  test.observe(amsStatus([EMPTY_SLOT]))
  await test.settle()

  assert.equal(attempts, 2, 'the failed pass should be retried, not recorded as handled')
})

test('a completed pass short-circuits an identical frame', async () => {
  let queries = 0
  const test = harness({ loadedHere: () => { queries += 1; return [] } })

  test.observe(amsStatus([LOADED_SLOT]))
  await test.settle()
  test.observe(amsStatus([LOADED_SLOT]))
  await test.settle()

  assert.equal(queries, 1, 'an unchanged signature should skip the DB work')
})

test('frames for one printer are processed one at a time', async () => {
  // Two passes interleaving is what re-assigns a removed spool and unassigns the
  // present one, so overlap must be impossible rather than merely unlikely.
  let active = 0
  let maxActive = 0
  const test = harness({
    loadedHere: () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      return []
    },
    onUpdate: () => {}
  })
  stub(rootPrisma.filamentSpool, 'findMany', async () => {
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active -= 1
    return []
  })

  test.observe(amsStatus([LOADED_SLOT]))
  test.observe(amsStatus([EMPTY_SLOT]))
  await new Promise((resolve) => setTimeout(resolve, 40))

  assert.equal(maxActive, 1, 'two passes for one printer overlapped')
})

test('a tag seen for the first time is put on the hand-entered spool assigned to that slot', async () => {
  const manual = loadedRow({ id: 'manual', bambuUuid: null })
  let created = 0
  const test = harness({ untagged: () => [manual], findFirst: () => (test.updates.length > 0 ? { ...manual, bambuUuid: 'UUID-A' } : null) })
  stub(rootPrisma.filamentSpool, 'create', async () => { created += 1; return { id: 'created' } })

  test.observe(amsStatus([LOADED_SLOT]))
  await test.settle()

  assert.deepEqual(test.updates[0], { where: { id: 'manual', workspaceId: WORKSPACE_ID, bambuUuid: null }, data: { bambuUuid: 'UUID-A' } })
  assert.equal(created, 0, 'no second row is made for the same spool')
})

test('a look-alike on the shelf is left alone and the detected spool gets its own row', async () => {
  const shelf = loadedRow({ id: 'shelf', bambuUuid: null, loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null })
  let created = 0
  const test = harness({ untagged: () => [shelf] })
  stub(rootPrisma.filamentSpool, 'create', async () => { created += 1; return { id: 'created' } })

  test.observe(amsStatus([LOADED_SLOT]))
  await test.settle()

  assert.deepEqual(test.updates, [])
  assert.equal(created, 1)
})

test('with auto-add off a new tag never changes a hand-entered spool', async () => {
  const manual = loadedRow({ id: 'manual', bambuUuid: null })
  const test = harness({ untagged: () => [manual], autoAdd: false })

  test.observe(amsStatus([LOADED_SLOT]))
  await test.settle()

  assert.equal(test.updates.some((update) => 'bambuUuid' in update.data), false)
})

for (const [why, unfinished] of [
  ['the slot is still being read', { ...LOADED_SLOT, isReading: true }],
  ['the preset id has not arrived', { ...LOADED_SLOT, trayInfoIdx: null }],
  ['the colour has not arrived', { ...LOADED_SLOT, color: null, colors: [] }]
] as const) {
  test(`a new tag is neither matched nor added while ${why}, and the finished read is handled`, async () => {
    const manual = loadedRow({ id: 'manual', bambuUuid: null })
    let created = 0
    let clock = 1_000
    const test = harness({
      untagged: () => [manual],
      loadedHere: () => [manual],
      // Once the tag is written, the row is found by it.
      findFirst: () => (test.updates.length > 0 ? { ...manual, bambuUuid: 'UUID-A' } : null),
      now: () => clock
    })
    stub(rootPrisma.filamentSpool, 'create', async () => { created += 1; return { id: 'created' } })

    test.observe(amsStatus([unfinished]))
    await test.settle()
    assert.equal(test.updates.length, 0, 'nothing matched, nothing displaced from the slot')
    assert.equal(created, 0)

    // The same frame again is not short-circuited, and the finished read is matched.
    clock += 2_000
    test.observe(amsStatus([LOADED_SLOT]))
    await test.settle()
    assert.deepEqual(test.updates[0]?.data, { bambuUuid: 'UUID-A' })
    assert.equal(created, 0)
  })
}

test('a spool that never reports a preset id is still added, once the wait for its read is over', async () => {
  let created = 0
  let clock = 1_000
  const test = harness({ now: () => clock })
  stub(rootPrisma.filamentSpool, 'create', async () => { created += 1; return { id: 'created' } })
  const noPreset = amsStatus([{ ...LOADED_SLOT, trayInfoIdx: null }])

  test.observe(noPreset)
  await test.settle()
  assert.equal(created, 0)

  clock += FIRST_READ_GRACE_MS
  test.observe(noPreset)
  await test.settle()
  assert.equal(created, 1, 'added as it always was, only later')
})

test('a known tag is tracked at once however incomplete the frame, and the wait never applies with auto-add off', async () => {
  const known = harness({ findFirst: () => loadedRow({ loadedSlotId: 1 }) })
  known.observe(amsStatus([{ ...LOADED_SLOT, isReading: true }]))
  await known.settle()
  assert.equal(known.updates[0]?.data.loadedSlotId, 3)

  // With auto-add off nothing is matched or added, so a custom spool is displaced as before.
  const custom = loadedRow({ id: 'custom', bambuUuid: null, colorHex: '#FF0000' })
  const off = harness({ loadedHere: () => [custom], autoAdd: false })
  off.observe(amsStatus([{ ...LOADED_SLOT, isReading: true }]))
  await off.settle()
  assert.equal(off.updates.filter((update) => update.data.loadedPrinterId === null).length, 1)
})

test('a black spool whose read is finished does not wait', () => {
  const black = { reading: false, trayInfoIdx: 'GFA00', color: '#000000' }
  assert.equal(isFirstReadIncomplete(black), false)
  assert.equal(isFirstReadIncomplete({ ...black, reading: true }), true)
  assert.equal(isFirstReadIncomplete({ ...black, trayInfoIdx: null }), true)
})
