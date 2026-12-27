/**
 * Stages Cut tool halves, their carried volumes, and loose dowel pins as imports.
 * World-space helpers and connectors take the half's orientation and rebase before
 * staging as parts at identity. `editorCutAction.ts` owns the safety gates and single
 * history mutation; `editorCutCommit.ts` places pieces and prepares the relationship.
 */
import type { SceneEditPartSubtype, StagedImport } from '@printstream/shared'
import { withoutCollapsedTriangles } from './clonePart'
import type { EditorImportStore } from './editorImportStore'
import {
  drillBoresIntoHalf,
  helperVolumeCutSides,
  orientCutHalfSoup,
  rebaseTriangleSoup,
  shiftTriangleSoup,
  triangleSoupToBinaryStl,
  triangleSoupXYCenter,
  type CutAxis,
  type CutHalfOrientation
} from './meshCut'
import { connectorBoresForSide, connectorVolumes, type CutConnector } from './cutConnectors'
import type { MeshToolRunOptions } from './meshToolWorkerClient'
import type { PaintByKey, PaintSource } from './paintReproject'
import { carryPaint } from './paintReprojectClient'

export interface CutHelperVolume {
  soup: Float32Array
  subtype: SceneEditPartSubtype
  name: string
  filamentId: number | null
}

export interface CutHalfToStage {
  soup: Float32Array
  /** How many triangles at the end of `soup` are the new cut face; see `CutHalves`. */
  capCount?: number | null
  suffix: string
  side: 'lower' | 'upper'
  orientation: CutHalfOrientation
}

export interface StagedCutHalf {
  import: StagedImport
  /** The half's painting, numbered as the staged mesh numbers its triangles. */
  paint: PaintByKey
  /** Whether some of that painting was too fine to carry over exactly. */
  coarsened: boolean
  placement: { x: number; y: number }
  halfWidth: number
  halfDepth: number
  carried: Array<{ volume: CutHelperVolume; importId: string; soup: Float32Array }>
  connectorParts: Array<{
    importId: string
    subtype: SceneEditPartSubtype
    name: string
    soup: Float32Array
    connector: CutConnector
  }>
}

interface CutStagingContext {
  instanceName: string
  axis: CutAxis
  offset: number
  connectors: readonly CutConnector[]
  helperVolumes: readonly CutHelperVolume[]
  importStore: Pick<EditorImportStore, 'stageFile'>
  /**
   * The uncut object's meshes with their painting, in the frame the cut ran in, and the material
   * the halves will print in. Absent, the halves come out unpainted.
   */
  paint?: { sources: readonly PaintSource[]; filamentId: number }
}

/** Progress and cancelling for the step of a cut that can take seconds: carrying the painting over. */
export type CutStagingRun = MeshToolRunOptions

/** Preserve the normalization boundary: halves and pins are objects, attached volumes are parts. */
async function stageCutSoup(
  store: Pick<EditorImportStore, 'stageFile'>,
  soup: Float32Array,
  name: string,
  normalization: 'object' | 'part'
): Promise<StagedImport> {
  const stl = triangleSoupToBinaryStl(soup)
  const file = new File([stl], `${name}.stl`, { type: 'application/octet-stream' })
  return store.stageFile(file, normalization)
}

/** Stage one kept half and the volumes that belong to it. */
export async function stageCutHalf(
  half: CutHalfToStage,
  context: CutStagingContext,
  run: CutStagingRun = {}
): Promise<StagedCutHalf> {
  const { axis, offset, connectors, helperVolumes, importStore } = context

  // Drill each hole into the visible half, not just a translucent negative volume seen through
  // the surface. A bore the drill declines keeps its negative volume, so one failed connector
  // cannot silently lose its hole or corrupt the whole piece.
  const bores = connectorBoresForSide(connectors, axis, half.side)
  const { soup: cutSoup, drilled } = drillBoresIntoHalf(
    half.soup,
    bores.map((bore) => bore.soup),
    axis,
    offset,
    half.side,
    half.capCount
  )
  const drilledConnectors = new Set(
    bores.filter((_, index) => drilled[index]).map((bore) => bore.connectorIndex)
  )

  // Paint is found by where each triangle lies on the uncut object, so it is carried across here,
  // while the half is still where the cut left it. Everything after keeps the triangle order.
  const painted = context.paint
    ? await carryPaint(cutSoup, context.paint.sources, context.paint.filamentId, run)
    : { soup: cutSoup, paint: {}, coarsened: false }
  const soup = painted.soup

  // Preserve the original world XY centre before rotating. Orient before rebasing so the new
  // resting face is floored; helpers are assigned to a side in the original cut frame below.
  const placement = triangleSoupXYCenter(soup)
  orientCutHalfSoup(soup, axis, half.side, half.orientation)
  const { offset: rebaseOffset } = rebaseTriangleSoup(soup)
  // Last, on the exact triangles the file is written from: staging drops collapsed ones.
  const staged = withoutCollapsedTriangles(soup, painted.paint)
  const stagedImport = await stageCutSoup(importStore, staged.soup, `${context.instanceName} (${half.suffix})`, 'object')

  // BambuStudio carries each helper whole onto every half it overlaps. Stage it as a part at
  // identity: object normalization would recenter the already transformed soup away from the cut.
  const carried = await Promise.all(helperVolumes
    .filter((volume) => helperVolumeCutSides(volume.soup, axis, offset)[half.side])
    .map(async (volume) => {
      const carriedSoup = shiftTriangleSoup(
        orientCutHalfSoup(volume.soup.slice(), axis, half.side, half.orientation),
        rebaseOffset
      )
      const stagedVolume = await stageCutSoup(importStore, carriedSoup, volume.name, 'part')
      return { volume, importId: stagedVolume.importId, soup: carriedSoup }
    }))

  const stagedConnectorParts = await Promise.all(connectors.map(async (connector, index) => {
    // A successfully drilled bore has no remaining negative volume to stage. Decide per
    // connector so a skipped bore still receives its matching negative part.
    if (drilledConnectors.has(index)) return null
    const volumes = connectorVolumes(connector, axis)
    const side = half.side === 'upper' ? volumes.upper : volumes.lower
    const connectorSoup = shiftTriangleSoup(
      orientCutHalfSoup(side.soup.slice(), axis, half.side, half.orientation),
      rebaseOffset
    )
    const name = `Connector-${index + 1}`
    const stagedPart = await stageCutSoup(importStore, connectorSoup, name, 'part')
    return { importId: stagedPart.importId, subtype: side.subtype, name, soup: connectorSoup, connector }
  }))
  const connectorParts = stagedConnectorParts.filter((part): part is NonNullable<typeof part> => part !== null)

  // The extents are measured after orientation and rebase for the bed clamp in EditorView.
  let halfWidth = 0
  let halfDepth = 0
  for (let index = 0; index < soup.length; index += 3) {
    halfWidth = Math.max(halfWidth, Math.abs(soup[index]!))
    halfDepth = Math.max(halfDepth, Math.abs(soup[index + 1]!))
  }
  return {
    import: stagedImport, paint: staged.paint, coarsened: painted.coarsened,
    placement, halfWidth, halfDepth, carried, connectorParts
  }
}

/** Stage loose dowel pins as printable objects beside the halves. */
export async function stageCutDowelPins(context: CutStagingContext): Promise<Array<{ staged: StagedImport; name: string }>> {
  const dowels = context.connectors.filter((connector) => connector.type === 'dowel')
  return Promise.all(dowels.map(async (connector, index) => {
    const soup = connectorVolumes(connector, context.axis).pin!
    rebaseTriangleSoup(soup)
    const name = `${context.instanceName} (dowel ${index + 1})`
    const staged = await stageCutSoup(context.importStore, soup, name, 'object')
    return { staged, name }
  }))
}
