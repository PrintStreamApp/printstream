/**
 * How much room a file name needs to stay beside a heading (`DialogFileTitle`), kept apart from the
 * component so it can be tested and so the component file only exports components.
 */

/**
 * Names up to this many characters stay beside the title only when they fit whole: cutting a short
 * name (an eight-character Japanese name to its first six and an ellipsis) loses the part that
 * tells files apart, and the line below has room for all of it.
 */
const FILE_NAME_WHOLE_MAX_CHARACTERS = 12

/**
 * The share of a longer name that must fit beside the title for it to stay there: a clear
 * majority, so the ellipsis only trims the tail of a long name rather than most of it.
 */
const FILE_NAME_INLINE_MIN_SHARE = 2 / 3

/** The most characters the share can demand, so a very long name still stays inline on wide screens. */
const FILE_NAME_INLINE_MAX_REQUIRED = 24

/** Approximate advance of a Latin character, in em, for the UI font at body size. */
const NARROW_CHARACTER_EM = 0.55

/**
 * East Asian wide and full-width ranges (Hangul Jamo, CJK and kana, Hangul syllables, CJK
 * compatibility, full-width forms), which advance about 1em each.
 */
const WIDE_CHARACTER = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/

/**
 * Estimated width, in em, of the first `count` characters of `text`. An estimate is enough, since
 * it only picks the line.
 */
function leadingCharactersWidthEm(text: string, count: number): number {
  let width = 0
  for (const character of Array.from(text).slice(0, count)) {
    width += WIDE_CHARACTER.test(character) ? 1 : NARROW_CHARACTER_EM
  }
  return width
}

/**
 * The CSS width the name must have room for to stay beside the title: the room it needs on that
 * line. A name of up to {@link FILE_NAME_WHOLE_MAX_CHARACTERS} characters needs all of it
 * (`max-content`, measured by the browser, so a name that fits whole is never moved by a rough
 * estimate); a longer one needs at least {@link FILE_NAME_INLINE_MIN_SHARE} of its characters, and
 * never fewer than the short-name limit, as an estimate in em.
 */
export function fileNameInlineMinWidth(fileName: string): string {
  const length = Array.from(fileName).length
  const required = Math.min(FILE_NAME_INLINE_MAX_REQUIRED, Math.max(FILE_NAME_WHOLE_MAX_CHARACTERS, Math.ceil(length * FILE_NAME_INLINE_MIN_SHARE)))
  if (required >= length) return 'max-content'
  // Rounded: the sum of many 0.55em steps carries floating-point noise into the CSS value.
  return `${Math.round(leadingCharactersWidthEm(fileName, required) * 100) / 100}em`
}
