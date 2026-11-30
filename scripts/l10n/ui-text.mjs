/**
 * Finds English text written straight into the web app's JSX, so `check:l10n` can hold the count
 * to a ratchet while step 2 of the localization plan moves it into the catalogs, and stop new
 * literals arriving afterwards.
 *
 * It parses each file with the TypeScript compiler API (a regular expression cannot tell JSX text
 * from a `>` comparison) and counts:
 * - JSX text with at least two letters in a row (`<Typography>Open printer</Typography>`);
 * - string and template literals given to a user-facing attribute (`aria-label`, `title`,
 *   `placeholder`, `label` and the others in `TEXT_ATTRIBUTES`), including both arms of a
 *   conditional (`title={busy ? 'Saving' : 'Save'}`);
 * - string and template literals rendered directly as a JSX child (`{'Save'}`).
 *
 * A literal passed to a translation call (`tr('printer.open')`) is a key, not text, and is never
 * counted, nor is text that is not language: a unit symbol, an HTML entity, a lone product name
 * (`isNonLanguageToken`), or a placeholder that shows a data format (`isPlaceholderData`). This is a measure, not a proof: text built outside JSX (a toast, a thrown message, a
 * helper that returns a label) is not seen, so converting an area still means reading it.
 */
import ts from 'typescript'

/** JSX attributes whose value a person reads or a screen reader announces. */
export const TEXT_ATTRIBUTES = new Set([
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'alt',
  'title',
  'placeholder',
  'label',
  'helperText',
  'description',
  'subtitle',
  'heading',
  'tooltip',
  'message',
  'emptyMessage',
  'confirmLabel',
  'cancelLabel',
  'submitLabel'
])

/** Calls whose string arguments are catalog keys rather than text. */
const TRANSLATION_CALLS = new Set(['tr', 't', 'text', 'trText', 'message', 'hasMessage'])

/** True when the text reads as words: two letters in a row, in any script. */
function readsAsWords(value) {
  return /\p{L}{2}/u.test(value)
}

/**
 * Unit symbols and product names that read the same in every language, so a JSX text or label
 * holding only one of them is not English to translate. Kept short and exact on purpose: a word
 * that a language could render differently does not belong here.
 */
const NON_LANGUAGE_TOKENS = new Set([
  'mm', 'cm', 'mm/s', 'mm³/s', 'mm3/s', 'g', 'kg', 'ms', 'KB', 'MB', 'GB', '°', '°C',
  'PrintStream', 'GitHub', 'MakerWorld', 'Printables', 'Bambu',
  // A filament material code shown as an example value.
  'PLA'
])

/** True when the text is only HTML entities (`&deg;`, `&mdash;`) or one unit symbol or product name. */
function isNonLanguageToken(value) {
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return /^(&[a-z]+;\s*)+$/i.test(trimmed) || NON_LANGUAGE_TOKENS.has(trimmed)
}

/**
 * True when a placeholder shows the shape of the data to enter rather than words: an email
 * address, a URL, a host name, a code or color format (`XXXX-XXXX`, `#RRGGBB`, `PSL1....`), or a
 * list of lower-case identifiers one per line (OpenID scopes; a JSX attribute string keeps `\n` as
 * written).
 */
export function isPlaceholderData(value) {
  const trimmed = value.trim()
  return /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(trimmed) ||
    /^https?:\/\/\S*$/.test(trimmed) ||
    // A host name: lower case, ending in a domain suffix ("smtp.example.com"), so dotted words
    // ("first.last", "Name.Surname", "No.5") still count.
    /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|app|dev|local|lan)$/.test(trimmed) ||
    // A color format: "#RRGGBB" or a hex color.
    /^#(RRGGBB|[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(trimmed) ||
    // A code format with dash-separated groups ("XXXX-XXXX", "ABCD-EFGH"), or a prefix and digit
    // followed by dots ("PSL1...."). A lone capitalized word ("SEARCH", "TBD") is not data.
    /^[A-Z0-9]{2,}(-[A-Z0-9]{2,})+$/.test(trimmed) ||
    /^[A-Z]+[0-9]+\.{2,}$/.test(trimmed) ||
    /^[a-z0-9_]+((\n|\\n)[a-z0-9_]+)+$/.test(trimmed)
}

/** The callee name of a call expression (`tr` for `tr(...)` and `i18n.t(...)` gives `t`). */
function calleeName(call) {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return ''
}

/** The literal's visible text: a template literal's fixed parts, joined. */
function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ')
  return ''
}

/**
 * Collects the text-bearing literals inside one attribute or child expression: the expression
 * itself, or the arms of conditionals and `??`/`||` fallbacks within it. Literals inside a call's
 * arguments are left alone (a translation key, a class name, a format string).
 */
function textLiterals(expression, found, attribute = '') {
  if (!expression) return
  if (ts.isParenthesizedExpression(expression)) return textLiterals(expression.expression, found, attribute)
  if (ts.isConditionalExpression(expression)) {
    textLiterals(expression.whenTrue, found, attribute)
    textLiterals(expression.whenFalse, found, attribute)
    return
  }
  if (ts.isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind
    if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      textLiterals(expression.left, found, attribute)
      textLiterals(expression.right, found, attribute)
    }
    return
  }
  const value = literalText(expression)
  if (!value || !readsAsWords(value) || isNonLanguageToken(value)) return
  if (attribute === 'placeholder' && isPlaceholderData(value)) return
  found.push(expression)
}

/**
 * The English literals in one TSX source.
 *
 * @param {string} source The file's text.
 * @param {string} [fileName] Used only to pick the parser's script kind.
 * @returns {{ line: number, text: string }[]} One entry per literal, with its 1-based line.
 */
export function uiTextLiterals(source, fileName = 'file.tsx') {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found = []

  const visit = (node) => {
    // A translation call's arguments are keys and values, never shown as written.
    if (ts.isCallExpression(node) && TRANSLATION_CALLS.has(calleeName(node))) return

    if (ts.isJsxText(node)) {
      if (readsAsWords(node.text) && !isNonLanguageToken(node.text)) found.push(node)
    } else if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(file)
      if (TEXT_ATTRIBUTES.has(name) && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) textLiterals(node.initializer, found, name)
        else if (ts.isJsxExpression(node.initializer)) textLiterals(node.initializer.expression, found, name)
      }
    } else if (ts.isJsxExpression(node) && node.parent && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      textLiterals(node.expression, found)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)

  return found.map((node) => ({
    line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
    text: (ts.isJsxText(node) ? node.text : literalText(node)).replace(/\s+/g, ' ').trim()
  }))
}
