/**
 * A small editor session for tests of what happens BETWEEN the editor's hooks: the real history,
 * plate edits, packing, object placement and thumbnail queue around one React state, with box models
 * standing in for meshes and a renderer that writes down what it was shown.
 *
 * The scene is rebuilt from the state after every change, like the viewport does, optionally after a
 * delay, because the old groups staying up meanwhile is what some of these tests are about.
 *
 * Installs the jsdom globals itself, so it must be imported before anything that needs them.
 */
import * as THREE from 'three'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import {
  decomposeInstanceTransform, exactTransformIfShearing, INHERITED_PLATE_SETTINGS,
  type EditorInstance, type EditorPlate, type EditorState
} from './lib/editorModel'
import type { EditorViewAccess } from './lib/editorHistoryView'
import type { ScaleCoordinates } from './lib/editorObjectPose'
import type { ToastEntry } from '../../lib/toast'

export const dom = installJsdomGlobals()
const { useCallback, useEffect, useRef, useState } = await import('react')
export const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorHistory } = await import('./useEditorHistory')
const { useEditorPlateEdits } = await import('./useEditorPlateEdits')
const { useEditorPlatePacking } = await import('./useEditorPlatePacking')
const { useEditorObjectPlacement } = await import('./useEditorObjectPlacement')
const { useEditorManualTransforms } = await import('./useEditorManualTransforms')
const { useEditorInstanceSelectionActions } = await import('./useEditorInstanceSelectionActions')
const { createEditorBodyDrag } = await import('./lib/editorBodyDrag')
const { createEditorTransformInteraction } = await import('./lib/editorTransformInteraction')
const { writeBackEditorObjectTransform } = await import('./lib/editorObjectTransformWriteback')
const { createPrimeTowerObject, restObjectOnBed } = await import('./editorGeometry')
const { settleBuiltObject } = await import('./lib/bedRest')
const { holdsExactShape, poseGroupFromInstance } = await import('./lib/editorObjectPose')
export const { toast } = await import('../../lib/toast')

export type PackingOptions = Parameters<typeof useEditorPlatePacking>[0]
type Size = readonly [x: number, y: number, z: number]

export const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** The toasts on screen. */
export function shownToasts(): ToastEntry[] {
  let shown: ToastEntry[] = []
  toast.subscribe((entries) => { shown = entries })()
  return shown
}

/** The texts of the toasts on screen. */
export const toastMessages = (): string[] => shownToasts().map((entry) => entry.message)

/** The toast that shows a running arrangement. It only appears once the run has taken a while. */
export const ARRANGING = 'Arranging all plates'

/** Whether an arrangement has ended and said how. */
export const hasArranged = (): boolean => toastMessages().some((message) => message !== ARRANGING && message !== 'All plates are still being arranged.')

/** A prime tower whose size depends on the print height, as nearly every Bambu preset has it. */
export const TOWER_SIZING = {
  ribWall: true, ribWidth: 8, extraRibLength: 0, infillGap: 1.5, layerHeight: 0.2, wipeVolume: 45, extruderCount: 1,
  needWipeTower: false, spiralMode: false, hasSmoothTimelapse: false, brimWidth: -1
} as NonNullable<EditorPlate['primeTower']>['sizing']

let objectCount = 0
/** A model on the bed at (x, y), one part of one filament. */
export function boxInstance(key: string, x: number, y: number, extra: Partial<EditorInstance> = {}): EditorInstance {
  objectCount += 1
  const filamentId = extra.filamentId ?? 1
  return {
    key, source: { kind: 'object' }, objectId: objectCount, instanceId: 0, name: key,
    position: new THREE.Vector3(x, y, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    filamentId, printable: true, color: null,
    parts: [{
      entryPath: 'a', componentObjectId: 1, partIndex: 0, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      filamentId, name: null, color: null, subtype: null
    }],
    ...extra
  } as EditorInstance
}

export function emptyPlate(index: number, instances: EditorInstance[], extra: Partial<EditorPlate> = {}): EditorPlate {
  return {
    index, plateId: index * 10, sourcePlateIndex: index, name: null, ...INHERITED_PLATE_SETTINGS,
    bed: { minX: 0, maxX: 256, minY: 0, maxY: 256, maxZ: 250, excludeAreas: [] }, instances, primeTower: null, ...extra
  } as EditorPlate
}

export interface SessionOptions {
  /** The box each model is, in mm. 20 mm cubes unless said otherwise. */
  sizes?: Record<string, Size>
  activePlateIndex?: number
  /** Selected objects, the primary one first. */
  selection?: string[]
  /** How long building one model out of view takes. */
  buildMs?: number
  /** How long the viewport keeps the old models up after a change. */
  rebuildMs?: number
  packing?: Partial<PackingOptions>
  /** Where each model's origin is, measured from its middle. The middle unless said otherwise. */
  origins?: Record<string, Size>
  uniformScale?: boolean
  nozzlePrintHeight?: number
  scaleCoordinates?: ScaleCoordinates
  /** Whether a scale drag keeps the opposite side in place. */
  isSingleSided?: boolean
}

/** Mount a session on these plates. */
export function editorSession(plates: EditorPlate[], options: SessionOptions = {}) {
  const built: string[] = []
  const groups = new Map<string, THREE.Group>()
  const stateRef = { current: null as EditorState | null }
  const primeTowerObjRef = { current: null as THREE.Object3D | null }

  /** The model as the scene holds it: scale outside, rotation on an inner node, or the exact matrix. */
  const groupFor = (instance: EditorInstance): THREE.Group => {
    const group = new THREE.Group()
    const rotor = new THREE.Group()
    group.add(rotor)
    group.userData.rotor = rotor
    group.userData.instanceKey = instance.key
    const size = options.sizes?.[instance.key] ?? [20, 20, 20]
    const origin = options.origins?.[instance.key] ?? [0, 0, 0]
    const box = new THREE.BoxGeometry(...size).translate(-origin[0], -origin[1], -origin[2])
    rotor.add(new THREE.Mesh(box, new THREE.MeshBasicMaterial()))
    poseGroupFromInstance(group, instance)
    if (!holdsExactShape(group)) settleBuiltObject(group, instance.source.kind === 'object')
    return group
  }

  // A model is opened standing on the bed. The boxes have their origin in the middle, so lift them.
  for (const instance of plates.flatMap((plate) => plate.instances)) {
    if (instance.exactMatrix || instance.position.z !== 0) continue
    const group = groupFor(instance)
    restObjectOnBed(group)
    instance.position.z = group.position.z
  }

  const filamentCount = options.packing?.projectFilamentCountRef?.current ?? 1
  const rebuildScene = (activePlateIndex: number): void => {
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    groups.clear()
    for (const instance of plate?.instances ?? []) groups.set(instance.key, groupFor(instance))
    primeTowerObjRef.current = plate?.primeTower && filamentCount > 1
      ? createPrimeTowerObject(plate.primeTower, filamentCount, Math.max(0, ...plate.instances.map((instance) => (options.sizes?.[instance.key] ?? [0, 0, 20])[2])))
      : null
  }

  const view = renderHook(() => {
    const [state, setState] = useState<EditorState | null>(() => ({ plates }) as EditorState)
    const [activePlateIndex, setActivePlateIndex] = useState(options.activePlateIndex ?? 1)
    const [selection, setSelection] = useState<readonly string[]>(options.selection ?? [])
    const [rebuildToken, setRebuildToken] = useState(0)
    const [transformToken, setTransformSyncToken] = useState(0)
    const [, setMaterialSyncToken] = useState(0)
    const [stalePlates, setStaleEmbeddedPlates] = useState<ReadonlySet<number>>(() => new Set())
    stateRef.current = state

    const groupByKeyRef = useRef(groups)
    const selectedKey = selection[0] ?? null
    const selectedKeyRef = useRef(selectedKey)
    selectedKeyRef.current = selectedKey
    const allSelectedKeysRef = useRef(() => [...selection])
    allSelectedKeysRef.current = () => [...selection]
    const setSelectedKey = useCallback((update: string | null | ((current: string | null) => string | null)) => {
      setSelection((current) => {
        const next = typeof update === 'function' ? update(current[0] ?? null) : update
        return next === null ? [] : [next]
      })
    }, [])
    const viewRef = useRef<EditorViewAccess | null>(null)
    viewRef.current = { plateIndex: activePlateIndex, selectedKeys: () => selection, select: setSelection }

    const history = useEditorHistory({
      stateRef, setState, setSelectedKey, setActivePlateIndex, setRebuildToken, viewRef, setStaleEmbeddedPlates,
      sliceConfig: undefined, usedFilamentIds: new Set<number>(), supportOnlyFilamentIds: new Set<number>()
    })
    const { updatePlates } = useEditorPlateEdits({
      activePlateIndex, recordHistory: history.recordHistory, setState, setRebuildToken, setTransformSyncToken, setMaterialSyncToken
    })

    useEffect(() => {
      if (!options.rebuildMs || groups.size === 0) {
        rebuildScene(activePlateIndex)
        return
      }
      const timer = setTimeout(() => rebuildScene(activePlateIndex), options.rebuildMs)
      return () => clearTimeout(timer)
    }, [activePlateIndex, rebuildToken, transformToken])

    const packing = useEditorPlatePacking({
      activePlateIndex, stateRef, projectRevisionRef: history.projectRevisionRef, groupByKeyRef, primeTowerObjRef,
      instanceNozzlesRef: { current: () => new Set<number>() },
      printerModel: 'P1S', printsByObject: false, spacing: 0, turnsModels: false, updatePlates,
      buildInstanceGroup: async (instance) => {
        built.push(instance.key)
        if (options.buildMs) await wait(options.buildMs)
        return groupFor(instance)
      },
      pendingScenePlatesRef: { current: new Set<number>() },
      projectFilamentCountRef: { current: filamentCount },
      projectPrintsByObject: false, projectMaterials: [], sourcePaintByMesh: undefined, processSettings: null,
      sourceIndex: null, setActivePlateIndex, setSelectedKey, setStaleEmbeddedPlates,
      ...options.packing
    })
    const placement = useEditorObjectPlacement({
      selectedKey, selectedKeyRef, allSelectedKeysRef, activePlateIndex, stateRef,
      projectRevisionRef: history.projectRevisionRef, groupByKeyRef, recordHistory: history.recordHistory,
      writeBackGroupTransform: (group) => writeBackEditorObjectTransform(stateRef.current, group),
      syncSelectedTransform: () => {}, regenerateActivePlateThumbnail: () => {},
      nozzlePrintHeight: options.nozzlePrintHeight
    })
    const manual = useEditorManualTransforms({
      selectedKeyRef, groupByKeyRef, gizmoPartRef: { current: null }, uniformScale: options.uniformScale ?? false, recordHistory: history.recordHistory,
      writeBackPart: () => {}, watchPartHost: () => () => {}, syncSelectedTransform: () => {}, regenerateActivePlateThumbnail: () => {},
      scaleCoordinates: options.scaleCoordinates ?? 'world',
      selectedGroups: () => selection.flatMap((key) => groups.get(key) ?? []),
      changeSelection: placement.changeSelection, nudgeSelection: placement.nudgeSelection
    })
    const actions = useEditorInstanceSelectionActions({
      activePlateIndex, activePlateRef: { current: state!.plates.find((plate) => plate.index === activePlateIndex) ?? null },
      selectionFor: (key) => [key], updatePlates, selectExclusive: setSelectedKey, setSelectedKey,
      setExtraSelectedKeys: () => {}, setPartSelection: () => {}, setGizmoPart: () => {}, objectAnchorKeyRef: { current: null }
    })
    return {
      state: state!, activePlateIndex, setActivePlateIndex, selection, setSelection, stalePlates, setStaleEmbeddedPlates,
      history, updatePlates, ...packing, placement, manual, actions
    }
  })

  /** The viewport's side of a pointer drag: real history and write-back over the live models. */
  const pointer = {
    getSelectedKeys: () => [...view.result.current.selection],
    groupFor: (key: string) => groups.get(key) ?? null,
    recordHistory: () => view.result.current.history.recordHistory(),
    writeBackGroupTransform: (group: THREE.Object3D) => writeBackEditorObjectTransform(stateRef.current, group)
  }

  return {
    built,
    groupFor,
    /** A model as it is on screen. */
    liveGroup: (key: string): THREE.Group => groups.get(key)!,
    /** Press on a selected model's body, move by these amounts, and let go. No move is a click. */
    dragBody: (key: string, ...moves: ReadonlyArray<readonly [dx: number, dy: number]>) => act(() => {
      const drag = createEditorBodyDrag({
        ...pointer, reseatPivot: () => {}, throttledPanelSync: () => {}, markTranslationDrag: () => {}
      })
      const press = new THREE.Vector3(1, 2, 0)
      drag.begin(groups.get(key)!, press)
      drag.beginCoDrag(key, press)
      for (const [dx, dy] of moves) drag.move(press.clone().add(new THREE.Vector3(dx, dy, 0)))
      drag.finish()
    }),
    /** Press on the gizmo, let it move its proxy a few times, and let go. */
    dragGizmo: (mode: 'translate' | 'rotate' | 'scale', ...frames: ReadonlyArray<(proxy: THREE.Object3D) => void>) => act(() => {
      const listeners = new Map<string, (event: { value?: boolean }) => void>()
      const proxy = new THREE.Group()
      const interaction = createEditorTransformInteraction({
        ...pointer,
        transform: {
          object: proxy,
          addEventListener: (type: string, listener: (event: { value?: boolean }) => void) => { listeners.set(type, listener) },
          removeEventListener: () => {}
        } as never,
        orbit: { enabled: true }, multiPivot: proxy, snapGuides: new THREE.Group(),
        getSelectedKey: () => view.result.current.selection[0] ?? null, getMode: () => mode,
        writeBackPartMesh: () => {}, watchPartHost: () => () => {}, syncSelectedTransform: () => {}, setRotationReadout: () => {},
        regenerateActiveThumbnail: () => {}, setInteractionActive: () => {},
        getScaleCoordinates: () => options.scaleCoordinates ?? 'world', isSingleSidedScale: () => options.isSingleSided ?? false
      })
      interaction.reseatPivot()
      listeners.get('dragging-changed')!({ value: true })
      for (const frame of frames) { frame(proxy); listeners.get('objectChange')!({}) }
      listeners.get('dragging-changed')!({ value: false })
      interaction.dispose()
    }),
    get current() { return view.result.current },
    get plates() { return view.result.current.state.plates },
    unmount: view.unmount,
    /** Run something in the session and give what it starts `ms` to go on. */
    run: async (action: () => void, ms = 0) => { await act(async () => { action(); await wait(ms) }) },
    /** Give running work up to a few seconds until the condition holds. */
    until: async (condition: () => boolean) => {
      for (let round = 0; round < 400 && !condition(); round += 1) await act(async () => { await wait(10) })
      if (!condition()) throw new Error('the session never got there')
    }
  }
}

export type EditorSession = ReturnType<typeof editorSession>

/** A model as BambuStudio stores one that was stretched first and turned afterwards. */
export function stretchedThenTurned(key: string, x: number, y: number, scale: THREE.Vector3, rotation: THREE.Euler): EditorInstance {
  const e = new THREE.Matrix4().compose(new THREE.Vector3(x, y, 30), new THREE.Quaternion().setFromEuler(rotation), scale).elements
  const transform = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14].map((index) => e[index]!)
  return boxInstance(key, x, y, { ...decomposeInstanceTransform(transform), exactMatrix: exactTransformIfShearing(transform) })
}

/** Where every model is: the plate's identity with its models. */
export function layoutOf(session: EditorSession): string[] {
  return session.plates.map((plate) => `${plate.plateId}: ${plate.instances
    .map((instance) => `${instance.key}@${Math.round(instance.position.x)},${Math.round(instance.position.y)}`).join(' ')}`)
}

/** The box a model covers where it stands now. */
export function boxOf(session: EditorSession, instance: EditorInstance): THREE.Box3 {
  const group = session.groupFor(instance)
  group.updateMatrixWorld(true)
  return new THREE.Box3().setFromObject(group, true)
}

/** Pairs of models on one plate that cover each other. */
export function overlapsOn(session: EditorSession): string[] {
  return session.plates.flatMap((plate) => plate.instances.flatMap((first, index) => plate.instances.slice(index + 1)
    .filter((second) => boxOf(session, first).intersectsBox(boxOf(session, second)))
    .map((second) => `${first.key} on ${second.key}`)))
}

/**
 * What a model's placement makes of its shape, whichever way it faces and wherever it stands: the
 * lengths of the model's own axes and the angles between them, as their dot products. An action
 * that only turns or moves leaves all of them alone; turning inside an uneven scale does not, even
 * where it happens to keep the volume.
 */
export function shapeOf(session: EditorSession, instance: EditorInstance): number[] {
  const group = session.groupFor(instance)
  group.updateMatrixWorld(true)
  return axisProducts((group.userData.rotor as THREE.Group).matrixWorld)
}

/** The dot products of a matrix's three columns, which a rotation in front of it does not change. */
function axisProducts(matrix: THREE.Matrix4): number[] {
  const linear = new THREE.Matrix3().setFromMatrix4(matrix)
  return linear.clone().transpose().multiply(linear).elements.map((value) => Math.round(value * 1e5) / 1e5 + 0)
}
