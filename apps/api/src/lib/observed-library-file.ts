/**
 * Finds the library file behind a print PrintStream did not start itself.
 *
 * The printer reports only names for such a print, so this is a guess by name. A project sliced for
 * two machines commonly leaves two files with the same name, so a file known to be sliced for another
 * printer model is never the answer: history would then offer a re-print the printer must refuse.
 */
import path from 'node:path'
import { isPrinterModelCompatible, type PrinterModel } from '@printstream/shared'
import { readLibraryThreeMfIndex } from './library-three-mf.js'
import { visibleLibraryFilesWhere } from './library-visibility.js'
import { rootPrisma } from './prisma.js'

export interface ObservedLibraryFileMatch {
  id: string
  name: string
  storedPath: string
  sizeBytes: number
  kind: string
  ownerBridgeId: string | null
}

/** Reads the printer models a file was sliced for; an empty list means the file does not say. */
export type ReadCompatibleModels = (file: ObservedLibraryFileMatch) => Promise<readonly PrinterModel[]>

/**
 * Match an observed print to a visible library file.
 *
 * @param references Names and paths the printer reported; blank entries are ignored.
 * @param printerModel The machine running the print, or null when unknown (then only names decide).
 * @returns The first same-named file not known to be for another model, or null.
 */
export async function findObservedLibraryFile(
  input: { workspaceId: string; printerModel: PrinterModel | null; references: Array<string | null> },
  readCompatibleModels: ReadCompatibleModels = readFileCompatibleModels
): Promise<ObservedLibraryFileMatch | null> {
  const references = new Set(
    input.references.map(normalizeLibraryReference).filter((reference) => reference != null)
  )
  if (references.size === 0) return null

  const files: ObservedLibraryFileMatch[] = await rootPrisma.libraryFile.findMany({
    where: visibleLibraryFilesWhere({ workspaceId: input.workspaceId }),
    select: { id: true, name: true, storedPath: true, sizeBytes: true, kind: true, ownerBridgeId: true }
  })

  for (const file of files) {
    const isNameMatch = [file.name, file.storedPath]
      .map(normalizeLibraryReference)
      .some((candidate) => candidate != null && references.has(candidate))
    if (!isNameMatch) continue

    if (await canHavePrintedOn(file, input.printerModel, readCompatibleModels)) return file
  }

  return null
}

/** False only when the file is known to be for another model; an unreadable file stays a name match. */
async function canHavePrintedOn(
  file: ObservedLibraryFileMatch,
  printerModel: PrinterModel | null,
  readCompatibleModels: ReadCompatibleModels
): Promise<boolean> {
  if (!printerModel || printerModel === 'unknown') return true

  try {
    return isPrinterModelCompatible(await readCompatibleModels(file), printerModel)
  } catch (error) {
    console.warn(`[observed-library-file] could not read the printer models of file ${file.id}`, (error as Error).message)
    return true
  }
}

async function readFileCompatibleModels(file: ObservedLibraryFileMatch): Promise<readonly PrinterModel[]> {
  if (file.kind !== '3mf' && file.kind !== 'gcode') return []
  return (await readLibraryThreeMfIndex(file)).compatiblePrinterModels
}

/** Reduce a file name or path to a comparable title: no folder, print extension, or separator style. */
function normalizeLibraryReference(value: string | null | undefined): string | null {
  const normalizedValue = value?.trim()
  if (!normalizedValue) return null

  return path.basename(normalizedValue)
    .replace(/\.(gcode(?:\.3mf)?|3mf)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase() || null
}
