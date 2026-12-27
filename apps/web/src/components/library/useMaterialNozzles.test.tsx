import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { PrinterStatus, ProcessConfig } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const { cleanup, renderHook, waitFor } = await import('@testing-library/react')
const { buildSliceDialogToolheads } = await import('../../lib/slicingPresetMatching')
const { useMaterialNozzles } = await import('./useMaterialNozzles')

afterEach(() => cleanup())
after(() => dom.window.close())

type Input = Parameters<typeof useMaterialNozzles>[0]

/** Two materials on the given printer; `config` is what every preset resolves to. */
function show(status: PrinterStatus | null, model: string, over: Partial<Input> = {}, config: ProcessConfig = {}) {
  const asked: string[] = []
  const input: Input = {
    materials: [{ projectFilamentId: 1, profileId: 'pla' }, { projectFilamentId: 2, profileId: 'pla' }],
    toolheads: buildSliceDialogToolheads('0.4', {}, status ?? undefined, model),
    nozzleDiameter: '0.4',
    nozzleSizesById: null,
    status,
    resolveConfig: (async (request: { filamentProfileId: string }) => { asked.push(request.filamentProfileId); return { config } }) as unknown as Input['resolveConfig'],
    slicerTargetId: 't',
    sourceFileId: 'f',
    ...over
  }
  return { asked, hook: renderHook(() => useMaterialNozzles(input)) }
}

test('each material is matched on its own nozzle size, and presets are not fetched when the flow is known', () => {
  const h2d = { nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }, { extruderId: 1, diameter: '0.6', flow: 'high' }], nozzleRack: null } as unknown as PrinterStatus
  const { asked, hook } = show(h2d, 'H2D', { nozzleSizesById: { 1: '0.4', 2: '0.6' } })
  assert.deepEqual(hook.result.current(1), { nozzleDiameter: '0.4', nozzleFlow: 'standard' })
  assert.deepEqual(hook.result.current(2), { nozzleDiameter: '0.6', nozzleFlow: 'high' })
  assert.deepEqual(asked, [])
})

const h3c = (otherFlow: string) => ({
  nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard' }],
  nozzleRack: { layout: 'direct', nozzles: [
    { nozzleId: 0, onRack: false, present: true, diameter: '0.4', flow: 'standard' },
    { nozzleId: 1, onRack: true, present: true, diameter: '0.4', flow: otherFlow }
  ] }
}) as unknown as PrinterStatus
const pla: ProcessConfig = { from: 'system', filament_vendor: ['Bambu Lab'], filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'] }

test('hotends the material cannot print with do not leave its flow uncertain', async () => {
  const { hook } = show(h3c('tpu-285'), 'H3C', {}, pla)
  assert.equal(hook.result.current(1).nozzleFlow, null, 'unknown until the preset is in')
  await waitFor(() => assert.equal(hook.result.current(1).nozzleFlow, 'standard'))
})

test('two flows the material can both print with stay uncertain', async () => {
  const { asked, hook } = show(h3c('high'), 'H3C', {}, pla)
  await waitFor(() => assert.equal(asked.length, 2))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(hook.result.current(1).nozzleFlow, null)
})

test('two flows picked without a printer stay open until the preset or the nozzle settles them', async () => {
  const toolheads = buildSliceDialogToolheads('0.4', { 1: 'high' }, undefined, 'H2D')
  const standardOnly: ProcessConfig = { ...pla, filament_extruder_variant: ['Direct Drive Standard'] }
  const { hook } = show(null, 'H2D', { toolheads, materials: [{ projectFilamentId: 1, profileId: 'pla' }, { projectFilamentId: 2, profileId: 'pla', toolheadId: 'nozzle-1' }] }, standardOnly)
  assert.equal(hook.result.current(1).nozzleFlow, null)
  assert.equal(hook.result.current(2).nozzleFlow, 'high', 'this one was sent to the left nozzle')
  await waitFor(() => assert.equal(hook.result.current(1).nozzleFlow, 'standard'))
})
