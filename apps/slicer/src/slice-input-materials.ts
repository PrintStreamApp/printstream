/**
 * The last correction before any engine reads a project: drop wall and infill materials that an old
 * Bambu Studio wrote by default and ignored (see `ignored-feature-materials.ts` in the shared
 * package). It runs for browser-prepared projects too. It restores what the project meant, and is
 * the one place every slice passes through, whatever prepared it.
 */
import { ignoredFeatureMaterialKeys, withoutIgnoredFeatureMaterials } from '@printstream/shared/three-mf'
import { rewriteThreeMfProjectSettings } from './three-mf-project-rewrite.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'

/** @returns `inputPath` itself when there is nothing to drop, else `outputPath`, now holding the corrected copy. */
export async function dropIgnoredFeatureMaterialsFromInput(inputPath: string, outputPath: string): Promise<string> {
  const settings = await readThreeMfProjectSettings(inputPath)
  if (!settings || ignoredFeatureMaterialKeys(settings).length === 0) return inputPath
  await rewriteThreeMfProjectSettings(inputPath, outputPath, withoutIgnoredFeatureMaterials)
  return outputPath
}
