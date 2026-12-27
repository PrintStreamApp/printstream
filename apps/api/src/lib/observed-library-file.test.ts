process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { PrinterModel } from '@printstream/shared'
import { restorePrismaMethodsAfterEach } from '../test-utils/prisma-stubs.js'
import { findObservedLibraryFile, type ReadCompatibleModels } from './observed-library-file.js'
import { rootPrisma } from './prisma.js'

restorePrismaMethodsAfterEach([[rootPrisma.libraryFile, 'findMany']])

/** Look for "Slim Stand" on an X2D among same-named files listed in the given order. */
async function findOnX2D(fileIds: string[], readModels: ReadCompatibleModels, printerModel: PrinterModel | null = 'X2D') {
  Object.defineProperty(rootPrisma.libraryFile, 'findMany', {
    value: async () => fileIds.map((id) => ({
      id,
      name: 'Slim_Stand.gcode.3mf',
      storedPath: `${id}.gcode.3mf`,
      sizeBytes: 1,
      kind: 'gcode',
      ownerBridgeId: null
    })),
    configurable: true
  })
  const match = await findObservedLibraryFile(
    { workspaceId: 'workspace-1', printerModel, references: [null, '/cache/Slim Stand.gcode.3mf'] },
    readModels
  )
  return match?.id ?? null
}

const modelsById: ReadCompatibleModels = async (file) => file.id === 'for-p1s' ? ['P1S'] : ['X2D']

test('a same-named file sliced for another printer is passed over', async () => {
  assert.equal(await findOnX2D(['for-p1s', 'for-x2d'], modelsById), 'for-x2d')
  assert.equal(await findOnX2D(['for-p1s'], modelsById), null)
})

test('the name decides when the printer or the file cannot say which model it is', async () => {
  mock.method(console, 'warn', () => undefined)
  assert.equal(await findOnX2D(['for-p1s'], modelsById, null), 'for-p1s')
  assert.equal(await findOnX2D(['silent'], async () => []), 'silent')
  assert.equal(await findOnX2D(['unreadable'], async () => { throw new Error('offline') }), 'unreadable')
})
