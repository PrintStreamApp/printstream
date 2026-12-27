/**
 * Reads Bambu's measured filament mixes out of the bundled slicer resources.
 *
 * Served rather than vendored for the reasons given in `flush-data.ts`: the file is the engine's
 * own data, already covered by its attribution and source offer, and this way it follows whichever
 * BambuStudio actually slices.
 *
 * Returned unparsed: `parseMeasuredMixTable` in `@printstream/shared` is the one parser.
 *
 * Counterpart: the API proxies this (`/api/slicing/measured-mixes` and its public twin) to the
 * colour mixing dialog.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

/** The recipe file's text, or null for an engine without one, where colours are predicted instead. */
export async function readMeasuredMixes(appDir: string | null | undefined): Promise<string | null> {
  if (!appDir) return null
  try {
    return await readFile(path.join(appDir, 'resources', 'filament_mixing', 'standard_color_recipes.json'), 'utf8')
  } catch {
    return null
  }
}
