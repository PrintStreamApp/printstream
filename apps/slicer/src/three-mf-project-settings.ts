/**
 * Read the project settings embedded in a slicer input 3MF.
 *
 * A missing entry is valid for scaffold inputs. Malformed JSON and ZIP failures remain errors,
 * so callers can distinguish an absent project config from corrupt input.
 */
import { parseProjectSettings } from './output-metadata.js'
import { readOptionalZipEntryText } from './zip-io.js'

const PROJECT_SETTINGS_ENTRY = 'Metadata/project_settings.config'

/** Return embedded settings, null for a missing entry, or reject invalid content. */
export async function readThreeMfProjectSettings(inputPath: string): Promise<Record<string, unknown> | null> {
  const text = await readOptionalZipEntryText(inputPath, PROJECT_SETTINGS_ENTRY)
  if (text === null) return null
  return parseProjectSettings(Buffer.from(text, 'utf8'))
}
