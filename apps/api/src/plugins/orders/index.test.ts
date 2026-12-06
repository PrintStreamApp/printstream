process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import express from 'express'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PrintDispatchJob } from '@printstream/shared'
import type { RequestAuthContext } from '../../lib/auth-context.js'
import { HttpError } from '../../lib/http-error.js'
import { PrinterEventBus } from '../../lib/printer-events.js'
import { prisma } from '../../lib/prisma.js'
import { installWorkspaceContext } from '../../lib/workspace-context.js'
import { createOrdersPlugin, resolveDefaultVariantFlags } from './index.js'

const testRoot = mkdtempSync(path.join(tmpdir(), 'bambu-orders-plugin-test-'))

after(async () => {
  await rm(testRoot, { recursive: true, force: true })
})

test('orders routes create templates, expand order prints, and complete the order across confirm and manual completion', async () => {
  const state = createOrdersState()
  const plugin = createOrdersPlugin({
    enqueueLibraryPrint: async (input): Promise<PrintDispatchJob> => ({
      id: 'dispatch-1',
      printJobId: 'dispatch-1',
      printerId: input.printerId,
      printerName: 'Printer 1',
      fileId: input.fileId,
      fileName: 'widget.gcode',
      jobName: 'widget.gcode',
      fileSizeBytes: 128,
      sourceKind: 'gcode',
      projectFilamentChips: [],
      plate: input.plate,
      plateName: null,
      useAms: input.useAms,
      bedLevel: input.bedLevel,
      amsMapping: input.amsMapping ?? null,
      status: 'queued',
      progressMessage: 'Waiting to upload',
      uploadAttempt: 0,
      uploadMaxAttempts: 3,
      uploadBytesSent: 0,
      uploadTotalBytes: null,
      uploadPercent: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      cancelRequested: false
    }),
    inspectBridgeLibraryThreeMf: async () => ({ plates: [], projectFilaments: [], compatiblePrinterModels: [], supportFilamentIds: [], printerProfileName: null, printerProfileInherits: null, processProfileName: null, processProfileInherits: null, geometryOnly: false, objectExport: false, needsSettingsRepair: false, settingsRepairReasons: [], projectVersion: null, slicedWithFilamentTrackSwitch: false, projectExtruderCount: null }),
    resolveLibraryFileToLocalPath: async (file) => path.join(testRoot, file.storedPath),
    readPlateIndex: async () => ({ plates: [] }) as never
  })

  await withRegisteredPluginApp({ plugin, prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    const templateResponse = await fetch(`${baseUrl}/api/plugins/orders/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Widget batch',
        code: 'W-100',
        variants: [{
          name: 'Standard',
          items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }]
        }]
      })
    })

    assert.equal(templateResponse.status, 201)
    const templateBody = await templateResponse.json() as {
      template: { id: string }
    }

    const createOrderResponse = await fetch(`${baseUrl}/api/plugins/orders/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        templateId: templateBody.template.id,
        name: 'Batch A'
      })
    })

    assert.equal(createOrderResponse.status, 201)
    const createOrderBody = await createOrderResponse.json() as {
      order: {
        id: string
        status: string
        prints: Array<{ id: string; status: string; activityState: string; attemptCount: number }>
      }
    }
    assert.equal(createOrderBody.order.prints.length, 2)
    assert.deepEqual(
      createOrderBody.order.prints.map((print) => ({ status: print.status, activityState: print.activityState, attemptCount: print.attemptCount })),
      [
        { status: 'pending', activityState: 'pending', attemptCount: 0 },
        { status: 'pending', activityState: 'pending', attemptCount: 0 }
      ]
    )

    const firstPrintId = createOrderBody.order.prints[0]?.id
    const secondPrintId = createOrderBody.order.prints[1]?.id
    assert.ok(firstPrintId)
    assert.ok(secondPrintId)

    const startResponse = await fetch(`${baseUrl}/api/plugins/orders/orders/${createOrderBody.order.id}/prints/${firstPrintId}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ printerId: 'printer-1' })
    })

    assert.equal(startResponse.status, 202)
    const startBody = await startResponse.json() as {
      order: { prints: Array<{ id: string; status: string; activityState: string; attemptCount: number }> }
    }
    const startedPrint = startBody.order.prints.find((print) => print.id === firstPrintId)
    assert.equal(startedPrint?.status, 'started')
    assert.equal(startedPrint?.activityState, 'queued')
    assert.equal(startedPrint?.attemptCount, 1)

    const persistedStartedPrint = state.orderPrints.find((print) => print.id === firstPrintId)
    assert.ok(persistedStartedPrint?.startedAt)
    assert.equal(persistedStartedPrint.lastDispatchJobId, 'dispatch-1')
    state.printJobs.push({
      id: 'dispatch-1',
      printerId: 'printer-1',
      fileName: 'widget.gcode',
      plate: 1,
      startedAt: persistedStartedPrint.startedAt,
      finishedAt: new Date(persistedStartedPrint.startedAt.getTime() + 60_000),
      result: 'success'
    })

    const confirmResponse = await fetch(`${baseUrl}/api/plugins/orders/orders/${createOrderBody.order.id}/prints/${firstPrintId}/confirm`, {
      method: 'POST'
    })

    assert.equal(confirmResponse.status, 200)
    const confirmBody = await confirmResponse.json() as {
      order: {
        status: string
        progress: { completed: number; total: number }
        prints: Array<{ id: string; status: string; completionSource: string | null; activityState: string }>
      }
    }
    const confirmedPrint = confirmBody.order.prints.find((print) => print.id === firstPrintId)
    assert.equal(confirmedPrint?.status, 'completed')
    assert.equal(confirmedPrint?.completionSource, 'confirmed')
    assert.equal(confirmedPrint?.activityState, 'completed')
    assert.equal(confirmBody.order.status, 'active')
    assert.equal(confirmBody.order.progress.completed, 1)
    assert.equal(confirmBody.order.progress.total, 2)

    const manualCompleteResponse = await fetch(`${baseUrl}/api/plugins/orders/orders/${createOrderBody.order.id}/prints/${secondPrintId}/manual-complete`, {
      method: 'POST'
    })

    assert.equal(manualCompleteResponse.status, 200)
    const manualCompleteBody = await manualCompleteResponse.json() as {
      order: {
        status: string
        completedAt: string | null
        progress: { completed: number; total: number }
        prints: Array<{ id: string; status: string; completionSource: string | null; activityState: string }>
      }
    }
    const manuallyCompletedPrint = manualCompleteBody.order.prints.find((print) => print.id === secondPrintId)
    assert.equal(manuallyCompletedPrint?.status, 'completed')
    assert.equal(manuallyCompletedPrint?.completionSource, 'manual')
    assert.equal(manuallyCompletedPrint?.activityState, 'completed')
    assert.equal(manualCompleteBody.order.status, 'completed')
    assert.ok(manualCompleteBody.order.completedAt)
    assert.equal(manualCompleteBody.order.progress.completed, 2)
    assert.equal(manualCompleteBody.order.progress.total, 2)
  })
})

test('orders create only the selected template variants and multiplies their required prints by quantity', async () => {
  const state = createOrdersState()
  const plugin = createOrdersPlugin({
    enqueueLibraryPrint: async () => {
      throw new Error('not used in variant selection test')
    },
    inspectBridgeLibraryThreeMf: async () => ({ plates: [], projectFilaments: [], compatiblePrinterModels: [], supportFilamentIds: [], printerProfileName: null, printerProfileInherits: null, processProfileName: null, processProfileInherits: null, geometryOnly: false, objectExport: false, needsSettingsRepair: false, settingsRepairReasons: [], projectVersion: null, slicedWithFilamentTrackSwitch: false, projectExtruderCount: null }),
    resolveLibraryFileToLocalPath: async (file) => path.join(testRoot, file.storedPath),
    readPlateIndex: async () => ({ plates: [] }) as never
  })

  await withRegisteredPluginApp({ plugin, prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    const templateResponse = await fetch(`${baseUrl}/api/plugins/orders/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Widget family',
        variants: [
          {
            name: 'Small',
            items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }]
          },
          {
            name: 'Large',
            items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }]
          }
        ]
      })
    })

    assert.equal(templateResponse.status, 201)
    const templateBody = await templateResponse.json() as {
      template: {
        id: string
        variants: Array<{
          id: string
          name: string
          items: Array<{ id: string }>
        }>
      }
    }

    const smallVariant = templateBody.template.variants.find((variant) => variant.name === 'Small')
    const smallVariantId = smallVariant?.id
    const smallVariantPrintId = smallVariant?.items[0]?.id
    const largeVariant = templateBody.template.variants.find((variant) => variant.name === 'Large')
    const largeVariantId = largeVariant?.id
    const largeVariantPrintId = largeVariant?.items[0]?.id
    assert.ok(smallVariantId)
    assert.ok(smallVariantPrintId)
    assert.ok(largeVariantId)
    assert.ok(largeVariantPrintId)

    const createOrderResponse = await fetch(`${baseUrl}/api/plugins/orders/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        templateId: templateBody.template.id,
        name: 'Variant batch',
        printFilamentOverrides: [
          {
            templatePrintId: largeVariantPrintId,
            variantCopyIndex: 0,
            projectFilaments: [{
              id: 1,
              filamentType: 'PETG Basic',
              filamentName: 'PETG Basic',
              color: '#1F5FBF',
              nozzleId: null,
              chamberTemperature: null
            }]
          },
          {
            templatePrintId: smallVariantPrintId,
            variantCopyIndex: 0,
            projectFilaments: [{
              id: 1,
              filamentType: 'PLA Basic',
              filamentName: 'PLA Basic',
              color: '#00AE42',
              nozzleId: null,
              chamberTemperature: null
            }]
          },
          {
            templatePrintId: smallVariantPrintId,
            variantCopyIndex: 1,
            projectFilaments: [{
              id: 1,
              filamentType: 'PLA Basic',
              filamentName: 'PLA Basic',
              color: '#FF6A13',
              nozzleId: null,
              chamberTemperature: null
            }]
          }
        ],
        variants: [
          { variantId: smallVariantId, quantity: 2 },
          { variantId: largeVariantId, quantity: 1 }
        ]
      })
    })

    assert.equal(createOrderResponse.status, 201)
    const createOrderBody = await createOrderResponse.json() as {
      order: {
        selectedVariants: Array<{ templateVariantName: string; quantity: number }>
        prints: Array<{
          templateVariantName: string | null
          sequenceCount: number
          projectFilamentOverrides: Array<{ filamentType: string | null; color: string | null }> | null
        }>
      }
    }

    assert.deepEqual(
      createOrderBody.order.selectedVariants.map((variant) => ({
        templateVariantName: variant.templateVariantName,
        quantity: variant.quantity
      })),
      [
        { templateVariantName: 'Small', quantity: 2 },
        { templateVariantName: 'Large', quantity: 1 }
      ]
    )
    assert.equal(createOrderBody.order.prints.length, 4)
    assert.deepEqual(
      createOrderBody.order.prints.map((print) => ({
        templateVariantName: print.templateVariantName,
        sequenceCount: print.sequenceCount
      })),
      [
        { templateVariantName: 'Small', sequenceCount: 1 },
        { templateVariantName: 'Small', sequenceCount: 1 },
        { templateVariantName: 'Large', sequenceCount: 2 },
        { templateVariantName: 'Large', sequenceCount: 2 }
      ]
    )
    assert.deepEqual(
      createOrderBody.order.prints.map((print) => print.projectFilamentOverrides?.[0]?.filamentType ?? null),
      ['PLA Basic', 'PLA Basic', 'PETG Basic', 'PETG Basic']
    )
    assert.deepEqual(
      state.orderPrints.map((print) => print.projectFilamentOverrides?.[0]?.color ?? null),
      ['#00AE42', '#FF6A13', '#1F5FBF', '#1F5FBF']
    )
  })
})

test('a template default variant is kept on the template and copied onto the order snapshot', async () => {
  const state = createOrdersState()
  const plugin = createVariantTestPlugin()

  await withRegisteredPluginApp({ plugin, prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    const templateResponse = await fetch(`${baseUrl}/api/plugins/orders/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Widget family',
        variants: [
          { name: 'Standard', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
          { name: 'Large', isDefault: false, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
        ]
      })
    })
    assert.equal(templateResponse.status, 201)
    const { template } = await templateResponse.json() as {
      template: { id: string; variants: Array<{ id: string; name: string; isDefault: boolean }> }
    }
    assert.deepEqual(template.variants.map(({ name, isDefault }) => ({ name, isDefault })), [
      { name: 'Standard', isDefault: true },
      { name: 'Large', isDefault: false }
    ])

    const defaultVariantId = template.variants.find((variant) => variant.isDefault)?.id
    assert.ok(defaultVariantId)
    const orderResponse = await fetch(`${baseUrl}/api/plugins/orders/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: template.id, name: 'One standard', variants: [{ variantId: defaultVariantId, quantity: 1 }] })
    })
    assert.equal(orderResponse.status, 201)
    const { order } = await orderResponse.json() as {
      order: { selectedVariants: Array<{ templateVariantName: string; templateVariantIsDefault: boolean }> }
    }
    assert.deepEqual(
      order.selectedVariants.map(({ templateVariantName, templateVariantIsDefault }) => ({ templateVariantName, templateVariantIsDefault })),
      [{ templateVariantName: 'Standard', templateVariantIsDefault: true }]
    )
    assert.equal(state.orderVariantSelections[0]?.templateVariantIsDefault, true)
  })
})

test('a template with two default variants is refused', async () => {
  const state = createOrdersState()
  const plugin = createVariantTestPlugin()

  await withRegisteredPluginApp({ plugin, prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/orders/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Widget family',
        variants: [
          { name: 'Small', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
          { name: 'Large', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
        ]
      })
    })
    assert.equal(response.status, 400)
    const body = await response.json() as { error: string; code?: string }
    assert.equal(body.error, 'A template can have only one default variant.')
    assert.equal(state.orderTemplates.length, 0)
  })
})

test('updating a template stores the default flag it sends, keeps the stored default for an older client, and refuses two defaults', async () => {
  const state = createOrdersState()
  const plugin = createVariantTestPlugin()

  await withRegisteredPluginApp({ plugin, prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    const created = await fetch(`${baseUrl}/api/plugins/orders/templates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Widget family',
        variants: [
          { name: 'Standard', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
          { name: 'Large', isDefault: false, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
        ]
      })
    })
    assert.equal(created.status, 201)
    const { template } = await created.json() as { template: { id: string } }

    /** Sends one PATCH with these variants and returns the status and the stored flags by name. */
    const patchVariants = async (variants: Array<Record<string, unknown>>) => {
      const response = await fetch(`${baseUrl}/api/plugins/orders/templates/${template.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ variants })
      })
      const stored = state.orderTemplateVariants
        .filter((variant) => variant.templateId === template.id)
        .sort((left, right) => left.position - right.position)
        .map(({ name, isDefault }) => ({ name, isDefault }))
      return { response, stored }
    }

    // A current client moves the default to another variant.
    const moved = await patchVariants([
      { name: 'Standard', isDefault: false, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
      { name: 'Large', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
    ])
    assert.equal(moved.response.status, 200)
    assert.deepEqual(moved.stored, [
      { name: 'Standard', isDefault: false },
      { name: 'Large', isDefault: true }
    ])

    // A current client moves the default back to a variant with a localized name.
    const localized = await patchVariants([
      { name: 'Standard', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
      { name: 'Large', isDefault: false, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
    ])
    assert.equal(localized.response.status, 200)

    // An older client sends no flags: the stored default keeps its flag by name, even reordered.
    const olderKeeps = await patchVariants([
      { name: 'Large', items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] },
      { name: 'Standard', items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] }
    ])
    assert.equal(olderKeeps.response.status, 200)
    assert.deepEqual(olderKeeps.stored, [
      { name: 'Large', isDefault: false },
      { name: 'Standard', isDefault: true }
    ])

    // An older client that renamed the default away: a first variant named exactly "Default" is it.
    const older = await patchVariants([
      { name: 'Default', items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
      { name: 'Large', items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
    ])
    assert.equal(older.response.status, 200)
    assert.deepEqual(older.stored, [
      { name: 'Default', isDefault: true },
      { name: 'Large', isDefault: false }
    ])

    // Two defaults are refused, and the stored variants are left as they were.
    const refused = await patchVariants([
      { name: 'Small', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 1 }] },
      { name: 'Large', isDefault: true, items: [{ libraryFileId: 'file-1', plate: 1, quantity: 2 }] }
    ])
    assert.equal(refused.response.status, 400)
    const body = await refused.response.json() as { error: string }
    assert.equal(body.error, 'A template can have only one default variant.')
    assert.deepEqual(refused.stored, older.stored)
  })
})

test('a request that never sends the flag keeps a first variant named Default as the default, as older clients meant', () => {
  assert.deepEqual(
    resolveDefaultVariantFlags([{ name: 'Default' }, { name: 'Large' }]),
    [true, false]
  )
  // Not first, or renamed: not the default.
  assert.deepEqual(resolveDefaultVariantFlags([{ name: 'Small' }, { name: 'Default' }]), [false, false])
  assert.deepEqual(resolveDefaultVariantFlags([{ name: 'Standard' }]), [false])
  // Editing: the stored default's name wins over the legacy rule, in any language and position.
  assert.deepEqual(resolveDefaultVariantFlags([{ name: 'Default' }, { name: 'Standard ' }], 'Standard'), [false, true])
  assert.deepEqual(resolveDefaultVariantFlags([{ name: 'Default' }, { name: 'Large' }], 'Standard'), [true, false])
  // A client that sends the flag is taken at its word, whatever the names are.
  assert.deepEqual(resolveDefaultVariantFlags([{ name: 'Default', isDefault: false }, { name: 'Par défaut', isDefault: true }]), [false, true])
  assert.throws(
    () => resolveDefaultVariantFlags([{ name: 'A', isDefault: true }, { name: 'B', isDefault: true }]),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400
  )
})

/** An orders plugin for the variant tests, whose library and dispatch dependencies are never reached. */
function createVariantTestPlugin() {
  return createOrdersPlugin({
    enqueueLibraryPrint: async () => {
      throw new Error('not used in variant tests')
    },
    inspectBridgeLibraryThreeMf: async () => ({ plates: [], projectFilaments: [], compatiblePrinterModels: [], supportFilamentIds: [], printerProfileName: null, printerProfileInherits: null, processProfileName: null, processProfileInherits: null, geometryOnly: false, objectExport: false, needsSettingsRepair: false, settingsRepairReasons: [], projectVersion: null, slicedWithFilamentTrackSwitch: false, projectExtruderCount: null }),
    resolveLibraryFileToLocalPath: async (file) => path.join(testRoot, file.storedPath),
    readPlateIndex: async () => ({ plates: [] }) as never
  })
}

test('orders confirmation rejects prints that have not finished successfully yet', async () => {
  const state = createOrdersState({
    orders: [{
      id: 'order-1',
      templateId: 'template-1',
      templateName: 'Widget batch',
      templateCode: null,
      templateDescription: null,
      name: 'Batch A',
      notes: null,
      status: 'active',
      completedAt: null,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: new Date('2026-04-29T12:00:00.000Z')
    }],
    orderPrints: [{
      id: 'order-print-1',
      orderId: 'order-1',
      templatePrintId: null,
      libraryFileId: 'file-1',
      libraryFileName: 'widget.gcode',
      plate: 1,
      notes: null,
      groupPosition: 0,
      sequenceNumber: 1,
      sequenceCount: 1,
      status: 'started',
      completionSource: null,
      attemptCount: 1,
      startedPrinterId: 'printer-1',
      startedAt: new Date('2026-04-29T12:05:00.000Z'),
      lastPrintJobId: null,
      lastPrintResult: null,
      lastPrintFinishedAt: null,
      completedAt: null,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: new Date('2026-04-29T12:05:00.000Z')
    }]
  })

  await withRegisteredPluginApp({
    plugin: createOrdersPlugin(),
    prisma: createPrismaStub(state)
  }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/orders/orders/order-1/prints/order-print-1/confirm`, {
      method: 'POST'
    })

    assert.equal(response.status, 409)
    const body = await response.json() as { error: string }
    assert.match(body.error, /queued but has not started/i)
  })
})

test('orders can update name and notes', async () => {
  const state = createOrdersState({
    orders: [{
      id: 'order-1',
      templateId: 'template-1',
      templateName: 'Widget batch',
      templateCode: null,
      templateDescription: null,
      name: 'Batch A',
      notes: 'old notes',
      status: 'active',
      completedAt: null,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: new Date('2026-04-29T12:00:00.000Z')
    }]
  })

  await withRegisteredPluginApp({
    plugin: createOrdersPlugin(),
    prisma: createPrismaStub(state)
  }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/orders/orders/order-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Batch A Revised',
        notes: 'new notes'
      })
    })

    assert.equal(response.status, 200)
    const body = await response.json() as {
      order: {
        name: string
        notes: string | null
      }
    }
    assert.equal(body.order.name, 'Batch A Revised')
    assert.equal(body.order.notes, 'new notes')
    assert.equal(state.orders[0]?.name, 'Batch A Revised')
    assert.equal(state.orders[0]?.notes, 'new notes')
  })
})

test('orders can be deleted', async () => {
  const state = createOrdersState({
    orders: [{
      id: 'order-1',
      templateId: 'template-1',
      templateName: 'Widget batch',
      templateCode: null,
      templateDescription: null,
      name: 'Batch A',
      notes: null,
      status: 'active',
      completedAt: null,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: new Date('2026-04-29T12:00:00.000Z')
    }],
    orderPrints: [{
      id: 'order-print-1',
      orderId: 'order-1',
      templatePrintId: null,
      libraryFileId: 'file-1',
      libraryFileName: 'widget.gcode',
      plate: 1,
      notes: null,
      groupPosition: 0,
      sequenceNumber: 1,
      sequenceCount: 1,
      status: 'pending',
      completionSource: null,
      attemptCount: 0,
      startedPrinterId: null,
      startedAt: null,
      lastPrintJobId: null,
      lastPrintResult: null,
      lastPrintFinishedAt: null,
      completedAt: null,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: new Date('2026-04-29T12:00:00.000Z')
    }]
  })

  await withRegisteredPluginApp({
    plugin: createOrdersPlugin(),
    prisma: createPrismaStub(state)
  }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/orders/orders/order-1`, {
      method: 'DELETE'
    })

    assert.equal(response.status, 204)
    assert.equal(state.orders.length, 0)
    assert.equal(state.orderPrints.length, 0)
  })
})

/**
 * Build one active order holding a single print of `widget.gcode` plate 1, for the
 * cross-order sync tests. `print` overrides the print's lifecycle fields.
 */
function sharedPlateOrder(
  suffix: string,
  print: Partial<OrdersState['orderPrints'][number]>
): { order: OrdersState['orders'][number]; print: OrdersState['orderPrints'][number] } {
  const createdAt = new Date('2026-11-18T14:39:00.000Z')
  return {
    order: {
      id: `order-${suffix}`,
      templateId: 'template-1',
      templateName: 'Hat Machine',
      templateCode: null,
      templateDescription: null,
      name: `Order ${suffix}`,
      notes: null,
      status: 'active',
      completedAt: null,
      createdAt,
      updatedAt: createdAt
    },
    print: {
      id: `order-print-${suffix}`,
      orderId: `order-${suffix}`,
      templatePrintId: null,
      libraryFileId: 'file-1',
      libraryFileName: 'widget.gcode',
      plate: 1,
      notes: null,
      groupPosition: 0,
      sequenceNumber: 1,
      sequenceCount: 1,
      status: 'pending',
      completionSource: null,
      attemptCount: 0,
      startedPrinterId: null,
      startedAt: null,
      lastDispatchJobId: null,
      lastPrintJobId: null,
      lastPrintResult: null,
      lastPrintFinishedAt: null,
      completedAt: null,
      createdAt,
      updatedAt: createdAt,
      ...print
    }
  }
}

/** Read the orders list and return each print's activity state and job, keyed by print id. */
async function readPrintActivity(baseUrl: string): Promise<Map<string, { activityState: string; lastPrintJobId: string | null }>> {
  const response = await fetch(`${baseUrl}/api/plugins/orders/orders`)
  assert.equal(response.status, 200)
  const body = await response.json() as {
    orders: Array<{ prints: Array<{ id: string; activityState: string; lastPrintJobId: string | null }> }>
  }
  return new Map(body.orders.flatMap((order) => order.prints).map((print) => [
    print.id,
    { activityState: print.activityState, lastPrintJobId: print.lastPrintJobId }
  ]))
}

test('a later print of the same plate for another order never changes an order print awaiting confirmation', async () => {
  // Order A printed plate 1 and waits for confirmation; order B then printed the same file
  // and plate on the same printer, and that print failed; a library print of it followed.
  const first = sharedPlateOrder('a', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-11-24T23:22:00.000Z'),
    lastDispatchJobId: 'job-a'
  })
  const second = sharedPlateOrder('b', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-12-02T14:49:00.000Z'),
    lastDispatchJobId: 'job-b'
  })
  const state = createOrdersState({
    orders: [first.order, second.order],
    orderPrints: [first.print, second.print],
    printJobs: [
      { id: 'job-a', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-11-24T23:22:05.000Z'), finishedAt: new Date('2026-11-25T11:30:00.000Z'), result: 'success' },
      { id: 'job-b', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-02T14:49:05.000Z'), finishedAt: new Date('2026-12-02T16:00:00.000Z'), result: 'failed' },
      { id: 'job-library', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-05T20:02:40.000Z'), finishedAt: null, result: 'unknown' }
    ]
  })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    const activity = await readPrintActivity(baseUrl)

    assert.deepEqual(activity.get('order-print-a'), { activityState: 'awaiting-confirmation', lastPrintJobId: 'job-a' })
    assert.deepEqual(activity.get('order-print-b'), { activityState: 'failed', lastPrintJobId: 'job-b' })
  })
})

test('an order print started before dispatch ids existed takes the first job no other order print holds, then keeps it', async () => {
  // Job 1 belongs to order A. Order B's print predates dispatch ids, so it matches by
  // content: it must skip job 1, take job 2, and ignore job 3 that starts afterwards.
  const first = sharedPlateOrder('a', {
    status: 'completed',
    completionSource: 'confirmed',
    attemptCount: 1,
    lastPrintJobId: 'job-1',
    lastPrintResult: 'success',
    lastPrintFinishedAt: new Date('2026-12-01T12:00:00.000Z'),
    completedAt: new Date('2026-12-01T13:00:00.000Z')
  })
  const second = sharedPlateOrder('b', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-11-30T10:00:00.000Z')
  })
  const state = createOrdersState({
    orders: [first.order, second.order],
    orderPrints: [first.print, second.print],
    printJobs: [
      { id: 'job-1', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-01T10:00:00.000Z'), finishedAt: new Date('2026-12-01T12:00:00.000Z'), result: 'success' },
      { id: 'job-2', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-02T10:00:00.000Z'), finishedAt: new Date('2026-12-02T12:00:00.000Z'), result: 'success' }
    ]
  })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-b'), { activityState: 'awaiting-confirmation', lastPrintJobId: 'job-2' })

    state.printJobs.push({ id: 'job-3', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-03T10:00:00.000Z'), finishedAt: new Date('2026-12-03T10:30:00.000Z'), result: 'failed' })

    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-b'), { activityState: 'awaiting-confirmation', lastPrintJobId: 'job-2' })
  })
})

test('an order print whose upload failed returns to pending, and a dispatcher retry takes it back to printing', async () => {
  const { order, print } = sharedPlateOrder('a', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-12-05T10:00:00.000Z'),
    lastDispatchJobId: 'dispatch-a'
  })
  const dispatch = { id: 'dispatch-a', printerId: 'printer-1', status: 'failed', finishedAt: new Date('2026-12-05T10:05:00.000Z'), updatedAt: new Date('2026-12-05T10:05:00.000Z') }
  const state = createOrdersState({ orders: [order], orderPrints: [print], dispatchJobs: [dispatch] })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-a'), { activityState: 'failed', lastPrintJobId: null })

    // Retry in the dispatcher re-runs the same dispatch id; its start reserves the job row.
    dispatch.status = 'sent'
    state.printJobs.push({ id: 'dispatch-a', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-05T11:00:00.000Z'), finishedAt: null, result: 'unknown' })

    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-a'), { activityState: 'printing', lastPrintJobId: 'dispatch-a' })
  })
})

test('an order print whose start the printer confirmed late goes back to printing on its own job', async () => {
  const { order, print } = sharedPlateOrder('a', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-12-05T10:00:00.000Z'),
    lastDispatchJobId: 'dispatch-a'
  })
  // The printer did not confirm the start in time, so the recorder closed the row as
  // `unknown` with no task id.
  const job = { id: 'dispatch-a', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-05T10:00:05.000Z'), finishedAt: new Date('2026-12-05T10:01:05.000Z') as Date | null, result: 'unknown', taskId: null as string | null }
  const state = createOrdersState({ orders: [order], orderPrints: [print], printJobs: [job] })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    assert.equal((await readPrintActivity(baseUrl)).get('order-print-a')?.activityState, 'pending')
    assert.equal(state.orderPrints[0]?.lastDispatchJobId, 'dispatch-a')

    // The printer picks the upload up late; the recorder reopens the same row under its task.
    job.finishedAt = null
    job.taskId = 'task-1'

    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-a'), { activityState: 'printing', lastPrintJobId: 'dispatch-a' })
  })
})

test('an order print stops waiting for a late pickup once the printer can no longer be credited with one', async () => {
  const { order, print } = sharedPlateOrder('a', {
    status: 'pending',
    attemptCount: 1,
    lastDispatchJobId: 'dispatch-a',
    lastPrintJobId: 'dispatch-a',
    lastPrintResult: 'unknown'
  })
  const startedAt = new Date(Date.now() - 31 * 60_000)
  const state = createOrdersState({
    orders: [order],
    orderPrints: [print],
    printJobs: [{ id: 'dispatch-a', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt, finishedAt: new Date(startedAt.getTime() + 60_000), result: 'unknown', taskId: null }]
  })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    await readPrintActivity(baseUrl)
    assert.equal(state.orderPrints[0]?.lastDispatchJobId, null)
  })
})

test('an order print whose dispatch was interrupted by a restart returns to pending for a fresh start', async () => {
  const { order, print } = sharedPlateOrder('a', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-12-05T10:00:00.000Z'),
    lastDispatchJobId: 'dispatch-a'
  })
  const state = createOrdersState({
    orders: [order],
    orderPrints: [print],
    dispatchJobs: [{ id: 'dispatch-a', printerId: 'printer-1', status: 'interrupted', finishedAt: new Date('2026-12-05T10:02:00.000Z'), updatedAt: new Date('2026-12-05T10:02:00.000Z') }]
  })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-a'), { activityState: 'failed', lastPrintJobId: null })
    assert.equal(state.orderPrints[0]?.lastDispatchJobId, null)
  })
})

test('an older order print the old sync linked to another order’s print finds its own print again', async () => {
  // Neptune's part started first and printed job 1; Midnight's part, started later, printed
  // job 2, which the old newest-match sync also wrote onto Neptune's waiting part.
  const midnight = sharedPlateOrder('midnight', {
    status: 'completed',
    completionSource: 'confirmed',
    attemptCount: 1,
    lastPrintJobId: 'job-2',
    lastPrintResult: 'success',
    lastPrintFinishedAt: new Date('2026-12-03T02:57:00.000Z'),
    completedAt: new Date('2026-12-05T20:01:00.000Z')
  })
  const neptune = sharedPlateOrder('neptune', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-11-24T23:21:59.000Z'),
    lastPrintJobId: 'job-2',
    lastPrintResult: 'success',
    lastPrintFinishedAt: new Date('2026-12-03T02:57:00.000Z')
  })
  const state = createOrdersState({
    orders: [midnight.order, neptune.order],
    orderPrints: [midnight.print, neptune.print],
    printJobs: [
      { id: 'job-1', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-11-24T23:22:05.000Z'), finishedAt: new Date('2026-11-25T11:30:33.000Z'), result: 'success' },
      { id: 'job-2', printerId: 'printer-1', fileName: 'widget.gcode', plate: 1, startedAt: new Date('2026-12-02T14:49:00.000Z'), finishedAt: new Date('2026-12-03T02:57:00.000Z'), result: 'success' }
    ]
  })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-neptune'), { activityState: 'awaiting-confirmation', lastPrintJobId: 'job-1' })
  })
})

test('a finished part keeps its recorded success when its print is deleted from history', async () => {
  const { order, print } = sharedPlateOrder('a', {
    status: 'started',
    attemptCount: 1,
    startedPrinterId: 'printer-1',
    startedAt: new Date('2026-12-05T10:00:00.000Z'),
    lastDispatchJobId: 'dispatch-a',
    // The history delete nulled the job link; the recorded result stays.
    lastPrintJobId: null,
    lastPrintResult: 'success',
    lastPrintFinishedAt: new Date('2026-12-05T14:00:00.000Z')
  })
  const state = createOrdersState({
    orders: [order],
    orderPrints: [print],
    dispatchJobs: [{ id: 'dispatch-a', printerId: 'printer-1', status: 'sent', finishedAt: new Date('2026-12-05T10:05:00.000Z'), updatedAt: new Date('2026-12-05T10:05:00.000Z') }]
  })

  await withRegisteredPluginApp({ plugin: createOrdersPlugin(), prisma: createPrismaStub(state) }, async ({ baseUrl }) => {
    assert.deepEqual((await readPrintActivity(baseUrl)).get('order-print-a'), { activityState: 'awaiting-confirmation', lastPrintJobId: null })
    const confirm = await fetch(`${baseUrl}/api/plugins/orders/orders/order-a/prints/order-print-a/confirm`, { method: 'POST' })
    assert.equal(confirm.status, 200)
  })
})

test('completed order prints can be reopened back to pending', async () => {
  const completedAt = new Date('2026-04-29T12:10:00.000Z')
  const state = createOrdersState({
    orders: [{
      id: 'order-1',
      templateId: 'template-1',
      templateName: 'Widget batch',
      templateCode: null,
      templateDescription: null,
      name: 'Batch A',
      notes: null,
      status: 'completed',
      completedAt,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: completedAt
    }],
    orderPrints: [{
      id: 'order-print-1',
      orderId: 'order-1',
      templatePrintId: null,
      libraryFileId: 'file-1',
      libraryFileName: 'widget.gcode',
      plate: 1,
      notes: null,
      groupPosition: 0,
      sequenceNumber: 1,
      sequenceCount: 1,
      status: 'completed',
      completionSource: 'manual',
      attemptCount: 1,
      startedPrinterId: null,
      startedAt: null,
      lastPrintJobId: 'job-1',
      lastPrintResult: 'success',
      lastPrintFinishedAt: completedAt,
      completedAt,
      createdAt: new Date('2026-04-29T12:00:00.000Z'),
      updatedAt: completedAt
    }]
  })

  await withRegisteredPluginApp({
    plugin: createOrdersPlugin(),
    prisma: createPrismaStub(state)
  }, async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/plugins/orders/orders/order-1/prints/order-print-1/reopen`, {
      method: 'POST'
    })

    assert.equal(response.status, 200)
    const body = await response.json() as {
      order: {
        status: string
        completedAt: string | null
        progress: { completed: number; pending: number }
        prints: Array<{
          id: string
          status: string
          activityState: string
          completionSource: string | null
          lastPrintJobId: string | null
          lastPrintResult: string | null
        }>
      }
    }

    assert.equal(body.order.status, 'active')
    assert.equal(body.order.completedAt, null)
    assert.equal(body.order.progress.completed, 0)
    assert.equal(body.order.progress.pending, 1)

    const reopenedPrint = body.order.prints.find((print) => print.id === 'order-print-1')
    assert.equal(reopenedPrint?.status, 'pending')
    assert.equal(reopenedPrint?.activityState, 'pending')
    assert.equal(reopenedPrint?.completionSource, null)
    assert.equal(reopenedPrint?.lastPrintJobId, null)
    assert.equal(reopenedPrint?.lastPrintResult, null)

    assert.equal(state.orders[0]?.status, 'active')
    assert.equal(state.orders[0]?.completedAt, null)
    assert.equal(state.orderPrints[0]?.status, 'pending')
    assert.equal(state.orderPrints[0]?.completionSource, null)
    assert.equal(state.orderPrints[0]?.lastPrintJobId, null)
    assert.equal(state.orderPrints[0]?.lastPrintResult, null)
  })
})

type OrdersState = {
  nextId: number
  printers: Array<{ id: string; name: string }>
  libraryFiles: Array<{
    id: string
    name: string
    storedPath: string
    sizeBytes: number
    kind: string
    thumbnailPath: string | null
    uploadedAt: Date
    folderId: string | null
    snapshotKey: string | null
    hidden: boolean
  }>
  orderTemplates: Array<{
    id: string
    name: string
    code: string | null
    description: string | null
    notesTemplate: string | null
    createdAt: Date
    updatedAt: Date
  }>
  orderTemplateVariants: Array<{
    id: string
    templateId: string
    name: string
    position: number
    isDefault: boolean
    createdAt: Date
    updatedAt: Date
  }>
  orderTemplatePrints: Array<{
    id: string
    templateVariantId?: string
    libraryFileId: string | null
    libraryFileName: string
    plate: number
    quantity: number
    notes: string | null
    position: number
  }>
  orders: Array<{
    id: string
    templateId: string | null
    templateName: string
    templateCode: string | null
    templateDescription: string | null
    name: string
    notes: string | null
    status: string
    completedAt: Date | null
    createdAt: Date
    updatedAt: Date
  }>
  orderVariantSelections: Array<{
    id: string
    orderId: string
    templateVariantId: string | null
    templateVariantName: string
    templateVariantIsDefault: boolean
    quantity: number
    position: number
    createdAt: Date
    updatedAt: Date
  }>
  orderPrints: Array<{
    id: string
    orderId: string
    templatePrintId: string | null
    templateVariantId?: string | null
    templateVariantName?: string | null
    projectFilamentOverrides?: Array<{
      id: number
      filamentType: string | null
      filamentName: string | null
      color: string | null
      nozzleId: number | null
      chamberTemperature: number | null
    }> | null
    libraryFileId: string | null
    libraryFileName: string
    plate: number
    notes: string | null
    groupPosition: number
    sequenceNumber: number
    sequenceCount: number
    status: string
    completionSource: string | null
    attemptCount: number
    startedPrinterId: string | null
    startedAt: Date | null
    lastDispatchJobId?: string | null
    lastPrintJobId: string | null
    lastPrintResult: string | null
    lastPrintFinishedAt: Date | null
    completedAt: Date | null
    createdAt: Date
    updatedAt: Date
  }>
  printJobs: Array<{
    id: string
    printerId: string
    fileName: string
    plate: number | null
    startedAt: Date
    finishedAt: Date | null
    result: string
    taskId?: string | null
  }>
  /** Dispatch journal rows, keyed by dispatch id. */
  dispatchJobs?: Array<{
    id: string
    printerId: string
    status: string
    finishedAt: Date | null
    updatedAt: Date
  }>
}

function createOrdersState(overrides: Partial<OrdersState> = {}): OrdersState {
  return {
    nextId: 1,
    printers: [{ id: 'printer-1', name: 'Printer 1' }],
    libraryFiles: [{
      id: 'file-1',
      name: 'widget.gcode',
      storedPath: 'widget.gcode',
      sizeBytes: 128,
      kind: 'gcode',
      thumbnailPath: null,
      uploadedAt: new Date('2026-04-29T12:00:00.000Z'),
      folderId: null,
      snapshotKey: null,
      hidden: false
    }],
    orderTemplates: [],
    orderTemplateVariants: [],
    orderTemplatePrints: [],
    orders: [],
    orderVariantSelections: [],
    orderPrints: [],
    printJobs: [],
    ...overrides
  }
}

function createPrismaStub(state: OrdersState) {
  const now = () => new Date(`2026-04-29T12:00:${String(state.nextId).padStart(2, '0')}.000Z`)
  const nextId = (prefix: string) => `${prefix}-${state.nextId++}`

  const withTemplateRelations = (template: OrdersState['orderTemplates'][number]) => ({
    ...template,
    variants: state.orderTemplateVariants
      .filter((variant) => variant.templateId === template.id)
      .sort((left, right) => left.position - right.position)
      .map((variant) => ({
        ...variant,
        items: state.orderTemplatePrints
          .filter((item) => item.templateVariantId === variant.id)
          .sort((left, right) => left.position - right.position)
          .map((item) => ({
            ...item,
            libraryFile: item.libraryFileId ? { id: item.libraryFileId } : null
          }))
      }))
  })

  const withOrderRelations = (order: OrdersState['orders'][number]) => ({
    ...order,
    selectedVariants: state.orderVariantSelections
      .filter((selection) => selection.orderId === order.id)
      .sort((left, right) => left.position - right.position),
    prints: state.orderPrints
      .filter((print) => print.orderId === order.id)
      .sort((left, right) => {
        if (left.groupPosition !== right.groupPosition) return left.groupPosition - right.groupPosition
        return left.sequenceNumber - right.sequenceNumber
      })
      .map((print) => ({
        ...print,
        libraryFile: print.libraryFileId ? { id: print.libraryFileId } : null,
        startedPrinter: print.startedPrinterId
          ? state.printers.find((printer) => printer.id === print.startedPrinterId) ?? null
          : null
      }))
  })

  const prisma = {
    async $transaction<T>(callback: (tx: unknown) => Promise<T>): Promise<T> {
      return callback(prisma)
    },
    libraryFile: {
      async findUnique({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) {
        const file = state.libraryFiles.find((row) => row.id === where.id) ?? null
        if (!file || !select) return file
        return Object.fromEntries(Object.entries(select).map(([key]) => [key, file[key as keyof typeof file]]))
      }
    },
    orderTemplate: {
      async findMany() {
        return state.orderTemplates
          .slice()
          .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
          .map(withTemplateRelations)
      },
      async findUnique({ where, include }: { where: { id: string }; include?: unknown }) {
        const template = state.orderTemplates.find((row) => row.id === where.id) ?? null
        if (!template || !include) return template
        return withTemplateRelations(template)
      },
      async create({ data, include }: { data: Record<string, unknown>; include?: unknown }) {
        const timestamp = now()
        const template = {
          id: nextId('template'),
          name: String(data.name),
          code: (data.code as string | null | undefined) ?? null,
          description: (data.description as string | null | undefined) ?? null,
          notesTemplate: (data.notesTemplate as string | null | undefined) ?? null,
          createdAt: timestamp,
          updatedAt: timestamp
        }
        state.orderTemplates.push(template)
        const variants = ((data.variants as { create: Array<Record<string, unknown>> }).create ?? [])
        for (const variant of variants) {
          const variantId = nextId('template-variant')
          state.orderTemplateVariants.push({
            id: variantId,
            templateId: template.id,
            name: String(variant.name),
            position: Number(variant.position),
            isDefault: variant.isDefault === true,
            createdAt: timestamp,
            updatedAt: timestamp
          })

          const items = ((variant.items as { create: Array<Record<string, unknown>> }).create ?? [])
          for (const item of items) {
            state.orderTemplatePrints.push({
              id: nextId('template-print'),
              templateVariantId: variantId,
              libraryFileId: (item.libraryFileId as string | null | undefined) ?? null,
              libraryFileName: String(item.libraryFileName),
              plate: Number(item.plate),
              quantity: Number(item.quantity),
              notes: (item.notes as string | null | undefined) ?? null,
              position: Number(item.position)
            })
          }
        }
        return include ? withTemplateRelations(template) : template
      },
      async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
        const template = state.orderTemplates.find((row) => row.id === where.id)
        if (!template) return null
        if (data.name !== undefined) template.name = String(data.name)
        if (data.code !== undefined) template.code = (data.code as string | null) ?? null
        if (data.description !== undefined) template.description = (data.description as string | null) ?? null
        if (data.notesTemplate !== undefined) template.notesTemplate = (data.notesTemplate as string | null) ?? null
        const variants = (data.variants as { create: Array<Record<string, unknown>> } | undefined)?.create ?? []
        for (const variant of variants) {
          const variantId = nextId('template-variant')
          state.orderTemplateVariants.push({
            id: variantId,
            templateId: template.id,
            name: String(variant.name),
            position: Number(variant.position),
            isDefault: variant.isDefault === true,
            createdAt: now(),
            updatedAt: now()
          })

          const items = ((variant.items as { create: Array<Record<string, unknown>> }).create ?? [])
          for (const item of items) {
            state.orderTemplatePrints.push({
              id: nextId('template-print'),
              templateVariantId: variantId,
              libraryFileId: (item.libraryFileId as string | null | undefined) ?? null,
              libraryFileName: String(item.libraryFileName),
              plate: Number(item.plate),
              quantity: Number(item.quantity),
              notes: (item.notes as string | null | undefined) ?? null,
              position: Number(item.position)
            })
          }
        }
        template.updatedAt = now()
        return template
      },
      async delete({ where }: { where: { id: string } }) {
        const variantIds = new Set(
          state.orderTemplateVariants
            .filter((row) => row.templateId === where.id)
            .map((row) => row.id)
        )
        state.orderTemplates = state.orderTemplates.filter((row) => row.id !== where.id)
        state.orderTemplateVariants = state.orderTemplateVariants.filter((row) => row.templateId !== where.id)
        state.orderTemplatePrints = state.orderTemplatePrints.filter((row) => !variantIds.has(row.templateVariantId ?? ''))
      }
    },
    orderTemplateVariant: {
      async findFirst({ where }: { where: { templateId: string; isDefault?: boolean } }) {
        return state.orderTemplateVariants.find((row) =>
          row.templateId === where.templateId && (where.isDefault === undefined || row.isDefault === where.isDefault)
        ) ?? null
      },
      async deleteMany({ where }: { where: { templateId: string } }) {
        const variantIds = new Set(
          state.orderTemplateVariants
            .filter((row) => row.templateId === where.templateId)
            .map((row) => row.id)
        )
        state.orderTemplateVariants = state.orderTemplateVariants.filter((row) => row.templateId !== where.templateId)
        state.orderTemplatePrints = state.orderTemplatePrints.filter((row) => !variantIds.has(row.templateVariantId ?? ''))
      }
    },
    order: {
      async findMany() {
        return state.orders
          .slice()
          .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      },
      async findUnique({ where, include, select }: { where: { id: string }; include?: unknown; select?: Record<string, boolean> }) {
        const order = state.orders.find((row) => row.id === where.id) ?? null
        if (!order) return null
        if (select) {
          return Object.fromEntries(Object.entries(select).map(([key]) => [key, order[key as keyof typeof order]]))
        }
        if (include) return withOrderRelations(order)
        return order
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const timestamp = now()
        const order = {
          id: nextId('order'),
          templateId: (data.templateId as string | null | undefined) ?? null,
          templateName: String(data.templateName),
          templateCode: (data.templateCode as string | null | undefined) ?? null,
          templateDescription: (data.templateDescription as string | null | undefined) ?? null,
          name: String(data.name),
          notes: (data.notes as string | null | undefined) ?? null,
          status: 'active',
          completedAt: null,
          createdAt: timestamp,
          updatedAt: timestamp
        }
        state.orders.push(order)
        const selectedVariants = ((data.selectedVariants as { create: Array<Record<string, unknown>> }).create ?? [])
        for (const selection of selectedVariants) {
          state.orderVariantSelections.push({
            id: nextId('order-variant-selection'),
            orderId: order.id,
            templateVariantId: (selection.templateVariantId as string | null | undefined) ?? null,
            templateVariantName: String(selection.templateVariantName),
            templateVariantIsDefault: selection.templateVariantIsDefault === true,
            quantity: Number(selection.quantity),
            position: Number(selection.position),
            createdAt: timestamp,
            updatedAt: timestamp
          })
        }
        const prints = ((data.prints as { create: Array<Record<string, unknown>> }).create ?? [])
        for (const print of prints) {
          state.orderPrints.push({
            id: nextId('order-print'),
            orderId: order.id,
            templatePrintId: (print.templatePrintId as string | null | undefined) ?? null,
            templateVariantId: (print.templateVariantId as string | null | undefined) ?? null,
            templateVariantName: (print.templateVariantName as string | null | undefined) ?? null,
            projectFilamentOverrides: (print.projectFilamentOverrides as OrdersState['orderPrints'][number]['projectFilamentOverrides']) ?? null,
            libraryFileId: (print.libraryFileId as string | null | undefined) ?? null,
            libraryFileName: String(print.libraryFileName),
            plate: Number(print.plate),
            notes: (print.notes as string | null | undefined) ?? null,
            groupPosition: Number(print.groupPosition),
            sequenceNumber: Number(print.sequenceNumber),
            sequenceCount: Number(print.sequenceCount),
            status: 'pending',
            completionSource: null,
            attemptCount: 0,
            startedPrinterId: null,
            startedAt: null,
            lastPrintJobId: null,
            lastPrintResult: null,
            lastPrintFinishedAt: null,
            completedAt: null,
            createdAt: timestamp,
            updatedAt: timestamp
          })
        }
        return order
      },
      async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
        const order = state.orders.find((row) => row.id === where.id)
        if (!order) return null
        if (data.name !== undefined) order.name = String(data.name)
        if (data.notes !== undefined) order.notes = (data.notes as string | null) ?? null
        if (data.status !== undefined) order.status = String(data.status)
        if (data.completedAt !== undefined) order.completedAt = (data.completedAt as Date | null) ?? null
        order.updatedAt = now()
        return order
      },
      async delete({ where }: { where: { id: string } }) {
        state.orders = state.orders.filter((row) => row.id !== where.id)
        state.orderVariantSelections = state.orderVariantSelections.filter((row) => row.orderId !== where.id)
        state.orderPrints = state.orderPrints.filter((row) => row.orderId !== where.id)
      }
    },
    orderPrint: {
      async findMany({ where, select }: {
        where?: {
          status?: string
          id?: { not: string }
          libraryFileName?: string
          plate?: number
          NOT?: { status: string; lastDispatchJobId: null }
          OR?: Array<{ status: string; lastDispatchJobId?: { not: null } }>
        }
        select?: Record<string, boolean>
      }) {
        const rows = state.orderPrints.filter((row) => (
          (where?.status === undefined || row.status === where.status)
          && (where?.id === undefined || row.id !== where.id.not)
          && (where?.libraryFileName === undefined || row.libraryFileName === where.libraryFileName)
          && (where?.plate === undefined || row.plate === where.plate)
          && (where?.NOT === undefined || !(row.status === where.NOT.status && !row.lastDispatchJobId))
          && (where?.OR === undefined || where.OR.some((clause) => (
            row.status === clause.status
            && (clause.lastDispatchJobId === undefined || Boolean(row.lastDispatchJobId))
          )))
        ))
        if (!select) return rows
        return rows.map((row) => Object.fromEntries(Object.entries(select).map(([key]) => [key, row[key as keyof typeof row]])))
      },
      async findUnique({ where }: { where: { id: string } }) {
        return state.orderPrints.find((row) => row.id === where.id) ?? null
      },
      async findFirst({ where }: { where: { id?: string; orderId?: string } }) {
        return state.orderPrints.find((row) => {
          if (where.id !== undefined && row.id !== where.id) return false
          if (where.orderId !== undefined && row.orderId !== where.orderId) return false
          return true
        }) ?? null
      },
      async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
        const print = state.orderPrints.find((row) => row.id === where.id)
        if (!print) return null
        for (const [key, value] of Object.entries(data)) {
          if (key === 'attemptCount' && value && typeof value === 'object' && 'increment' in value) {
            print.attemptCount += Number((value as { increment: number }).increment)
            continue
          }
          ;(print as Record<string, unknown>)[key] = value
        }
        print.updatedAt = now()
        return print
      },
      async count({ where }: { where: { orderId: string; status: { not: string } } }) {
        return state.orderPrints.filter((row) => row.orderId === where.orderId && row.status !== where.status.not).length
      }
    },
    dispatchJob: {
      async findFirst({ where }: { where: { id: string } }) {
        return state.dispatchJobs?.find((row) => row.id === where.id) ?? null
      }
    },
    printJob: {
      async findFirst({ where }: {
        where: { id: string } | {
          printerId: string
          fileName: string
          plate: number
          startedAt: { gte: Date }
          id: { notIn: string[] }
        }
      }) {
        if (typeof where.id === 'string') {
          const boundId = where.id
          return state.printJobs.find((job) => job.id === boundId) ?? null
        }
        const match = where as Exclude<typeof where, { id: string }>
        return state.printJobs
          .filter((job) => (
            job.printerId === match.printerId
            && job.fileName === match.fileName
            && job.plate === match.plate
            && job.startedAt.getTime() >= match.startedAt.gte.getTime()
            && !match.id.notIn.includes(job.id)
          ))
          .sort((left, right) => left.startedAt.getTime() - right.startedAt.getTime())[0] ?? null
      }
    }
  }

  return prisma
}

async function withRegisteredPluginApp<T>(
  options: {
    plugin: ReturnType<typeof createOrdersPlugin>
    prisma: ReturnType<typeof createPrismaStub>
    wsBroadcast?: (event: unknown) => void
  },
  run: (context: { baseUrl: string }) => Promise<T>
): Promise<T> {
  const originalWorkspaceFindUnique = prisma.workspace.findFirst
  const app = express()
  app.use(express.json())
  prisma.workspace.findFirst = ((async () => ({ id: 'workspace-1', slug: 'test-workspace', name: 'Test Workspace' })) as unknown) as typeof prisma.workspace.findFirst
  app.use((request, _response, next) => {
    request.headers['x-printstream-workspace'] = 'test-workspace'
    next()
  })
  app.use(installWorkspaceContext())
  app.use((request, _response, next) => {
    request.auth = {
      authEnabled: false,
      actor: { type: 'anonymous' },
      permissions: [],
      runtimePolicy: { demoMode: false }
    } satisfies RequestAuthContext
    next()
  })

  const router = express.Router()
  app.use('/api/plugins/orders', router)
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof HttpError) {
      response.status(error.statusCode).json({ error: error.message })
      return
    }
    response.status(500).json({ error: 'Internal server error' })
  })

  await options.plugin.register({
    pluginName: 'orders',
    logger: { info() {}, warn() {}, error() {} },
    prisma: options.prisma,
    printerEvents: new PrinterEventBus(),
    ws: {
      broadcast(event: unknown) {
        options.wsBroadcast?.(event)
      }
    },
    router,
    settings: {
      async get() { return null },
      async set() {},
      async delete() {}
    },
    onShutdown() {},
    registerPrintGuard() {
      return () => {}
    }
  } as never)

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })

  try {
    const address = server.address() as AddressInfo
    return await run({ baseUrl: `http://127.0.0.1:${address.port}` })
  } finally {
    prisma.workspace.findFirst = originalWorkspaceFindUnique
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }
}