/**
 * Reads back a reason stored twice: as English in a text column, which every build writes, and as
 * catalog text in a JSON column beside it, which only builds that know the column write.
 *
 * An older build (after a rollback) rewrites the English and leaves the JSON column alone, so after
 * a roll-forward the JSON column can hold the text of an earlier reason. The catalog text is used
 * only while its English rendering is still the stored English, so a stale translation is never
 * shown beside a newer English reason; the reader then shows the English, as an older build did.
 */
import { localizedTextSchema, renderText, type LocalizedText } from '@printstream/shared'

/**
 * The stored catalog text of a reason, or null when there is none, it is malformed, or it no longer
 * describes the stored English.
 *
 * @param value the JSON column as read from the row
 * @param english the English column the same writer stored beside it; null or empty means no reason
 * @returns the catalog text, checked with the shared schema so a malformed row cannot make a
 *   response fail its own schema
 */
export function storedTextForEnglish(value: unknown, english: string | null | undefined): LocalizedText | null {
  if (!english) return null
  const parsed = localizedTextSchema.safeParse(value)
  if (!parsed.success) return null
  // The writers store `renderText('en-US', text)` as the English, so equality is the pairing test.
  // A wording fix to the key's English since the row was written also fails it; the English is then
  // shown, which is correct, only untranslated.
  return renderText('en-US', parsed.data) === english ? parsed.data : null
}
