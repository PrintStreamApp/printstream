/**
 * BambuStudio CLI exit codes -> user-facing explanations.
 *
 * OWNS: turning the CLI's numeric failure into a sentence a user can act on. Without this every
 * non-zero exit surfaced as a bare `Slicer CLI exited with code 232`, which reads as "something
 * broke" no matter whether the real cause was an unsupported file version, an empty plate, or an
 * out-of-memory kill.
 *
 * HOW THE CODES WORK. BambuStudio calls `flush_and_exit(ret)` with a NEGATIVE return code (the
 * `CLI_*` constants in `libslic3r/Utils.hpp`) and prints `run found error, return <N>, exit...`.
 * The process exit code is the low byte, i.e. `256 + N`, so -24 surfaces as 232, -5 as 251,
 * -17 as 239. We prefer parsing the printed `return <N>` because it is unambiguous; the exit-code
 * arithmetic is only a fallback, and is deliberately NOT applied to 134-139, which are signal
 * deaths (128 + signal) that would otherwise collide with the -117..-122 range.
 *
 * The wording here is OURS, not BambuStudio's, and lives in the catalogs (`slicer.cli-exit.*`). Its own strings are written for MakerWorld's upload
 * pipeline ("...before uploading", "Please wait until MakerWorld supports them"), which is wrong
 * and confusing in PrintStream, and copying them verbatim would lift AGPL text into this file.
 *
 * CONTRACT: the returned message always KEEPS the `Slicer CLI exited with code <exit>` prefix.
 * The API's crash classifier (`isTransientSlicerCrashExit` in `apps/api/src/lib/slicing-jobs.ts`)
 * matches that exact shape to decide whether a signal death is worth one retry with UNCHANGED
 * inputs: changing the prefix silently disables that recovery. (There was also a compatibility
 * retry keyed on this prefix, which dropped the built-in profiles the engine rejected and sliced
 * on without them; it was removed because it changed the print and reported success.)
 *
 * Source of the code list: BambuStudio `src/libslic3r/Utils.hpp` (the `CLI_*` defines) cross-checked
 * against the `cli_errors` message map in `src/BambuStudio.cpp`. New codes in a future engine simply
 * fall through to the bare prefix, so an unmapped code is never worse than the old behaviour.
 */
import { text, type LocalizedText } from '@printstream/shared'
import { sanitizeEngineText } from './engine-warnings.js'

/** BambuStudio `CLI_*` return code -> our explanation of it. */
const CLI_RETURN_CODE_MESSAGES: Record<number, LocalizedText> = {
  [-1]: text('slicer.cli-exit.code-1'),
  [-2]: text('slicer.cli-exit.code-2'),
  [-3]: text('slicer.cli-exit.code-3'),
  [-4]: text('slicer.cli-exit.code-4'),
  [-5]: text('slicer.cli-exit.code-5'),
  [-6]: text('slicer.cli-exit.code-6'),
  [-7]: text('slicer.cli-exit.code-7'),
  [-8]: text('slicer.cli-exit.code-8'),
  [-9]: text('slicer.cli-exit.code-9'),
  [-10]: text('slicer.cli-exit.code-10'),
  [-11]: text('slicer.cli-exit.code-11'),
  [-12]: text('slicer.cli-exit.code-12'),
  [-13]: text('slicer.cli-exit.code-13'),
  [-14]: text('slicer.cli-exit.code-14'),
  [-15]: text('slicer.cli-exit.code-15'),
  [-16]: text('slicer.cli-exit.code-16'),
  [-17]: text('slicer.cli-exit.code-17'),
  [-18]: text('slicer.cli-exit.code-18'),
  [-19]: text('slicer.cli-exit.code-19'),
  [-20]: text('slicer.cli-exit.code-20'),
  [-21]: text('slicer.cli-exit.code-21'),
  [-22]: text('slicer.cli-exit.code-22'),
  [-23]: text('slicer.cli-exit.code-23'),
  // -24 normally never reaches here: `formatSliceFileVersionError` produces a better message that
  // names both versions. This is the fallback if the CLI ever changes that log line.
  [-24]: text('slicer.cli-exit.code-24'),
  [-25]: text('slicer.cli-exit.code-25'),
  [-50]: text('slicer.cli-exit.code-50'),
  [-51]: text('slicer.cli-exit.code-51'),
  [-52]: text('slicer.cli-exit.code-52'),
  [-53]: text('slicer.cli-exit.code-53'),
  [-54]: text('slicer.cli-exit.code-54'),
  [-55]: text('slicer.cli-exit.code-55'),
  [-56]: text('slicer.cli-exit.code-56'),
  [-57]: text('slicer.cli-exit.code-57'),
  [-58]: text('slicer.cli-exit.code-58'),
  [-59]: text('slicer.cli-exit.code-59'),
  [-60]: text('slicer.cli-exit.code-60'),
  [-61]: text('slicer.cli-exit.code-61'),
  [-62]: text('slicer.cli-exit.code-62'),
  [-63]: text('slicer.cli-exit.code-63'),
  [-64]: text('slicer.cli-exit.code-64'),
  [-65]: text('slicer.cli-exit.code-65'),
  [-66]: text('slicer.cli-exit.code-66'),
  [-67]: text('slicer.cli-exit.code-67'),
  [-68]: text('slicer.cli-exit.code-68'),
  [-100]: text('slicer.cli-exit.code-100'),
  // Only the fallback: `formatSliceToolpathConflictError` normally lifts the two names the engine
  // reports. Deliberately does NOT single out the prime tower, which is the rarer of the causes.
  [-101]: text('slicer.cli-exit.code-101'),
  [-102]: text('slicer.cli-exit.code-102'),
  [-103]: text('slicer.cli-exit.code-103'),
  [-104]: text('slicer.cli-exit.code-104'),
  [-105]: text('slicer.cli-exit.code-105')
}

/**
 * Resolve the BambuStudio `CLI_*` return code for a finished run.
 *
 * Prefers the CLI's own `run found error, return <N>` line; falls back to `exitCode - 256`, but
 * NEVER for 134-139 (signal deaths, handled by the engine-crash formatter) or for codes outside
 * the range the CLI actually uses.
 */
export function resolveCliReturnCode(output: string, exitCode: number | null): number | null {
  const printed = output.match(/run found error,\s*return\s+(-?\d+)/i)
  if (printed?.[1]) {
    const parsed = Number(printed[1])
    if (Number.isFinite(parsed)) return parsed
  }
  if (exitCode === null) return null
  if (exitCode >= 134 && exitCode <= 139) return null
  const derived = exitCode - 256
  return derived in CLI_RETURN_CODE_MESSAGES ? derived : null
}

/**
 * The final fallback message for a non-zero CLI exit: the `Slicer CLI exited with code <N>` shape
 * the API classifies on, plus an explanation when we recognise the code, as catalog text. Each shape
 * is one whole sentence key so its English keeps the prefix exactly; the engine's last error line
 * and the rejected setting keys are the engine's own words and are inserted as written.
 */
export function formatSliceCliExitError(output: string, exitCode: number | null): LocalizedText {
  const returnCode = resolveCliReturnCode(output, exitCode)
  // A refusal the engine explained in its log gets that explanation in our words. It replaces both
  // the code's generic sentence and the engine's raw line, which would only say it twice.
  const namedRefusal = returnCode === null ? null : describeNamedRefusal(output, returnCode)
  if (namedRefusal) return describeExit(exitCode, namedRefusal)

  const detail = returnCode === null ? null : CLI_RETURN_CODE_MESSAGES[returnCode] ?? null
  const engine = extractEngineErrorLine(output)
  const rejected = returnCode === CLI_INVALID_VALUES ? extractRejectedSettingKeys(output) : []
  // -18 always has an explanation, so the rejected list is only ever appended to one.
  const named = detail && rejected.length > 0
    ? text('slicer.cli-exit.rejected-settings', { detail, settings: rejected.join(', ') })
    : detail
  const explained = describeExit(exitCode, named)
  return engine ? text('slicer.cli-exit.with-engine-line', { message: explained, engine }) : explained
}

/** The `Slicer CLI exited with code <N>` sentence, with its explanation when there is one. */
function describeExit(exitCode: number | null, detail: LocalizedText | null): LocalizedText {
  if (exitCode === null) {
    return detail ? text('slicer.cli-exit.exited-unknown-explained', { detail }) : text('slicer.cli-exit.exited-unknown')
  }
  return detail ? text('slicer.cli-exit.exited-explained', { code: exitCode, detail }) : text('slicer.cli-exit.exited', { code: exitCode })
}

/** `CLI_INVALID_VALUES_IN_3MF`: the engine refused one or more setting VALUES before slicing. */
const CLI_INVALID_VALUES = -18
/** `CLI_DATA_FILE_ERROR`: the engine could not use the project file it was given. */
const CLI_DATA_FILE_ERROR = -6
/** `CLI_SLICING_ERROR`: a plate failed to slice or export. */
const CLI_SLICING_ERROR = -100

/**
 * Refusals whose generic code text says the wrong thing, named from the engine's own log line.
 *
 * Each reuses a broader code, so the code alone misleads. The first two arrived with BambuStudio 2.9.2:
 * - Slicing every plate of a project with an empty or non `#RRGGBB(AA)` material colour exits -18
 *   ("a setting value the slicer rejects") after logging `invalid filament_colour in 3mf, index N`
 *   (`src/BambuStudio.cpp`, `find_invalid_filament_colour`). N counts from 0.
 * - A project whose `filament_extruder_variant` and `filament_self_index` lists differ in length
 *   exits -6 ("the model file could not be read"), though the file reads fine, after printing
 *   `can not find suitable filament_extruder_variant or filament_self_index` with the path of the
 *   input in the slicer's work folder, which must not be shown.
 *
 * PrintStream writes neither fault itself, so these are uploaded or damaged projects.
 * - A model with nothing on its first layer (a ball resting on a point) exits -100 after printing
 *   only `Errors`. That is all the CLI shows of a `SlicingErrors`, which is thrown in one place
 *   (`GCode::collect_layers_to_print`) and there only for this. The desktop app shows the reason.
 */
function describeNamedRefusal(output: string, returnCode: number): LocalizedText | null {
  if (returnCode === CLI_INVALID_VALUES) {
    const colourIndex = output.match(/invalid filament_colour in 3mf, index (\d+)/i)?.[1]
    if (colourIndex) return text('slicer.cli-exit.invalid-filament-colour', { slot: Number(colourIndex) + 1 })
  }
  if (returnCode === CLI_DATA_FILE_ERROR && /can not find suitable filament_extruder_variant or filament_self_index/i.test(output)) {
    return text('slicer.cli-exit.filament-lists-mismatch')
  }
  if (returnCode === CLI_SLICING_ERROR && /^Errors\s*$/mu.test(output)) {
    return text('slicer.cli-exit.empty-first-layer')
  }
  return null
}

/**
 * Which settings the engine rejected, lifted from its own report.
 *
 * The CLI runs `DynamicPrintConfig::validate` before slicing and prints every offending option to
 * stderr under a `Param values in 3mf/config error:` header, one `key: reason` per line. Without
 * those keys the message says a value is rejected and leaves the user to guess which of several
 * hundred settings it was.
 *
 * Read from the ENGINE rather than re-derived from our own option bounds on purpose. We carry
 * `min`/`max` on every option and could sweep them ourselves, but that would be a second
 * implementation of the engine's rule, free to disagree with the engine it exists to predict, and
 * it is exactly that shape of duplication that produces the defects this codebase keeps repairing.
 * The engine has already answered; this only reports the answer.
 *
 * Keys only, not the reasons: the reasons are BambuStudio's own strings, and the point here is to
 * say where to look.
 */
function extractRejectedSettingKeys(output: string): string[] {
  const keys: string[] = []
  let inBlock = false
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^Param values in 3mf\/config error:/i.test(line)) { inBlock = true; continue }
    if (!inBlock) continue
    // The block runs until anything that is not a `key: reason` pair, which is where the engine's
    // own exit logging resumes.
    const match = line.match(/^([a-z0-9_]+):\s*\S/i)
    if (!match?.[1]) break
    if (!keys.includes(match[1])) keys.push(match[1])
  }
  return keys
}

/**
 * The engine's OWN last words before it gave up: e.g. `Flush volumes matrix do not match to the
 * correct size!`.
 *
 * The generic codes (-100 above all) say "slicing failed" and nothing else, while BambuStudio
 * usually prints the actual reason a line or two earlier. Without this that reason exists only in
 * the job's output log, which means the difference between a user knowing what is wrong and a
 * maintainer going and reading 48 lines of progress JSON. Ryan hit exactly that.
 *
 * Deliberately conservative about what counts: progress JSON, `[warning]` chatter and the
 * `run found error` line itself are noise, and an unbounded tail would paste a wall of log into a
 * toast. Takes the LAST qualifying line, since the engine prints its specific complaint
 * immediately before bailing out.
 */
function extractEngineErrorLine(output: string): string | null {
  // Scans the WHOLE output, both streams. It must NOT stop at `run found error`: that line is on
  // stdout while the specific complaint often lands on stderr, and the two arrive concatenated:
  // stopping there picked the vague `found slicing or export error for partplate 1` over the
  // useful `Flush volumes matrix do not match to the correct size!` sitting in the other stream.
  let tagged: string | null = null
  let bare: string | null = null
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('{')) continue
    if (/\[warning\]/i.test(line)) continue
    if (/run found error/i.test(line)) continue
    if (/^Slicer CLI exited with code/i.test(line)) continue
    if (/\[error\]/i.test(line)) {
      // Strip the boost log prefix (`[timestamp] [thread] [error]  `) so the sentence reads plainly,
      // and the source location BambuStudio 2.9.1 added after it (`[Print.cpp:2165 process] `).
      const cleaned = line
        .replace(/^\[[^\]]*\]\s*\[[^\]]*\]\s*\[[^\]]*\]\s*/, '')
        .replace(ENGINE_SOURCE_LOCATION_PREFIX, '')
        .trim()
      if (cleaned.length > 0 && cleaned.length <= 200) tagged = cleaned
      continue
    }
    // A bare line (no log prefix at all) is the engine complaining in its own words, which is
    // consistently more specific than its tagged "something failed on plate N" counterpart.
    if (!line.startsWith('[') && line.length <= 200) bare = line
  }
  // The engine quotes paths from the slicer's work folder (the input it was handed); the reader
  // gets the file name only.
  const chosen = bare ?? tagged
  return chosen ? sanitizeEngineText(chosen) || null : null
}

/**
 * The `[File.cpp:LINE function] ` group BambuStudio 2.9.1 and later write at the start of every log
 * message (`LogStream` in `src/libslic3r/Log.cpp`). It names the engine's source, not the problem.
 */
export const ENGINE_SOURCE_LOCATION_PREFIX = /^\[[\w.+-]+\.(?:cpp|hpp|cc|c|h):\d+ [^\]]*\]\s*/
