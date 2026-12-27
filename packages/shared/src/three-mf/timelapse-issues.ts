/**
 * What a sliced plate says about recording a timelapse, read from the `<warning>` entries the engine
 * writes into `Metadata/slice_info.config` (`_add_slice_info_config_file_to_archive`,
 * `bbs_3mf.cpp`). The file itself carries them, so one sliced in Bambu Studio says the same as one
 * sliced here.
 *
 * They only matter when a print is sent with timelapse on, so they travel with the plate instead of
 * joining the slice warnings. The slicer service leaves these codes out for the same reason
 * (`TIMELAPSE_RECORDING_CODES` in `apps/slicer/src/engine-warning-catalog.ts`).
 */
import type { SlicedTimelapseIssue } from '../printer-contracts.js'

/** The engine's two reasons for recording nothing (`GCodeProcessor::update_slice_warnings`). */
const NO_VIDEO_REASONS: Record<string, SlicedTimelapseIssue> = {
  '10014001': 'noVideoSpiralVase',
  '10014002': 'noVideoByObject'
}

/** One attribute of a `<warning>` tag. The engine writes `error_code ="..."`, with a space. */
function warningAttribute(attributes: string, name: 'msg' | 'error_code'): string {
  return new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'u').exec(attributes)?.[1]?.trim() ?? ''
}

function issueOfWarning(attributes: string): SlicedTimelapseIssue | null {
  switch (warningAttribute(attributes, 'msg')) {
    case 'not_support_traditional_timelapse':
      return 'surfaceMarks'
    case 'not_generate_timelapse':
      // Bambu Studio records nothing for any code of this warning, named or not.
      return NO_VIDEO_REASONS[warningAttribute(attributes, 'error_code')] ?? 'noVideo'
    case 'smooth_timelapse_without_prime_tower':
      return 'smoothNeedsTower'
    default:
      return null
  }
}

/**
 * The timelapse issues of one `<plate>` block, as a field to spread; empty when it has none. The
 * engine writes the surface warning twice, once per firmware generation, so repeats are dropped.
 */
export function plateTimelapseIssues(plateBlock: string): { timelapseIssues?: SlicedTimelapseIssue[] } {
  const issues = [...plateBlock.matchAll(/<warning\b([^>]*)>/gu)]
    .map((match) => issueOfWarning(match[1] ?? ''))
    .filter((issue): issue is SlicedTimelapseIssue => issue !== null)
  return issues.length > 0 ? { timelapseIssues: [...new Set(issues)] } : {}
}
