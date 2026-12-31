/**
 * What is worth knowing about a whole plate before slicing it, following BambuStudio's canvas
 * warnings (`GLCanvas3D::_set_warning_notification`, rules in `PartPlate.cpp`).
 *
 * Advice only: the plate still slices. Anything the engine would refuse belongs with the checks that
 * stop a slice.
 */
import {
  clashingTemperatureTypes,
  isHighTemperatureFilamentType,
  printerDetectsClumping,
  printerModelHasDirectRack,
  printerModelSchema
} from '@printstream/shared'

export type PlateAdvice = 'nothing-prints' | 'mixed-temperatures' | 'pla-with-petg' | 'pva-with-petg' | 'brittle-material' | 'no-tower' | 'unpurged-change'
  | 'unsuited-nozzle' | 'clumping-risk' | 'mix-on-one-nozzle'

export interface PlateAdviceInput {
  /** Whether each object on the plate is set to print. */
  printable: readonly boolean[]
  /** Types of the materials this plate uses ("PLA", "PETG", "PLA-S" for support material). */
  materialTypes: ReadonlySet<string>
  /** Types of the materials chosen for supports, where supports are on. */
  supportTypes: ReadonlySet<string>
  /** How many physical materials `materialTypes` are. */
  materialCount: number
  printerModel: string
  isTowerOff: boolean
  printsByObject: boolean
  hasUnpurgedChange: boolean
  /** Whether a material is on a nozzle it does not suit. See `nozzleMaterialFit.ts`. */
  hasUnsuitedNozzle: boolean
  /** Whether clumping detection is known to be off. */
  isClumpingDetectionOff: boolean
  /** Whether the plate prints with a mix of materials. */
  usesMix: boolean
  nozzleCount: number
}

/** Whether a printer can check for clumps and this material makes that worth doing. */
export function risksClumping(printerModel: string, materialType: string): boolean {
  return printerDetectsClumping(printerModel) && isHighTemperatureFilamentType(materialType)
}

/** Materials stiff enough to snap inside the tube when the toolhead works near the bed's edge. */
const BRITTLE_TYPES = ['PPS-CF', 'PPA-CF']

function swapsHotends(printerModel: string): boolean {
  const model = printerModelSchema.safeParse(printerModel)
  return model.success && printerModelHasDirectRack(model.data)
}

export function findPlateAdvice(input: PlateAdviceInput): PlateAdvice[] {
  const { printable, materialTypes, materialCount, printerModel } = input
  const advice: PlateAdvice[] = []
  if (printable.length === 0) return advice
  if (printable.every((prints) => !prints)) return ['nothing-prints']

  // First, because it is the one that can damage the printer and the panel shows only a few rows.
  // Supports count here, as they did for BambuStudio: they go through the same nozzle and chamber.
  if (clashingTemperatureTypes([...materialTypes, ...input.supportTypes]).length > 0) advice.push('mixed-temperatures')
  // Support material has a type of its own, so PLA supports under PETG do not count as a mixture.
  // BambuStudio leaves the X2D out because its two nozzles keep the materials apart.
  if (materialTypes.has('PLA') && materialTypes.has('PETG') && printerModel !== 'X2D') advice.push('pla-with-petg')
  if (materialTypes.has('PVA') && materialTypes.has('PETG')) advice.push('pva-with-petg')
  if (BRITTLE_TYPES.some((type) => materialTypes.has(type))) advice.push('brittle-material')

  // Objects printed one after another finish in their own materials, so a tower would not help them.
  const finishesObjectsInTurn = input.printsByObject && printable.length > 1
  if (materialCount > 1 && input.isTowerOff && !finishesObjectsInTurn) advice.push('no-tower')
  if (materialCount > 1 && input.hasUnpurgedChange) advice.push('unpurged-change')
  if (input.hasUnsuitedNozzle) advice.push('unsuited-nozzle')
  if (input.isClumpingDetectionOff && [...materialTypes].some((type) => risksClumping(printerModel, type))) advice.push('clumping-risk')
  // A racked printer changes hotends for each color, so it does not flush one nozzle over and over.
  if (input.usesMix && input.nozzleCount === 1 && !swapsHotends(printerModel)) advice.push('mix-on-one-nozzle')
  return advice
}

/**
 * Whether changing between two of these materials purges nothing, on any extruder.
 *
 * BambuStudio looks at every material in the project. Only those on the plate are checked here, so
 * a material nobody prints with cannot cause a warning.
 *
 * @param blocks Purge volumes per extruder, from row to column; null when the project has none.
 * @param positions Where the plate's materials stand in the project's list, from 0.
 */
export function hasUnpurgedChange(
  blocks: readonly (readonly (readonly number[])[])[] | null,
  multipliers: readonly number[],
  positions: readonly number[]
): boolean {
  if (!blocks || positions.length < 2) return false
  return blocks.some((block, extruder) => multipliers[extruder] === 0 || positions.some((from) =>
    positions.some((to) => from !== to && block[from]?.[to] === 0)))
}
