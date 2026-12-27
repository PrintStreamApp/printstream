/**
 * The engine warnings PrintStream recognises, and what it says instead.
 *
 * OWNS: turning BambuStudio's own English warning into catalog text in our wording, which names the
 * setting to change where there is one. The collector (`engine-warnings.ts`) owns reading the
 * warnings off the engine's channels; this file only reads one warning's text.
 *
 * The engine writes two vocabularies. Slicing and validation warnings are English sentences (the
 * CLI never loads a translation), some with an object name or a count in them. The packaged
 * `Metadata/slice_info.config` instead carries short codes such as
 * `not_support_traditional_timelapse`, which Bambu Studio turns into a sentence only in its GUI.
 *
 * The wording shown is ours (`slicer.warning.*`): BambuStudio's strings are AGPL and written for
 * its own screens. Each pattern names the distinctive start of a warning and lets wildcards run to
 * its end, because it must cover the whole warning (whatever a pattern leaves uncovered is shown as
 * unrecognised text) without this file reproducing the engine's sentences. A warning no pattern
 * matches is not lost: the caller shows it exactly as the engine wrote it.
 *
 * The texts are the same from v02.08.02.61 to v02.09.02.65, the tags checked; an engine that words
 * one differently simply shows its own text.
 *
 * Sources checked for the texts (tag v02.09.02.65): `src/libslic3r/Print.cpp` (`Print::validate`),
 * `PrintObject.cpp`, `PrintObjectSlice.cpp`, `GCode.cpp`, `GCode/GCodeProcessor.cpp`
 * (`update_slice_warnings`) and `src/slic3r/GUI/Plater.cpp` (`get_slice_warning_string`).
 */
import { text, type LocalizedText } from '@printstream/shared'

/** Longest object name carried into a message; a name is the user's own text and can be anything. */
const MAX_OBJECT_NAME_LENGTH = 80

/** One recognisable warning: where it is in the engine's text, and our message for it. */
interface EngineWarningRule {
  /** Global pattern over whitespace-collapsed text; capture groups feed `message`. */
  pattern: RegExp
  message: (match: RegExpExecArray) => LocalizedText
}

/** An object name as a message value: bounded, since the engine passes the user's name through. */
function objectName(raw: string | undefined): string {
  const name = (raw ?? '').trim()
  return name.length > MAX_OBJECT_NAME_LENGTH ? `${name.slice(0, MAX_OBJECT_NAME_LENGTH - 3)}...` : name
}

/** A count the engine printed, as a number the catalog can pick a plural form for. */
function count(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

/** `PrintObject::generate_support_material`: the three reasons an unsupported object is flagged. */
const NEEDS_SUPPORT_MESSAGES: Record<string, (object: string) => LocalizedText> = {
  'floating regions': (object) => text('slicer.warning.floating-regions', { object }),
  'floating cantilever': (object) => text('slicer.warning.floating-cantilever', { object }),
  'large overhangs': (object) => text('slicer.warning.large-overhangs', { object })
}

const ENGINE_WARNING_RULES: readonly EngineWarningRule[] = [
  {
    // Tree support left overhangs uncovered while "On build plate only" stops it resting on the model.
    pattern: /Unsupported overhangs were detected\.\s*Model "(.+?)" has (\d+) overhang region\(s\)\. Because "Support on build plate only"[^.]*\.[^.]*\./gu,
    message: (match) => text('slicer.warning.overhangs-need-model-support', { object: objectName(match[1]), count: count(match[2]) })
  },
  {
    pattern: /Unsupported overhangs were detected\.\s*Model "(.+?)" has (\d+) overhang region\(s\) that could not get support\.[^.]*\./gu,
    message: (match) => text('slicer.warning.overhangs-unsupported', { object: objectName(match[1]), count: count(match[2]) })
  },
  {
    pattern: /It seems object (.+?) has (floating regions|floating cantilever|large overhangs)\.[^.]*\./gu,
    message: (match) => (NEEDS_SUPPORT_MESSAGES[match[2] ?? ''] ?? NEEDS_SUPPORT_MESSAGES['large overhangs']!)(objectName(match[1]))
  },
  {
    pattern: /The variable layer height profile has been reset because[^.]*\./gu,
    message: () => text('slicer.warning.layer-heights-reset')
  },
  {
    pattern: /Shrinkage compensation does not take effect[^.]*\./gu,
    message: () => text('slicer.warning.shrinkage-skipped-painted')
  },
  {
    pattern: /An object's XY size compensation will not be used[^.]*color-painted\.(?:\s*XY Size compensation can not be combined[^.]*\.)?/gu,
    message: () => text('slicer.warning.xy-compensation-skipped-painted')
  },
  {
    // The object name ends the warning, so it runs to the end of the text.
    pattern: /An object has enabled XY Size compensation[^.]*fuzzy skin painted\.\s*XY Size compensation cannot be combined[^.]*\.\s*Object name: (.+)$/gu,
    message: (match) => text('slicer.warning.xy-compensation-skipped-fuzzy', { object: objectName(match[1]) })
  },
  {
    pattern: /Prime Tower is too close to others[^.]*\./gu,
    message: () => text('slicer.warning.prime-tower-too-close')
  },
  {
    pattern: /Prime tower is required for clumping detection;[^.]*\./gu,
    message: () => text('slicer.warning.clumping-needs-prime-tower')
  },
  {
    pattern: /Precise Z height gives the objects different layer heights,[^.]*\./gu,
    message: () => text('slicer.warning.precise-z-grows-tower')
  },
  {
    pattern: /Support enforcers are used[^.]*\.(?: Please enable support\.)?/gu,
    message: () => text('slicer.warning.enforcers-without-support')
  },
  {
    // The engine ends this one without a full stop, so a wildcard would run into the next warning.
    pattern: /Precise outer wall will be ignored unless the order of walls is set to inner\/outer\.?/gu,
    message: () => text('slicer.warning.precise-wall-ignored')
  },
  {
    // The same advice the process settings give before slicing, so the same sentence.
    pattern: /When the infill pattern is 3D Honeycomb[^.]*\.\s*It is recommended to reduce[^.]*\./gu,
    message: () => text('process.advice.noisy-infill')
  }
]

/** One whitespace run per gap, so a warning the engine wrapped over lines reads as one sentence. */
export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

/**
 * Split one piece of engine warning text into the warnings we recognise and whatever is left.
 *
 * One piece can hold several warnings: the CLI joins every validation warning into a single
 * message. `rest` is the text no rule claimed, to be shown as the engine wrote it; it is empty
 * when everything was recognised.
 */
export function recogniseEngineWarningText(raw: string): { messages: LocalizedText[]; rest: string } {
  const found: Array<{ at: number; message: LocalizedText }> = []
  let remaining = collapseWhitespace(raw)

  for (const rule of ENGINE_WARNING_RULES) {
    rule.pattern.lastIndex = 0
    const matches = [...remaining.matchAll(rule.pattern)]
    for (const match of matches) {
      found.push({ at: match.index, message: rule.message(match) })
    }
    // Blank each match out with spaces of the same length, so later positions still line up.
    remaining = remaining.replace(rule.pattern, (matched) => ' '.repeat(matched.length))
  }

  // In the order the engine wrote them, whichever rule found each.
  found.sort((a, b) => a.at - b.at)
  return { messages: found.map((entry) => entry.message), rest: collapseWhitespace(remaining) }
}

/**
 * Codes about recording a timelapse. Nearly every slice carries one, and it matters only when a print
 * is sent with timelapse on, which is the one time Bambu Studio shows it. So they are not slice
 * warnings. They are not lost: the sliced file carries them, and the print dialogs read them from its
 * index (`packages/shared/src/three-mf/timelapse-issues.ts`), also for a file sliced elsewhere.
 */
export const TIMELAPSE_RECORDING_CODES: ReadonlySet<string> = new Set([
  'not_support_traditional_timelapse',
  'not_generate_timelapse'
])

/**
 * Our message for a `<warning msg="..."/>` code in `Metadata/slice_info.config`, or null for a code
 * we do not know (the caller then shows the code itself rather than dropping the warning).
 */
export function sliceInfoWarningMessage(code: string): LocalizedText | null {
  switch (code) {
    case 'smooth_timelapse_without_prime_tower':
      return text('slicer.warning.timelapse-smooth-needs-tower')
    case 'the_actual_nozzle_hrc_smaller_than_the_required_nozzle_hrc':
      return text('slicer.warning.nozzle-too-soft')
    default:
      return null
  }
}
