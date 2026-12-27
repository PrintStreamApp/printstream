import assert from 'node:assert/strict'
import { test } from 'node:test'
import { amsTrayIndex, type PrinterStatus } from '@printstream/shared'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { calibrationAmsMapping, handlePrintFinished, requireRunTray, saveRunResult, type CalibrationRunManagerDeps } from './run-manager.js'
import { saveResult } from './store.js'

test('a failed second target keeps all result and run writes inside the transaction', async () => {
  const run = { id: 'run-1', kind: 'flowRatio', status: 'saved', resultValue: 1,
    printerModel: 'H2D', nozzleDiameter: '0.4' }
  let transactions = 0
  let creates = 0
  let committed = false
  const transaction = {
    calibrationResult: {
      deleteMany: async () => ({ count: 1 }),
      findFirst: async () => null,
      create: async () => {
        creates++
        if (creates === 2) throw new Error('second target failed')
        return {}
      }
    },
    calibrationRun: { updateMany: async () => ({ count: 1 }) }
  }
  // The root client deliberately has no write methods: every write must use the
  // transaction client, whose rejection is what instructs Prisma to roll back.
  const db = {
    calibrationRun: { findFirst: async () => run },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      transactions++
      await callback(transaction)
      committed = true
    }
  } as unknown as AnyPrismaClient
  await assert.rejects(saveRunResult({} as CalibrationRunManagerDeps, db, 'workspace-1', 'run-1', {
    scope: 'spool', spoolIds: ['spool-1', 'spool-2'], applyToPrinter: false,
    identity: { brand: 'Brand', filamentType: 'PETG', materialSubtype: null, colorName: null }
  }), /second target failed/)
  assert.equal(transactions, 1)
  assert.equal(creates, 2)
  assert.equal(committed, false)
})

test('calibrationAmsMapping pins the chosen tray, or defers to the printer default when unknown', () => {
  // The reported bug: AMS A (unit 0) slot 2 (slotId 1) must map to global tray index 1, so the
  // print uses slot 2 and not the printer's default (tray 0 / slot 1).
  const trayIndex = amsTrayIndex('ams-2-pro', 0, 1)
  assert.equal(trayIndex, 1)
  assert.deepEqual(calibrationAmsMapping(trayIndex), [1])
  // AMS B (unit 1) slot 1 (slotId 0) -> global tray 4.
  assert.deepEqual(calibrationAmsMapping(amsTrayIndex('ams-2-pro', 1, 0)), [4])
  // Unknown tray (slot not in live status) -> omit ams_mapping so dispatch keeps the printer default.
  assert.equal(calibrationAmsMapping(null), undefined)
})

test('saveRunResult replaces one run with an explicit multi-spool target set', async () => {
  const created: Array<Record<string, unknown>> = []
  const deleted: Array<Record<string, unknown>> = []
  const runUpdates: Array<Record<string, unknown>> = []
  const run = {
    id: 'run-1',
    workspaceId: 'workspace-1',
    kind: 'flowRatio',
    status: 'awaitingResult',
    printerId: 'printer-1',
    printerModel: 'H2D',
    nozzleDiameter: '0.4',
    amsId: 0,
    slotId: 3,
    spoolId: null,
    brand: null,
    filamentType: 'PETG',
    materialSubtype: null,
    colorName: 'Red',
    resultValue: 0.982
  }
  const db = {
    $transaction: async (callback: (transaction: AnyPrismaClient) => Promise<unknown>) => callback(db),
    calibrationRun: {
      findFirst: async () => run,
      updateMany: async (args: Record<string, unknown>) => { runUpdates.push(args); return { count: 1 } }
    },
    calibrationResult: {
      deleteMany: async (args: Record<string, unknown>) => { deleted.push(args); return { count: 0 } },
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => { created.push(data); return data }
    }
  } as unknown as AnyPrismaClient

  await saveRunResult({} as CalibrationRunManagerDeps, db, 'workspace-1', 'run-1', {
    scope: 'spool',
    spoolIds: ['spool-1', 'spool-2', 'spool-1'],
    applyToPrinter: false
  })

  assert.deepEqual(created.map((row) => row.spoolId), ['spool-1', 'spool-2'])
  assert.deepEqual(deleted[0], { where: { workspaceId: 'workspace-1', runId: 'run-1' } })
  assert.deepEqual(runUpdates.at(-1), { where: { id: 'run-1', workspaceId: 'workspace-1' }, data: { status: 'saved' } })

  run.status = 'saved'
  await saveRunResult({} as CalibrationRunManagerDeps, db, 'workspace-1', 'run-1', {
    scope: 'spool',
    spoolIds: ['spool-1', 'spool-2'],
    value: 1.017,
    applyToPrinter: false
  })
  assert.deepEqual(created.slice(-2).map((row) => row.value), [1.017, 1.017])
  assert.deepEqual(runUpdates.at(-1), {
    where: { id: 'run-1', workspaceId: 'workspace-1' },
    data: { status: 'saved', resultValue: 1.017 }
  })
  const writesBeforeInvalidValue = created.length
  await assert.rejects(saveRunResult({} as CalibrationRunManagerDeps, db, 'workspace-1', 'run-1', {
    scope: 'spool', spoolIds: ['spool-1'], value: 2, applyToPrinter: false
  }), /outside the allowed range/)
  assert.equal(created.length, writesBeforeInvalidValue)
})

test('saveRunResult can repair an unidentified AMS filament after the print', async () => {
  const created: Array<Record<string, unknown>> = []
  const runUpdates: Array<Record<string, unknown>> = []
  const run = {
    id: 'run-1',
    workspaceId: 'workspace-1',
    kind: 'flowRatio',
    status: 'awaitingResult',
    printerId: 'printer-1',
    printerModel: 'H2D',
    nozzleDiameter: '0.4',
    amsId: 0,
    slotId: 3,
    spoolId: null,
    brand: null,
    filamentType: null,
    materialSubtype: null,
    colorName: null,
    resultValue: 0.982
  }
  const db = {
    $transaction: async (callback: (transaction: AnyPrismaClient) => Promise<unknown>) => callback(db),
    calibrationRun: {
      findFirst: async () => run,
      updateMany: async (args: Record<string, unknown>) => { runUpdates.push(args); return { count: 1 } }
    },
    calibrationResult: {
      deleteMany: async () => ({ count: 0 }),
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => { created.push(data); return data }
    }
  } as unknown as AnyPrismaClient

  await saveRunResult({} as CalibrationRunManagerDeps, db, 'workspace-1', 'run-1', {
    scope: 'identity',
    match: { brand: true, filamentType: true, materialSubtype: false, colorName: false },
    identity: { brand: 'Polymaker', filamentType: 'PETG', materialSubtype: null, colorName: null },
    applyToPrinter: false
  })

  assert.equal(created[0]?.brand, 'Polymaker')
  assert.equal(created[0]?.filamentType, 'PETG')
  assert.deepEqual(runUpdates[0], {
    where: { id: 'run-1', workspaceId: 'workspace-1' },
    data: { brand: 'Polymaker', filamentType: 'PETG', materialSubtype: null, colorName: null }
  })
})

test('a print finishing advances only the calibration run it belongs to', async () => {
  const parametersJson = { kind: 'flowRatio', currentFlowRatio: 0.98, pass: 1, offsets: [-5, 0, 5] }
  const runs = [
    { id: 'bound-other', printJobId: 'job-other', parametersJson },
    { id: 'bound-this', printJobId: 'job-this', parametersJson },
    // Printed before runs were bound: keeps the old any-print-on-this-printer rule.
    { id: 'legacy', printJobId: null, parametersJson }
  ]
  const advanced: string[] = []
  const db = {
    calibrationRun: {
      findMany: async () => runs,
      updateMany: async ({ where }: { where: { id: string } }) => { advanced.push(where.id); return { count: 1 } }
    }
  } as unknown as AnyPrismaClient

  await handlePrintFinished(db, 'workspace-1', 'printer-1', 'job-this')

  assert.deepEqual(advanced, ['bound-this', 'legacy'])
})

const TOWER = { kind: 'pressureAdvance', startK: 0, endK: 0.1, step: 0.002 }

/** The saved-result rows as a table: `findFirst` matches every plain field it is asked for. */
function resultTable(rows: Array<Record<string, unknown>>): AnyPrismaClient {
  return {
    calibrationResult: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find((row) =>
        Object.entries(where).every(([field, value]) => ['OR', 'printerTargetJson', 'workspaceId'].includes(field) || (row[field] ?? null) === value)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(rows.find((row) => row.id === where.id)!, data),
      create: async ({ data }: { data: Record<string, unknown> }) => { rows.push({ id: `row-${rows.length}`, ...data }); return data }
    }
  } as unknown as AnyPrismaClient
}

test('values for nozzles of one size and different flow types are kept apart', async () => {
  const older = { id: 'older', kind: 'pressureAdvance', value: 0.02, printerModel: 'H2D', nozzleDiameter: '0.4', scope: 'spool', spoolId: 'spool-1' }
  const rows: Array<Record<string, unknown>> = [older]
  const save = (value: number, nozzleFlow: 'standard' | 'high' | null) => saveResult(resultTable(rows), 'workspace-1', {
    kind: 'pressureAdvance', value, printerModel: 'H2D', nozzleDiameter: '0.4', nozzleFlow, scope: 'spool', spoolId: 'spool-1', runId: null,
    brand: null, filamentType: null, materialSubtype: null, colorName: null
  })
  await save(0.03, 'high')
  await save(0.04, 'standard')
  await save(0.05, 'high')
  assert.deepEqual(rows.map((row) => [row.nozzleFlow ?? null, row.value]), [[null, 0.02], ['high', 0.05], ['standard', 0.04]])
  // A value for any flow type still replaces the older one it repeats.
  await save(0.06, null)
  assert.equal(older.value, 0.06)
})

test("a run's result is saved for its nozzle's flow type, and for any when that was not certain", async () => {
  const savedFlow = async (nozzle: object | undefined) => {
    const rows: Array<Record<string, unknown>> = []
    const table = resultTable(rows) as unknown as { calibrationResult: Record<string, unknown> }
    table.calibrationResult.deleteMany = async () => ({ count: 0 })
    const run = { id: 'run-1', kind: 'pressureAdvance', status: 'awaitingResult', resultValue: 0.03, printerModel: 'H2D', nozzleDiameter: '0.4', parametersJson: { ...TOWER, nozzle } }
    const db = { ...table, calibrationRun: { findFirst: async () => run, updateMany: async () => ({ count: 1 }) }, $transaction: async (work: (tx: unknown) => Promise<void>) => work(db) }
    await saveRunResult({} as CalibrationRunManagerDeps, db as unknown as AnyPrismaClient, 'workspace-1', 'run-1', { scope: 'spool', spoolIds: ['spool-1'], applyToPrinter: false })
    return rows[0]!.nozzleFlow
  }
  assert.equal(await savedFlow({ extruderId: 1, diameter: '0.4', flow: 'high' }), 'high')
  assert.equal(await savedFlow({ extruderId: 0, diameter: '0.4', flow: null, slicedFlow: 'standard' }), null)
  assert.equal(await savedFlow(undefined), null)
})

test('a test prints from its own slot, external spools included, and not on a nozzle that changed', async () => {
  const status = {
    online: true, stage: 'idle', nozzleRack: null,
    ams: [{ unitId: 0, type: 'ams', nozzleId: 0, switchInput: null, slots: [] }],
    nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard', typeCode: 'HS00' }, { extruderId: 1, diameter: '0.4', flow: 'high', typeCode: 'HH01' }]
  } as unknown as PrinterStatus
  const left = { extruderId: 1, diameter: '0.4', flow: 'high' }
  const right = { extruderId: 0, diameter: '0.4', flow: 'standard' }
  const tray = (amsId: number, nozzle: object | undefined, slicedFlow: 'standard' | 'high', model = nozzle ? 'H2D' : 'P1S') => requireRunTray({
    resolvePrinter: async () => ({ savedNozzleDiameters: [] }),
    resolveTrayIndex: (_printerId: string, unitId: number, slotId: number) => (unitId === 0 ? slotId : null),
    getPrinterStatus: () => status,
    readSlicedNozzle: async () => ({ extruderId: slicedFlow === 'high' ? 1 : 0, nozzleSizes: ['0.4'], flow: slicedFlow })
  } as unknown as CalibrationRunManagerDeps, {} as AnyPrismaClient, 'workspace-1', {
    printerId: 'printer-1', outputFileId: 'out-1', printerModel: model, amsId, slotId: 2, parametersJson: { ...TOWER, nozzle }
  })

  assert.equal(await tray(0, right, 'standard'), 2)
  // The left external spool holder: the API used to slice this and then always refuse to print it.
  assert.equal(await tray(254, left, 'high'), 254)
  await assert.rejects(tray(254, { ...left, flow: 'standard' }, 'standard'), /printer or nozzle changed/)
  await assert.rejects(tray(0, right, 'high'), /sliced for a different nozzle/)
  // A printer with one nozzle leaves an unknown AMS tray to the printer, but names its external spool.
  assert.equal(await tray(3, undefined, 'standard'), null)
  assert.equal(await tray(255, undefined, 'standard'), 255)
  // A run made before nozzles were recorded says nothing about which one it was sliced for.
  for (const model of ['H3C', 'P3C', 'H2C', 'H2D', 'H2DPRO', 'X2D']) {
    await assert.rejects(tray(0, undefined, 'standard', model), /does not say which nozzle/, model)
  }
})
