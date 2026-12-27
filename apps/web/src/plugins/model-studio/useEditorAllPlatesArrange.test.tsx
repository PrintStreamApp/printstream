import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import * as THREE from 'three'
import { INHERITED_PLATE_SETTINGS, type EditorInstance, type EditorPlate, type EditorState } from './lib/editorModel'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react')
const { useEditorPlatePacking } = await import('./useEditorPlatePacking')
const { toast } = await import('../../lib/toast')

afterEach(() => { cleanup(); toast.clear() })
after(() => dom.window.close())

function instance(key: string, x: number, y: number, extra: Partial<EditorInstance> = {}): EditorInstance {
  return {
    key, source: { kind: 'object' }, objectId: 7, instanceId: 0, name: key,
    position: new THREE.Vector3(x, y, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    filamentId: 1, printable: true, parts: [], color: null, ...extra
  } as EditorInstance
}

function plate(index: number, instances: EditorInstance[], extra: Partial<EditorPlate> = {}): EditorPlate {
  return {
    index, plateId: index * 10, sourcePlateIndex: null, name: null,
    ...INHERITED_PLATE_SETTINGS,
    bed: { minX: 0, maxX: 100, minY: 0, maxY: 100, maxZ: 100, excludeAreas: [] },
    instances, primeTower: null,
    ...extra
  } as EditorPlate
}

/** A box of `side` mm standing where its instance says. */
function boxGroup(at: EditorInstance, side: number): THREE.Group {
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.BoxGeometry(side, side, 4), new THREE.MeshBasicMaterial()))
  group.position.copy(at.position)
  return group
}

/** The editor showing plate 1, whose models are in the scene; every other plate's are built on demand. */
function allPlatesFixture(plates: EditorPlate[], sides: Record<string, number>, options: {
  pending?: number[]
  projectPrintsByObject?: boolean
  sourceIndex?: Parameters<typeof useEditorPlatePacking>[0]['sourceIndex']
  projectMaterials?: Array<{ id: number; label: string | null }>
  unbuildable?: string[]
} = {}) {
  const stateRef = { current: { plates } as unknown as EditorState }
  const live = new Map(plates[0]!.instances.map((entry) => [entry.key, boxGroup(entry, sides[entry.key] ?? 20)]))
  const kinds: Array<string | undefined> = []
  const projectRevisionRef = { current: 0 }
  const shown: number[] = []
  const built: string[] = []
  let stale: ReadonlySet<number> = new Set()
  const updatePlates = (update: (current: EditorPlate[]) => EditorPlate[], kind?: 'structure' | 'transform') => {
    kinds.push(kind)
    stateRef.current = { ...stateRef.current, plates: update(stateRef.current.plates) }
  }
  const view = renderHook(() => useEditorPlatePacking({
    activePlateIndex: 1,
    stateRef,
    groupByKeyRef: { current: live },
    primeTowerObjRef: { current: null },
    printerModel: 'H3C',
    printsByObject: false,
    spacing: 0,
    turnsModels: false,
    instanceNozzlesRef: { current: () => new Set<number>() },
    updatePlates,
    buildInstanceGroup: async (entry) => {
      built.push(entry.key)
      return options.unbuildable?.includes(entry.key) ? null : boxGroup(entry, sides[entry.key] ?? 20)
    },
    pendingScenePlatesRef: { current: new Set(options.pending ?? []) },
    projectRevisionRef,
    sourcePaintByMesh: undefined,
    processSettings: null,
    projectFilamentCountRef: { current: 1 },
    sourceIndex: options.sourceIndex ?? null,
    projectPrintsByObject: options.projectPrintsByObject ?? false,
    projectMaterials: options.projectMaterials ?? [{ id: 1, label: 'PLA' }],
    setActivePlateIndex: (index) => { shown.push(index as number) },
    setSelectedKey: () => {},
    setStaleEmbeddedPlates: (update) => { stale = typeof update === 'function' ? update(stale) : update }
  }))
  /** Run the gesture and wait until it says how it ended. */
  const arrange = async () => {
    toast.clear()
    act(() => view.result.current.handleArrangeAllPlates())
    await waitFor(() => assert.ok(toastMessages().some((message) => message !== 'Arranging all plates')))
  }
  return { ...view, stateRef, projectRevisionRef, kinds, shown, built, arrange, stalePlates: () => [...stale] }
}

function toastMessages(): string[] {
  let messages: string[] = []
  toast.subscribe((entries) => { messages = entries.map((entry) => entry.message) })()
  return messages
}

test('models on every plate are gathered onto the first in one undoable edit, and the emptied plate goes', async () => {
  const fixture = allPlatesFixture(
    [plate(1, [instance('a', 80, 80)]), plate(2, [instance('b', 10, 10)]), plate(3, [instance('c', 50, 50)], { locked: true })],
    {}
  )
  const lockedBefore = fixture.stateRef.current.plates[2]!

  await fixture.arrange()

  const plates = fixture.stateRef.current.plates
  assert.deepEqual(fixture.kinds, ['structure'], 'one history step')
  assert.deepEqual(plates.map((entry) => [entry.index, entry.plateId]), [[1, 10], [2, 30]])
  assert.deepEqual(plates[0]!.instances.map((entry) => entry.key), ['a', 'b'])
  assert.equal(plates[1]!.instances, lockedBefore.instances, 'the locked plate keeps its models where they are')
  assert.deepEqual(fixture.built, ['b'], 'only the unlocked plate out of view was built to be measured')
  assert.deepEqual(fixture.shown, [1])
  assert.ok(toastMessages().includes('All plates arranged.'))
})

test('a model too big for the plate opens a new plate when it fits one, and is reported when it fits none', async () => {
  const fits = allPlatesFixture([plate(1, [instance('a', 50, 50), instance('b', 50, 50)])], { a: 60, b: 60 })
  await fits.arrange()
  assert.deepEqual(fits.stateRef.current.plates.map((entry) => entry.instances.map((model) => model.key)), [['a'], ['b']])
  assert.equal(fits.stateRef.current.plates[1]!.sourcePlateIndex, null)
  assert.deepEqual(fits.stalePlates(), [fits.stateRef.current.plates[1]!.plateId], 'the new plate out of view gets a thumbnail; the viewed one draws its own')

  const tooBig = allPlatesFixture([plate(1, [instance('huge', 50, 50)])], { huge: 140 })
  await tooBig.arrange()
  assert.deepEqual(tooBig.kinds, [], 'nothing moved, so nothing to undo')
  assert.equal(tooBig.stateRef.current.plates.length, 1)
  assert.ok(toastMessages().includes('1 model fits on no plate and stayed in place.'))
})

test('a plate with its own print sequence and an unprintable model are left as they are', async () => {
  const resting = instance('resting', 50, 50, { printable: false })
  const fixture = allPlatesFixture([
    plate(1, [instance('a', 80, 80)]),
    plate(2, [instance('own', 10, 10)], { printSequence: 'by object' }),
    plate(3, [instance('c', 10, 10), resting])
  ], {})
  const ownBefore = fixture.stateRef.current.plates[1]!

  await fixture.arrange()

  const plates = fixture.stateRef.current.plates
  assert.equal(plates[1], ownBefore)
  assert.deepEqual(plates[0]!.instances.map((entry) => entry.key), ['a', 'c'])
  assert.deepEqual(plates[2]!.instances, [resting], 'it holds its plate, which is therefore kept')
  assert.ok(toastMessages().includes('Plate 2 has its own print sequence and was left as it is.'))
})

test('nothing is arranged while a plate is still loading', async () => {
  const fixture = allPlatesFixture([plate(1, [instance('a', 80, 80)]), plate(2, [])], {}, { pending: [20] })
  await fixture.arrange()
  assert.deepEqual(fixture.kinds, [])
  assert.equal(fixture.stateRef.current.plates.length, 2)
})

test('an edit made while the plates are being measured drops the result', async () => {
  const fixture = allPlatesFixture([plate(1, [instance('a', 80, 80)]), plate(2, [instance('b', 10, 10)])], {})
  act(() => fixture.result.current.handleArrangeAllPlates())
  // The user edits before the off-screen build of plate 2 resolves.
  fixture.projectRevisionRef.current += 1
  await waitFor(() => assert.ok(toastMessages().some((message) => message.startsWith('The project changed'))))
  assert.deepEqual(fixture.kinds, [])
})

test('nothing is moved when a model cannot be measured, since nothing could be kept clear of it', async () => {
  const fixture = allPlatesFixture(
    [plate(1, [instance('a', 80, 80)]), plate(2, [instance('b', 10, 10)])], {}, { unbuildable: ['b'] }
  )
  await fixture.arrange()
  assert.deepEqual(fixture.kinds, [])
  assert.equal(fixture.stateRef.current.plates.length, 2)
})

test('a model keeps to the reach of its nozzle on the plate it lands on, not on the viewed plate', async () => {
  // Filament 1 is on the left nozzle on plate 1 and on the right nozzle on plate 2, and the right
  // nozzle cannot reach the left 40 mm of the bed.
  const zone = { label: 'Left nozzle only', polygon: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 100 }, { x: 0, y: 100 }] }
  const bed = { minX: 0, maxX: 100, minY: 0, maxY: 100, maxZ: 100, excludeAreas: [zone] }
  const fixture = allPlatesFixture(
    [plate(1, [instance('a', 50, 50)], { locked: true, sourcePlateIndex: 1, bed }), plate(2, [instance('b', 10, 10)], { sourcePlateIndex: 2, bed })],
    {},
    { sourceIndex: {
      plates: [{ index: 1, filaments: [{ id: 1, nozzleId: 1 }] }, { index: 2, filaments: [{ id: 1, nozzleId: 0 }] }],
      projectFilaments: []
    } }
  )
  await fixture.arrange()
  const placed = fixture.stateRef.current.plates[1]!.instances[0]!
  assert.ok(placed.position.x - 10 >= 40, `stands at x ${placed.position.x}, inside the left-only strip`)
})

test('a material known only by a product name takes its type from the opened file', async () => {
  const fixture = allPlatesFixture(
    [plate(1, [instance('pla', 30, 30), instance('abs', 70, 70, { filamentId: 2 })])],
    {},
    {
      projectMaterials: [{ id: 1, label: 'PLA' }, { id: 2, label: 'Bambu ABS' }],
      sourceIndex: { plates: [], projectFilaments: [{ id: 2, filamentType: 'ABS' }] }
    }
  )
  await fixture.arrange()
  assert.deepEqual(
    fixture.stateRef.current.plates.map((entry) => entry.instances.map((model) => model.key)),
    [['pla'], ['abs']],
    'high- and low-temperature filaments do not share a plate'
  )
})
