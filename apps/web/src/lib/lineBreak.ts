/**
 * Line-breaking rules for short display text (page and dialog headings) that must never break
 * inside a word.
 *
 * Browsers may break Japanese and Chinese between any two characters, so a heading squeezed by its
 * neighbours splits mid-word (the Japanese "Filament" heading lost its last kana to a second line)
 * where English simply moves the whole word.
 * `keep-all` stops breaks inside a CJK run, leaving only the spaces a heading has as break points,
 * and has no effect on English. `overflow-wrap: break-word` is the last resort for a single word
 * wider than its whole line (a 320px screen); unlike `anywhere`, it does not lower the text's
 * min-content width, so a flex row still sees the heading's true width and moves its neighbours
 * instead.
 *
 * Use it on headings, not on running text: in a Japanese sentence `keep-all` removes almost every
 * break point.
 */
export const wholeWordLineBreakSx = {
  wordBreak: 'keep-all',
  overflowWrap: 'break-word'
} as const
