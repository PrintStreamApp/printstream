/**
 * Escapes text for a single-quoted PowerShell string literal (`'…'`), as embedded in the scripts
 * this package generates (the tray, the setup window, the uninstall prompt, launcher shortcuts).
 *
 * PowerShell accepts four characters as a single quote, not one: the ASCII apostrophe and the
 * typographic quotes U+2018, U+2019 and U+201A, plus U+201B. Any of them inside a literal ends it
 * unless it is doubled, so translated text with a typographic apostrophe ("l’application") would
 * otherwise break the script. Each is doubled as itself, which PowerShell reads back as one.
 * Nothing else needs escaping inside single quotes; non-ASCII text survives as long as the script
 * file is written with a UTF-8 byte order mark (Windows PowerShell 5.1 otherwise reads it in the
 * ANSI code page).
 */
export function psSingleQuote(value: string): string {
  return value.replace(/['‘’‚‛]/g, (quote) => quote + quote)
}

/** The UTF-8 byte order mark a generated `.ps1` file starts with; see {@link psSingleQuote}. */
export const POWERSHELL_SCRIPT_BOM = '﻿'
