/**
 * Client-side prediction of which existing file a library save will replace.
 *
 * Mirrors the server's overwrite matching (`findLibraryOverwriteTarget`, used by
 * `unhideSlicedOutput` and the upload/persist path in
 * apps/api/src/lib/library-files.ts): a save replaces an existing file only when
 * the FINAL saved name, the edited base name plus the flow's declared
 * extension, equals that file's name exactly (case-sensitive, like the server).
 *
 * Base-name overlap with a different extension is deliberately NOT a conflict:
 * saving `benchy` + `.gcode.3mf` next to `benchy.gcode` (or `benchy.stl`)
 * creates a new file on the server, so warning about a replace would be false.
 */
import { splitLibraryFileNameForRename } from './libraryDisplay'

export function findLibrarySaveConflict<T extends { name: string }>(
  files: readonly T[],
  baseName: string,
  extension?: string
): T | null {
  const trimmed = baseName.trim()
  if (!trimmed) return null
  const finalName = extension ? `${trimmed}${extension}` : trimmed
  return files.find((file) => file.name === finalName) ?? null
}

/**
 * The base name a save would need to replace `fileName`, or null when this
 * save cannot replace it because the file is a different type.
 *
 * "Type" is the file's own extension as the library splits it, so compound
 * extensions count whole: a `.3mf` project save can never take over
 * `benchy.gcode.3mf`, although that name ends in `.3mf` and the server's
 * exact-name rule alone would let it. Matching is case-sensitive like the
 * server. A save with no declared extension writes an extensionless file, so
 * only extensionless files are its type.
 */
export function librarySaveBaseNameFor(fileName: string, extension?: string): string | null {
  const parts = splitLibraryFileNameForRename(fileName)
  if (parts.extension !== (extension ?? '') || !parts.baseName) return null
  return parts.baseName
}
