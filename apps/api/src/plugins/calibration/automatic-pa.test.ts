import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { AutomaticPaRuns, type AutomaticPaTransport } from './automatic-pa.js'
import type { CalibrationRunManagerDeps } from './run-manager.js'

test('a restart fails an interrupted automatic run with catalog text beside its English', async () => {
  const row = {
    id: 'run-1', workspaceId: 'workspace-1', kind: 'pressureAdvance', status: 'printing',
    parametersJson: { kind: 'pressureAdvance', method: 'automatic', pressureAdvanceMode: 'native', startK: 0, endK: 0.1, step: 0.002 }
  }
  const updates: Array<Record<string, unknown>> = []
  const db = {
    calibrationRun: {
      findMany: async () => [row],
      updateMany: async (args: Record<string, unknown>) => { updates.push(args); return { count: 1 } }
    }
  } as unknown as AnyPrismaClient
  const warnings: string[] = []
  const runs = new AutomaticPaRuns(db, {} as CalibrationRunManagerDeps, {} as AutomaticPaTransport, (_message, detail) => warnings.push(detail))

  await runs.recover()

  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0]!.data, {
    status: 'failed',
    errorMessage: 'Calibration monitoring was interrupted. Run it again for a fresh measurement.',
    errorText: { key: 'error.calibration.automatic-monitoring-interrupted' }
  })
  assert.deepEqual(warnings, ['run-1: Calibration monitoring was interrupted. Run it again for a fresh measurement.'])
})

test('a monitor refusal is stored as catalog text beside its English', async () => {
  const run = { id: 'run-2', workspaceId: 'workspace-1', printerId: 'printer-1', nozzleDiameter: '0.4' }
  const updates: Array<Record<string, unknown>> = []
  const db = {
    calibrationRun: {
      updateMany: async (args: Record<string, unknown>) => { updates.push(args); return { count: 1 } }
    }
  } as unknown as AnyPrismaClient
  // An offline printer makes the monitor give up on its first look.
  const transport = { getStatus: () => ({ online: false }) } as unknown as AutomaticPaTransport
  const warnings: string[] = []
  const runs = new AutomaticPaRuns(db, {} as CalibrationRunManagerDeps, transport, (_message, detail) => warnings.push(detail))

  await (runs as unknown as { monitor(run: unknown, setup: unknown): Promise<void> }).monitor(run, {})

  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0]!.data, {
    status: 'failed',
    errorMessage: 'Printer disconnected during calibration. Run it again for a fresh result.',
    errorText: { key: 'error.calibration.automatic-printer-disconnected' }
  })
  assert.deepEqual(warnings, ['run-2: Printer disconnected during calibration. Run it again for a fresh result.'])
})

test('a cancelled last print does not keep a printer from calibrating, a running one does', () => {
  const ready = (stage: string) => {
    const transport = { getStatus: () => ({ online: true, stage }) } as unknown as AutomaticPaTransport
    const runs = new AutomaticPaRuns({} as AnyPrismaClient, {} as CalibrationRunManagerDeps, transport, () => {})
    return (runs as unknown as { requireReady(printerId: string): { stage: string } }).requireReady('printer-1').stage
  }
  for (const stage of ['idle', 'finished', 'failed']) assert.equal(ready(stage), stage)
  assert.throws(() => ready('printing'), /online and idle/)
})
