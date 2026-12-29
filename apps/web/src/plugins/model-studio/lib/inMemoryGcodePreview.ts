/** Browser-held sliced 3MF input for the shared G-code preview. */
import type { ClientThreeMfProject } from './clientThreeMfProject'
import { tr } from '../../../localization/i18n'

export interface InMemoryGcodePreviewSource {
  fileName: string
  project: ClientThreeMfProject
}

/**
 * Read one plate's G-code without routing the public editor's private artifact back to the API.
 *
 * Returns a copy: the reader hands its bytes to a worker, which would empty the open archive's own.
 */
export function readInMemoryPlateGcode(source: InMemoryGcodePreviewSource, plateIndex: number): Uint8Array {
  const plate = source.project.index.plates.find((entry) => entry.index === plateIndex)
  const entryPath = plate?.gcodeFile
  const bytes = entryPath ? source.project.archive.entryBytes(entryPath) : null
  if (!bytes?.length) throw new Error(tr('editor.preview.no-gcode'))
  return bytes.slice()
}
