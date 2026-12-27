/**
 * The limits of a pressure advance (flow dynamics) value and of the profiles printers store, taken from
 * Bambu Studio (`CalibUtils.cpp`). They live apart from `calibration.ts` because the printer contracts
 * need them and `calibration.ts` itself imports those contracts.
 */
export const MIN_PA_K_VALUE = 0
export const MAX_PA_K_VALUE = 2

/** The longest profile name, as in Bambu Studio's calibration history. */
export const PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH = 40

/** Whether a K value can be stored as a profile: both limits themselves are refused, as in Bambu Studio. */
export function isPressureAdvanceProfileKValue(kValue: number): boolean {
  return Number.isFinite(kValue) && kValue > MIN_PA_K_VALUE && kValue < MAX_PA_K_VALUE
}
