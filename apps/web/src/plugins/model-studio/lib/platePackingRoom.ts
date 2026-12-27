/**
 * Where models may stand on an editor plate, read for the automatic packers: Auto-arrange, Fill bed
 * with copies and Arrange all plates.
 *
 * Joins the plate record (bed, exclude zones) and a prime tower footprint to the pure rules in
 * `plateObstacles.ts`, so the three gestures cannot come to different ideas of the usable bed.
 * Reads no scene state itself: the caller says where the tower stands, since only the viewed
 * plate's tower is drawn.
 */
import * as THREE from 'three'
import { rasterizePolygonCells, zoneRequiredNozzle } from '../editorGeometry'
import type { EditorPlate } from './editorModel'
import { computePlateObstacles, type PlateObstacles, type PlateObstacleTower } from './plateObstacles'

/** Shared clearance for the packers on a plate that prints layer by layer. */
export const PLATE_PACKING_GAP_MM = 6

/** The drawn prime tower's footprint (its size depends on the plate's materials and height), or null without one. */
export function renderedTowerFootprint(tower: THREE.Object3D | null): PlateObstacleTower | null {
  if (!tower) return null
  const center = tower.getWorldPosition(new THREE.Vector3())
  return {
    centerX: center.x,
    centerY: center.y,
    width: typeof tower.userData.towerWidth === 'number' ? tower.userData.towerWidth : 0,
    depth: typeof tower.userData.towerDepth === 'number' ? tower.userData.towerDepth : 0,
    ...(typeof tower.userData.towerBrim === 'number' ? { brim: tower.userData.towerBrim } : {})
  }
}

/**
 * The usable area and blocked cells of a plate.
 *
 * @param nozzleDemands the nozzles each model that must stay printable needs
 * @param tower the prime tower's footprint when it holds its place, null when it blocks nothing
 */
export function platePackingRoom(
  plate: Pick<EditorPlate, 'bed'>,
  nozzleDemands: ReadonlyArray<ReadonlySet<number>>,
  tower: PlateObstacleTower | null
): PlateObstacles {
  return computePlateObstacles({
    bed: plate.bed,
    zones: plate.bed.excludeAreas.map((zone) => ({
      polygon: zone.polygon,
      requiredNozzle: zoneRequiredNozzle(zone.label)
    })),
    nozzleDemands,
    primeTower: tower,
    rasterizePolygon: rasterizePolygonCells
  })
}
