/** Objects as the viewport draws them, for tests of the actions that regroup volumes. */
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import type { EditorImportStore } from './editorImportStore'
import { seedEmptyEditorState, type EditorInstance, type EditorState } from './editorModel'

export interface PartFixture {
  name: string
  /** Boxes the part's mesh is made of, as [x, y, size], standing on z = 0. Several are loose pieces. */
  boxes: ReadonlyArray<readonly [number, number, number]>
  subtype?: string | null
  filamentId?: number | null
  paint?: Record<string, Record<number, string>>
}

/** The triangles of some boxes laid end to end, twelve for each. */
export function boxSoup(boxes: PartFixture['boxes']): Float32Array {
  const soups = boxes.map(([x, y, size]) =>
    new THREE.BoxGeometry(size, size, size).translate(x, y, size / 2).toNonIndexed().getAttribute('position').array)
  const joined = new Float32Array(soups.reduce((total, soup) => total + soup.length, 0))
  let offset = 0
  for (const soup of soups) {
    joined.set(soup, offset)
    offset += soup.length
  }
  return joined
}

/** A saved object whose parts are drawn under a group, as the scene build tags them. */
export function drawnObject(
  objectId: number,
  parts: readonly PartFixture[],
  overrides: Partial<EditorInstance> = {}
): { instance: EditorInstance; group: THREE.Group } {
  const instance = {
    key: `object-${objectId}`, source: { kind: 'object' }, objectId, instanceId: 0, name: `Object ${objectId}`,
    filamentId: 1, printable: true, color: null,
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    parts: parts.map((part, partIndex) => ({
      entryPath: 'x', componentObjectId: 100 + partIndex, partIndex, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      filamentId: part.filamentId ?? null, name: part.name, color: null, subtype: part.subtype ?? null
    })),
    ...overrides
  } as unknown as EditorInstance

  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.position.copy(instance.position)
  group.scale.copy(instance.scale)
  rotor.rotation.copy(instance.rotation)
  group.add(rotor)
  parts.forEach((part, partIndex) => {
    const partGroup = new THREE.Group()
    partGroup.userData.partRef = { componentObjectId: 100 + partIndex, partIndex }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(boxSoup(part.boxes), 3))
    Object.assign(geometry.userData, part.paint)
    const mesh = new THREE.Mesh(geometry)
    if (part.subtype) mesh.userData.isHelperVolume = true
    else mesh.userData.supportPaintPart = { objectId, componentObjectId: 100 + partIndex }
    partGroup.add(mesh)
    rotor.add(partGroup)
  })
  group.updateMatrixWorld(true)
  return { instance, group }
}

export function sceneWith(...instances: EditorInstance[]): EditorState {
  const state = seedEmptyEditorState()
  state.plates[0]!.instances = instances
  return state
}

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }

/** An import store that only counts: each file becomes `import-1`, `import-2`, and so on. */
export function countingImportStore(): EditorImportStore & { files: File[] } {
  const files: File[] = []
  return {
    files,
    stageFile: async (file: File): Promise<StagedImport> => {
      files.push(file)
      const name = file.name.replace(/\.stl$/, '')
      return { importId: `import-${files.length}`, name, format: 'stl', triangleCount: 12, bounds,
        parts: [{ name, triangleCount: 12, bounds, subtype: null }] }
    },
    meshUrl: (importId: string) => `/mesh/${importId}`
  } as unknown as EditorImportStore & { files: File[] }
}
