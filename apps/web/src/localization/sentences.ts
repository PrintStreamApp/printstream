/**
 * Joining whole, separately translated sentences into one line of text.
 *
 * English, French, German, Spanish and Portuguese separate sentences with a space; Chinese and
 * Japanese do not, because their full stop (。) already ends the sentence. Code that appends a
 * second sentence to a first (a toast that adds a note, an error that lists several outcomes)
 * goes through {@link joinSentencesIn} rather than `.join(' ')`, so both read naturally.
 *
 * Only for WHOLE sentences. A phrase inside a sentence belongs in that sentence's catalog text.
 */
import type { Locale } from '@printstream/shared'

/** Locales whose sentences follow one another with no space between them. */
const UNSPACED_SENTENCE_LOCALES: ReadonlySet<Locale> = new Set<Locale>(['zh-CN', 'ja-JP'])

/**
 * Joins whole sentences the way `locale` writes consecutive sentences. Empty parts (an optional
 * note that is absent) are skipped, so callers can pass `condition ? sentence : ''`.
 */
export function joinSentencesIn(locale: Locale, sentences: ReadonlyArray<string | null | undefined | false>): string {
  const present = sentences.filter((sentence): sentence is string => typeof sentence === 'string' && sentence.length > 0)
  return present.join(UNSPACED_SENTENCE_LOCALES.has(locale) ? '' : ' ')
}
