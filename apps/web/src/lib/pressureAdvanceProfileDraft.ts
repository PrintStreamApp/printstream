/**
 * The rules for a pressure advance profile typed into the slot dialog, taken from Bambu Studio's
 * calibration history (`CaliHistoryDialog.cpp`, `CalibUtils::validate_input_*`): what a name and a
 * K value have to look like, which stored profile a name collides with, and which listed profile is
 * the one that was just saved.
 */
import {
  isPressureAdvanceProfileKValue,
  PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH,
  type PrinterPressureAdvanceProfile
} from '@printstream/shared'

/** The K values of two profiles this close are the same value: printers report six decimals, the dialog shows three. */
const K_VALUE_TOLERANCE = 0.0005

export interface PressureAdvanceProfileDraft {
  name: string
  /** The K value as typed. */
  kValue: string
}

/** What is wrong with a draft, per field. Null means the field can be saved. */
export interface PressureAdvanceDraftProblems {
  name: 'missing' | 'too-long' | 'taken' | null
  kValue: 'missing' | 'out-of-range' | null
}

/** The other profile that already has the draft's name. Listed profiles all belong to one nozzle and filament. */
export function profileWithSameName(
  name: string,
  profiles: readonly PrinterPressureAdvanceProfile[],
  editedCaliIdx: number | null
): PrinterPressureAdvanceProfile | null {
  const wanted = name.trim()
  return profiles.find((profile) => profile.caliIdx !== editedCaliIdx && profile.name?.trim() === wanted) ?? null
}

/**
 * Check a draft before it is sent to the printer.
 *
 * `editedCaliIdx` is the profile being edited, or null for a new one. A name that is taken is only a
 * problem for an edit: a new profile may replace the one that has it, after a question.
 */
export function pressureAdvanceDraftProblems(
  draft: PressureAdvanceProfileDraft,
  profiles: readonly PrinterPressureAdvanceProfile[],
  editedCaliIdx: number | null
): PressureAdvanceDraftProblems {
  const name = draft.name.trim()
  const kValue = draft.kValue.trim()

  let nameProblem: PressureAdvanceDraftProblems['name'] = null
  if (name === '') nameProblem = 'missing'
  else if (name.length > PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH) nameProblem = 'too-long'
  else if (editedCaliIdx !== null && profileWithSameName(name, profiles, editedCaliIdx)) nameProblem = 'taken'

  let kValueProblem: PressureAdvanceDraftProblems['kValue'] = null
  if (kValue === '') kValueProblem = 'missing'
  else if (!isPressureAdvanceProfileKValue(Number(kValue))) kValueProblem = 'out-of-range'

  return { name: nameProblem, kValue: kValueProblem }
}

/**
 * Find a profile that was just saved in the printer's new list, or null while it is not there yet.
 *
 * An edited profile normally keeps its index. A new one gets the next free index, so of several
 * matches the highest is the newest.
 */
export function findSavedPressureAdvanceProfile(
  profiles: readonly PrinterPressureAdvanceProfile[],
  saved: { filamentId: string; name: string; kValue: number; replacedCaliIdx: number | null }
): PrinterPressureAdvanceProfile | null {
  const matches = profiles.filter((profile) => profile.filamentId === saved.filamentId
    && profile.name?.trim() === saved.name
    && Math.abs(profile.kValue - saved.kValue) < K_VALUE_TOLERANCE)

  return matches.find((profile) => profile.caliIdx === saved.replacedCaliIdx)
    ?? matches.sort((left, right) => right.caliIdx - left.caliIdx)[0]
    ?? null
}
