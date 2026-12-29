/**
 * Loads one plate's G-code for the preview, and refuses a plate this device cannot show.
 *
 * Library files come from the API, the public editor's result from the archive the tab already
 * holds. Both are measured BEFORE they are read into a preview, which is what uses the memory. Both
 * hand over bytes nobody else holds, because the reader gives them to its worker.
 * What the device can show is `gcodePreviewLimit.ts`; the limit no device passes, and the reason
 * for having one, are in `@printstream/shared`'s `gcode-preview-limits.ts`.
 */
import { GCODE_PREVIEW_MAX_MEGABYTES } from '@printstream/shared'
import { tr } from '../../../localization/i18n'
import type { GcodePreviewLimit } from './gcodePreviewLimit'
import { readInMemoryPlateGcode, type InMemoryGcodePreviewSource } from './inMemoryGcodePreview'
import { fetchModelBytes, ModelFetchStatusError } from './modelFetch'

const BYTES_PER_MEGABYTE = 1024 * 1024
const PAYLOAD_TOO_LARGE = 413

/** The refusal of a plate that no device can show. */
function tooLargeForAnyDeviceError(): Error {
  return new Error(tr('error.library.plate-gcode-too-large', { megabytes: GCODE_PREVIEW_MAX_MEGABYTES }))
}

/** The refusal of a plate over this device's limit, naming a device that could show it, if one can. */
function tooLargeForDeviceError({ megabytes, isPhoneOrTablet }: GcodePreviewLimit): Error {
  if (megabytes >= GCODE_PREVIEW_MAX_MEGABYTES) return tooLargeForAnyDeviceError()
  return new Error(isPhoneOrTablet
    ? tr('editor.preview.gcode-too-large-for-device', { megabytes })
    : tr('editor.preview.gcode-too-large-for-memory', { megabytes }))
}

function isOverMegabytes(byteLength: number, megabytes: number): boolean {
  return byteLength > megabytes * BYTES_PER_MEGABYTE
}

/**
 * Download a library plate's G-code, stopping as soon as it is known to be over the limit.
 *
 * @throws the refusal when the plate is too large, or the download's own error
 */
export async function fetchPlateGcode(url: string, signal: AbortSignal, limit: GcodePreviewLimit): Promise<Uint8Array> {
  const download = new AbortController()
  const stop = () => download.abort(signal.reason)
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })

  let isTooLarge = false
  try {
    const bytes = await fetchModelBytes(
      url,
      { credentials: 'include', signal: download.signal },
      undefined,
      undefined,
      undefined,
      ({ loadedBytes, totalBytes }) => {
        if (isTooLarge || !isOverMegabytes(Math.max(loadedBytes, totalBytes ?? 0), limit.megabytes)) return
        isTooLarge = true
        download.abort()
      }
    )
    if (isTooLarge) throw tooLargeForDeviceError(limit)
    return bytes
  } catch (error) {
    const isRefusedByApi = error instanceof ModelFetchStatusError && error.status === PAYLOAD_TOO_LARGE
    // Over the API's limit no device can show it, so that message names the larger limit.
    if (isRefusedByApi) throw tooLargeForAnyDeviceError()
    throw isTooLarge ? tooLargeForDeviceError(limit) : error
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Read a plate's G-code from a result this tab holds.
 *
 * @throws the refusal when the plate is too large, or an error when it has no G-code
 */
export function readHeldPlateGcode(source: InMemoryGcodePreviewSource, plateIndex: number, limit: GcodePreviewLimit): Uint8Array {
  const entryPath = source.project.index.plates.find((entry) => entry.index === plateIndex)?.gcodeFile
  const byteLength = entryPath ? source.project.archive.entryBytes(entryPath)?.byteLength ?? 0 : 0
  if (isOverMegabytes(byteLength, GCODE_PREVIEW_MAX_MEGABYTES)) throw tooLargeForAnyDeviceError()
  if (isOverMegabytes(byteLength, limit.megabytes)) throw tooLargeForDeviceError(limit)
  return readInMemoryPlateGcode(source, plateIndex)
}
