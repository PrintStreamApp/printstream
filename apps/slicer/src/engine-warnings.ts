/**
 * Collects the non-fatal warnings the slicing engine raises during a slice, so the result can show
 * them. A slice that warns still succeeded: nothing here can fail or delay one.
 *
 * WHERE THE ENGINE WRITES THEM (BambuStudio `src/BambuStudio.cpp`, tag v02.09.02.65). No single
 * channel has them all, so every one is read and the copies are merged:
 *
 * - The `--pipe` FIFO gets every warning as a `{"plate_index":N,...,"warning":"..."}` frame
 *   (`cli_callback_mgr_t::notify`), including the validation warnings, which are joined with
 *   newlines into one frame at 4 percent. It is the widest channel but a lossy one: a frame is
 *   formatted into a 512 byte buffer, so a long warning is cut mid-string with no closing quote or
 *   newline, and the one pending-message slot lets the next progress update overwrite a warning
 *   before it is written.
 * - The console log (we run `--debug 2`) gets `got warnings: <validation warnings>` and, per plate,
 *   `plate N: found NON_CRITICAL slicing warnings: <text>` or `plate N: found slicing warnings:
 *   <text>, no_check=B`. Complete text, on several lines when the warning has several, but only for
 *   warnings with a notification type. The untyped ones (layer heights reset, shrinkage or XY
 *   compensation skipped on a painted object) reach the pipe alone, so they are lost where the
 *   pipe is off (`SLICER_ENABLE_PIPE_PROGRESS`, on by default) or the engine has none (it is
 *   Linux-only in BambuStudio).
 * - `result.json` keeps `sliced_plates[].warning_message`: the LAST typed warning of a plate only.
 * - `Metadata/slice_info.config` in the output has `<warning msg="code" .../>` per plate. These are
 *   different warnings (timelapse and nozzle advice) written as codes, never the texts above.
 *
 * The text is untrusted engine output that can quote the user's object names and paths from the
 * slicer's work folder. It is stripped of control characters and paths, bounded in length and
 * count, and only ever handed on as data for the web to render as text.
 *
 * The result travels in the `X-PrintStream-Metadata` response header beside the estimates. The API
 * reads that response through undici, whose header limit is Node's `http.maxHeaderSize` (16 KiB for
 * all headers together), and the progress lines header may take 8 KiB of it. So the list is also
 * held to a byte budget, sized from what the rest of the metadata already uses. What does not fit
 * is counted, never silently dropped. `apps/api/src/lib/slicer-client.test.ts` sends the worst case
 * over a real connection.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  SLICE_ENGINE_WARNING_MAX_COUNT,
  SLICE_ENGINE_WARNING_MAX_TEXT_LENGTH,
  renderText,
  type LocalizedText,
  type SliceEngineWarning
} from '@printstream/shared'
import { collapseWhitespace, recogniseEngineWarningText, sliceInfoWarningMessage, TIMELAPSE_RECORDING_CODES } from './engine-warning-catalog.js'

/** The channels a CLI run is read on. The console streams are kept apart so their lines never mix. */
export type EngineOutputChannel = 'stdout' | 'stderr' | 'pipe'

/**
 * Metadata JSON that fits the response header beside a full progress-lines header: 16 KiB, less
 * the 8 KiB progress lines and the small headers, less base64url's one third, with about 1 KiB to
 * spare (see the file header).
 */
export const SLICE_METADATA_JSON_BUDGET_BYTES = 5_000
/** Most of that budget the warnings may take, however small the rest of the metadata is. */
export const MAX_ENGINE_WARNINGS_JSON_BYTES = 3_200
/** Raw warning texts kept while a slice runs; far above what a real project raises. */
const MAX_RAW_WARNINGS = 200
/** Longest raw warning text kept before recognition (the joined validation warnings fit easily). */
const MAX_RAW_TEXT_LENGTH = 2_000
/** A partial line longer than this is not a warning line; drop it rather than grow without limit. */
const MAX_PENDING_LINE_LENGTH = 16 * 1024
/** Continuation lines one console warning may span (the engine lists at most five ranges per object). */
const MAX_CONTINUATION_LINES = 40
/** Largest result JSON read for `warning_message`. */
const MAX_RESULT_JSON_BYTES = 4 * 1024 * 1024

/** Boost.Log's line prefix, `[2026-12-19 03:55:40.643760] [0x...] [warning] `. */
const LOG_LINE_PREFIX = /^\[\d{4}-\d{2}-\d{2} [^\]]*\]\s*\[[^\]]*\]\s*\[[a-z]+\]/iu
/** Validation warnings: everything after the marker, continued on the following bare lines. */
const VALIDATION_WARNINGS_MARKER = /got warnings:\s*(.*)$/u
/** A slicing warning of one plate, in both the non-critical and the critical wording. */
const PLATE_WARNING_MARKER = /plate (\d+): found (?:NON_CRITICAL )?slicing warnings:\s*(.*)$/u
/** The critical wording appends the engine's own flag to the text; it is not part of the warning. */
const NO_CHECK_SUFFIX = /,\s*no_check=\d+\s*$/u
/** Where a progress frame starts: nlohmann writes keys sorted, so one of these two comes first. */
const PIPE_FRAME_START = /\{"(?:message|plate_count)"\s*:/gu
/** A warning frame cut off by the engine's 512 byte buffer: no closing quote, so no valid JSON. */
const CUT_WARNING_FRAME = /"warning"\s*:\s*"(.*)$/su
const FRAME_PLATE_INDEX = /"plate_index"\s*:\s*(\d+)/u

/** One warning text as read off a channel, before recognition. */
interface RawEngineWarning {
  plate: number | null
  text: string
  /** Cut off by the pipe's buffer, so it may be the start of a warning another channel has whole. */
  cut: boolean
}

/** A console warning still being read: its first line arrived, more may follow. */
interface OpenConsoleWarning {
  plate: number | null
  lines: string[]
}

/** Per-stream line state. Console streams also track the warning their next lines continue. */
interface ChannelState {
  pending: string
  open: OpenConsoleWarning | null
}

/** A `<warning>` code read from the packaged slice info. */
interface SliceInfoCode {
  plate: number | null
  code: string
}

/**
 * Reads one slice job's engine output as it streams and returns the warnings at the end.
 *
 * Fed incrementally on purpose: the buffers kept for failure reporting are tail-capped, and the
 * validation warnings are among the first things the engine prints.
 */
export class EngineWarningCollector {
  private readonly raw: RawEngineWarning[] = []
  private readonly codes: SliceInfoCode[] = []
  private readonly channels = new Map<EngineOutputChannel, ChannelState>()
  private readonly privatePaths: string[]
  private fallbackPlate: number | null = null

  /** @param privatePaths Folders whose paths must never be shown, such as the job's work folder. */
  constructor(privatePaths: readonly string[] = []) {
    // Longest first, so a nested folder is removed before the folder that contains it.
    this.privatePaths = privatePaths.filter((entry) => entry.length > 1).sort((a, b) => b.length - a.length)
  }

  /**
   * Start reading a new CLI run. `plate` is the plate that run slices, used when a channel does not
   * name one; pass null when the run slices several.
   */
  beginRun(plate: number | null): void {
    this.endRun()
    this.fallbackPlate = plate != null && plate > 0 ? plate : null
  }

  /** Forget everything read so far: the slice starts over, and the new runs say it all again. */
  startOver(): void {
    this.endRun()
    this.raw.length = 0
    this.codes.length = 0
  }

  /** Read a chunk of engine output. Never throws: a warning is not worth a failed slice. */
  noteOutput(channel: EngineOutputChannel, chunk: string): void {
    try {
      const state = this.channelState(channel)
      const lines = (state.pending + chunk).split(/\r?\n/u)
      const partial = lines.pop() ?? ''
      state.pending = partial.length > MAX_PENDING_LINE_LENGTH ? '' : partial
      for (const line of lines) this.readLine(channel, state, line)
      // The engine writes one log record in one piece, so a warning's later lines arrive with its
      // first. Once a chunk ends on a line break the record is over: closing here keeps an
      // unrelated bare line that some library prints later from being read as part of the warning
      // (at `--debug 2` the next log line, the only other end marker, can be minutes away).
      if (!state.pending) this.closeOpenWarning(state)
    } catch (error) {
      console.warn(`[slicer] Could not read engine warnings: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Add the plates' `warning_message` from a parsed CLI result JSON (anything else is ignored). */
  noteResultJson(data: unknown): void {
    const plates = (data as { sliced_plates?: unknown } | null)?.sliced_plates
    if (!Array.isArray(plates)) return
    for (const plate of plates) {
      const entry = plate as { id?: unknown; warning_message?: unknown } | null
      if (typeof entry?.warning_message !== 'string') continue
      const id = typeof entry.id === 'number' && Number.isInteger(entry.id) && entry.id > 0 ? entry.id : this.fallbackPlate
      this.addRaw(id, entry.warning_message, false)
    }
  }

  /** Add the `<warning>` codes of a packaged `Metadata/slice_info.config`. */
  noteSliceInfo(sliceInfoXml: string): void {
    for (const plateBlock of sliceInfoXml.matchAll(/<plate\b[^>]*>(.*?)<\/plate>/gsu)) {
      const body = plateBlock[1] ?? ''
      const index = Number.parseInt(/<metadata\s+key="index"\s+value="(\d+)"/u.exec(body)?.[1] ?? '', 10)
      for (const warning of body.matchAll(/<warning\b([^>]*)\/?>/gu)) {
        const attributes = warning[1] ?? ''
        const code = /\bmsg\s*=\s*"([^"]*)"/u.exec(attributes)?.[1]?.trim()
        if (!code || TIMELAPSE_RECORDING_CODES.has(code) || this.codes.length >= MAX_RAW_WARNINGS) continue
        this.codes.push({
          plate: Number.isInteger(index) && index > 0 ? index : null,
          code
        })
      }
    }
  }

  /**
   * Everything collected, merged across channels, recognised where possible, and bounded.
   * `omitted` counts the warnings that did not fit the bounds.
   *
   * @param maxJsonBytes Serialized size the list may take; see {@link engineWarningsByteBudget}.
   */
  collect(maxJsonBytes: number = MAX_ENGINE_WARNINGS_JSON_BYTES): { warnings: SliceEngineWarning[]; omitted: number } {
    this.endRun()
    const merged = dedupeWarnings([
      ...mergeRawWarnings(this.raw).flatMap(recogniseRawWarning),
      ...this.codes.map(describeSliceInfoCode)
    ])
    return boundWarnings(sortByPlate(merged), maxJsonBytes)
  }

  private channelState(channel: EngineOutputChannel): ChannelState {
    let state = this.channels.get(channel)
    if (!state) {
      state = { pending: '', open: null }
      this.channels.set(channel, state)
    }
    return state
  }

  /** Finish whatever the current run left half-read: a last line with no newline, an open warning. */
  private endRun(): void {
    for (const [channel, state] of this.channels) {
      if (state.pending) this.readLine(channel, state, state.pending)
      this.closeOpenWarning(state)
    }
    this.channels.clear()
  }

  private readLine(channel: EngineOutputChannel, state: ChannelState, line: string): void {
    if (channel === 'pipe') this.readPipeLine(line)
    else this.readConsoleLine(state, line)
  }

  /**
   * One console line. A warning starts on a log line and runs over the bare lines that follow it,
   * until the next log line or progress frame, the engine's own end flag, or the end of the chunk
   * it arrived in (see `noteOutput`).
   */
  private readConsoleLine(state: ChannelState, rawLine: string): void {
    const line = rawLine.trimEnd()
    const isLogLine = LOG_LINE_PREFIX.test(line)

    if (state.open && !isLogLine && !line.startsWith('{')) {
      if (line.trim() && state.open.lines.length < MAX_CONTINUATION_LINES) state.open.lines.push(line)
      if (NO_CHECK_SUFFIX.test(line)) this.closeOpenWarning(state)
      return
    }
    this.closeOpenWarning(state)
    if (!isLogLine) return

    const plateWarning = PLATE_WARNING_MARKER.exec(line)
    if (plateWarning) {
      state.open = { plate: this.framePlate(Number.parseInt(plateWarning[1] ?? '', 10)), lines: [plateWarning[2] ?? ''] }
      // The critical wording ends with the engine's flag, so a one-line warning is already whole.
      if (NO_CHECK_SUFFIX.test(line)) this.closeOpenWarning(state)
      return
    }
    const validationWarnings = VALIDATION_WARNINGS_MARKER.exec(line)
    if (validationWarnings) {
      state.open = { plate: this.fallbackPlate, lines: [validationWarnings[1] ?? ''] }
    }
  }

  private closeOpenWarning(state: ChannelState): void {
    const open = state.open
    if (!open) return
    state.open = null
    this.addRaw(open.plate, open.lines.join('\n').replace(NO_CHECK_SUFFIX, ''), false)
  }

  /** One pipe line: usually one frame, but a cut frame has the next one glued to its end. */
  private readPipeLine(line: string): void {
    const starts = [...line.matchAll(PIPE_FRAME_START)].map((match) => match.index)
    if (starts.length === 0) starts.push(0)
    for (const [position, start] of starts.entries()) {
      this.readPipeFrame(line.slice(start, starts[position + 1] ?? line.length))
    }
  }

  private readPipeFrame(frame: string): void {
    if (!frame.includes('"warning"')) return
    const whole = parseJsonObject(frame)
    if (whole) {
      if (typeof whole.warning === 'string') this.addRaw(this.framePlate(whole.plate_index), whole.warning, false)
      return
    }
    const cutText = CUT_WARNING_FRAME.exec(frame)?.[1]
    if (cutText == null) return
    const plateIndex = Number.parseInt(FRAME_PLATE_INDEX.exec(frame)?.[1] ?? '', 10)
    this.addRaw(this.framePlate(plateIndex), decodeCutJsonString(cutText), true)
  }

  /** The engine numbers plates from 1; 0 means it had not set one yet. */
  private framePlate(plateIndex: unknown): number | null {
    return Number.isSafeInteger(plateIndex) && (plateIndex as number) > 0 ? plateIndex as number : this.fallbackPlate
  }

  private addRaw(plate: number | null, value: string, cut: boolean): void {
    if (this.raw.length >= MAX_RAW_WARNINGS) return
    const cleaned = sanitizeEngineText(value, this.privatePaths).slice(0, MAX_RAW_TEXT_LENGTH)
    if (cleaned) this.raw.push({ plate, text: cleaned, cut })
  }
}

/**
 * Add every channel's warnings for a finished slice and return the fields to merge into its
 * metadata; an empty object when the engine raised none. Reads the CLI's result JSON from
 * `workDir` itself, because that file is optional and named by the engine.
 */
export async function finishEngineWarnings(input: {
  collector: EngineWarningCollector
  workDir: string
  /** The packaged `Metadata/slice_info.config`, when the output has one. */
  sliceInfoXml: string | null
  /** Serialized size of the metadata the warnings will travel with, which shares their header. */
  otherMetadataJsonBytes?: number
}): Promise<{ engineWarnings?: SliceEngineWarning[]; engineWarningsOmitted?: number }> {
  try {
    for (const data of await readResultJsonFiles(input.workDir)) input.collector.noteResultJson(data)
    if (input.sliceInfoXml) input.collector.noteSliceInfo(input.sliceInfoXml)
    const { warnings, omitted } = input.collector.collect(engineWarningsByteBudget(input.otherMetadataJsonBytes ?? 0))
    return {
      ...(warnings.length > 0 ? { engineWarnings: warnings } : {}),
      ...(omitted > 0 ? { engineWarningsOmitted: omitted } : {})
    }
  } catch (error) {
    console.warn(`[slicer] Could not collect engine warnings: ${error instanceof Error ? error.message : String(error)}`)
    return {}
  }
}

/**
 * How many bytes of JSON the warnings may take beside metadata of the given size: what is left of
 * the header's room, up to a ceiling. No floor on purpose: where the estimates already fill the
 * header, a warning must not be what tips a finished slice into a transport failure, so the
 * warnings are only counted (`engineWarningsOmitted`) and the result says there were some.
 */
export function engineWarningsByteBudget(otherMetadataJsonBytes: number): number {
  const remaining = SLICE_METADATA_JSON_BUDGET_BYTES - otherMetadataJsonBytes
  return Math.min(MAX_ENGINE_WARNINGS_JSON_BYTES, Math.max(0, remaining))
}

/** Every parseable JSON file the CLI left in the work folder (its result JSON is one of them). */
async function readResultJsonFiles(workDir: string): Promise<unknown[]> {
  const parsed: unknown[] = []
  const entries = await readdir(workDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue
    const filePath = path.join(workDir, entry.name)
    try {
      if ((await stat(filePath)).size > MAX_RESULT_JSON_BYTES) continue
      parsed.push(JSON.parse(await readFile(filePath, 'utf8')))
    } catch { /* not the result JSON, or unreadable: nothing to add */ }
  }
  return parsed
}

/** A terminal formatting code: the escape character, then its parameters and a letter. */
const TERMINAL_CODE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'gu')

/**
 * Make engine text safe and plain to show: no control characters, no paths, one space per gap.
 * A path keeps only its file name, which is what the sentence was pointing at.
 */
export function sanitizeEngineText(value: string, privatePaths: readonly string[] = []): string {
  let cleaned = value
  for (const privatePath of privatePaths) cleaned = cleaned.replaceAll(`${privatePath}/`, '').replaceAll(privatePath, '')
  return collapseWhitespace(
    cleaned
      // Terminal colour codes, whole: dropping only their first character leaves `[31m` behind.
      .replace(TERMINAL_CODE, '')
      // Characters that hide text or change the direction it reads in.
      .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu, '')
      // Line breaks become spaces; every other control character, and the mark a decoder leaves
      // for a character the pipe cut in half, is dropped.
      .replace(/[\r\n\t]+/gu, ' ')
      .replace(/[\p{Cc}\ufffd]/gu, '')
      // POSIX path of two or more segments. Not `inner/outer` or a URL: it must start a token. A URL's
      // own slashes are told apart by their pair, so a path right after a colon is still a path.
      .replace(/(?<![\w./-])(?<!:\/)\/(?!\/)(?:[^\s"'<>:,;()/]+\/)+([^\s"'<>:,;()/]*)/gu, '$1')
      // Windows path with a drive letter.
      .replace(/\b[A-Za-z]:\\(?:[^\s"'<>:,;()\\]+\\)*([^\s"'<>:,;()\\]*)/gu, '$1')
  )
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** The readable start of a JSON string the engine cut off, dropping a half-written escape. */
function decodeCutJsonString(body: string): string {
  const withoutBrokenEscape = body.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/u, '')
  try {
    return JSON.parse(`"${withoutBrokenEscape}"`) as string
  } catch {
    return withoutBrokenEscape.replace(/\\n/gu, '\n').replace(/\\"/gu, '"')
  }
}

/** Whether two warnings can be about the same plate: equal, or one channel did not say. */
function platesAgree(a: number | null, b: number | null): boolean {
  return a == null || b == null || a === b
}

/**
 * One copy of each raw text. The same warning arrives on several channels, so identical texts
 * merge (keeping the plate when only one copy names it), and a text that another copy starts with is
 * dropped: the pipe cuts long texts, and a log record can reach us in two reads and lose its end.
 */
function mergeRawWarnings(raw: readonly RawEngineWarning[]): RawEngineWarning[] {
  const kept: Array<{ entry: RawEngineWarning; order: number }> = []
  // Whole texts first and longest first, so a cut copy always meets its full text already kept.
  const ordered = raw
    .map((entry, order) => ({ entry: { ...entry }, order }))
    .sort((a, b) => Number(a.entry.cut) - Number(b.entry.cut) || b.entry.text.length - a.entry.text.length || a.order - b.order)

  for (const candidate of ordered) {
    const { entry } = candidate
    const match = kept.find(({ entry: other }) => {
      if (!platesAgree(other.plate, entry.plate)) return false
      return other.text.startsWith(entry.text)
    })
    if (match) {
      match.entry.plate ??= entry.plate
      // The engine raised it when its first copy arrived, whichever channel that was.
      match.order = Math.min(match.order, candidate.order)
      continue
    }
    kept.push(candidate)
  }

  // Back in the order the engine raised them.
  return kept.sort((a, b) => a.order - b.order).map(({ entry }) => entry)
}

/** A raw text as the warnings to show: each recognised one, then any remainder as written. */
function recogniseRawWarning(raw: RawEngineWarning): SliceEngineWarning[] {
  const { messages, rest } = recogniseEngineWarningText(raw.text)
  const warnings: SliceEngineWarning[] = messages.map((message) => recognisedWarning(raw.plate, message))
  if (rest) warnings.push({ plate: raw.plate, text: boundText(raw.cut ? `${rest}...` : rest) })
  return warnings
}

function describeSliceInfoCode(code: SliceInfoCode): SliceEngineWarning {
  const message = sliceInfoWarningMessage(code.code)
  if (message) return recognisedWarning(code.plate, message)
  return { plate: code.plate, text: boundText(sanitizeEngineText(code.code)) || 'warning' }
}

/**
 * A warning we have catalog text for. Its English travels beside the key, as it does for a progress
 * line, so a reader whose build does not know the key (a stored result outlives a renamed key)
 * still gets the sentence rather than nothing.
 */
function recognisedWarning(plate: number | null, message: LocalizedText): SliceEngineWarning {
  return { plate, text: boundText(renderText('en-US', message)), message }
}

/** Engine wording cut to the length the contract allows, marked when it was cut. */
function boundText(value: string): string {
  if (value.length <= SLICE_ENGINE_WARNING_MAX_TEXT_LENGTH) return value
  return `${value.slice(0, SLICE_ENGINE_WARNING_MAX_TEXT_LENGTH - 3)}...`
}

/** What makes two warnings the same one: the catalog text with its values, or the engine wording. */
function warningIdentity(warning: SliceEngineWarning): string {
  return warning.message ? `m:${stableMessageKey(warning.message)}` : `t:${(warning.text ?? '').toLowerCase()}`
}

function stableMessageKey(message: LocalizedText): string {
  return JSON.stringify([message.key, Object.entries(message.params ?? {}).sort(([a], [b]) => a.localeCompare(b))])
}

/** No repeats: one of each warning per plate, and no unplaced copy of a warning a plate already has. */
function dedupeWarnings(warnings: readonly SliceEngineWarning[]): SliceEngineWarning[] {
  const placed = new Set(warnings.filter((warning) => warning.plate != null).map(warningIdentity))
  const seen = new Set<string>()
  return warnings.filter((warning) => {
    const identity = warningIdentity(warning)
    if (warning.plate == null && placed.has(identity)) return false
    const key = `${warning.plate ?? 0}|${identity}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Warnings about no particular plate first, then plate by plate, otherwise in the engine's order. */
function sortByPlate(warnings: readonly SliceEngineWarning[]): SliceEngineWarning[] {
  return warnings
    .map((warning, order) => ({ warning, order }))
    .sort((a, b) => (a.warning.plate ?? 0) - (b.warning.plate ?? 0) || a.order - b.order)
    .map((entry) => entry.warning)
}

/** Keep the list within the count and byte budget, counting what is left out. */
function boundWarnings(warnings: readonly SliceEngineWarning[], maxJsonBytes: number): { warnings: SliceEngineWarning[]; omitted: number } {
  const kept: SliceEngineWarning[] = []
  let bytes = 2
  for (const warning of warnings) {
    const size = Buffer.byteLength(JSON.stringify(warning), 'utf8') + 1
    if (kept.length >= SLICE_ENGINE_WARNING_MAX_COUNT || bytes + size > maxJsonBytes) break
    kept.push(warning)
    bytes += size
  }
  return { warnings: kept, omitted: warnings.length - kept.length }
}
