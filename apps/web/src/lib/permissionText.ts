/**
 * Shows the permission catalog in the reader's language. The API sends each permission's label and
 * description in English (older clients read those); the shared `PERMISSION_TEXT` holds the same
 * wording as catalog text, so a permission this build knows is shown translated, and one it does not
 * (from a newer server) keeps the server's English.
 */
import { PERMISSION_TEXT, type PermissionDefinition } from '@printstream/shared'
import { trText } from '../localization/i18n'

/** The definitions with their label and description in the shown language. */
export function localizePermissionDefinitions(definitions: readonly PermissionDefinition[]): PermissionDefinition[] {
  return definitions.map((definition) => {
    const wording = PERMISSION_TEXT[definition.key]
    if (!wording) return definition
    return { ...definition, label: trText(wording.label), description: trText(wording.description) }
  })
}
