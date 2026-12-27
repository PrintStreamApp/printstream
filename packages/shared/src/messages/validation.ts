/**
 * Request and form validation messages in the reader's language.
 *
 * Zod reports a failed field as an issue with an English `message`. Two kinds reach users:
 * - **Our own messages.** A schema writes its message as a catalog key through
 *   {@link validationMessage} (`.min(1, validationMessage('validation.support.message-required'))`),
 *   with any values in the issue's `params` (`ctx.addIssue({ message, params })`). It renders
 *   exactly like any other catalog text, so its English is the sentence the schema used to hold.
 * - **Zod's built-in messages** ("Expected string, received number"). These map to a small set of
 *   templates by kind of problem, naming the field by its user-facing label from
 *   {@link VALIDATION_FIELD_LABELS}, or a generic sentence when the field has no label, so a raw
 *   schema key is never shown.
 *
 * {@link zodErrorText} is what the API throws (through `invalidRequest` in
 * `apps/api/src/lib/validation-error.ts`) and what a web form shows with `trText`.
 */
import { z, type ZodError } from 'zod'
import { hasMessage, text, type LocalizedText, type MessageParams } from './catalogs.js'

type ZodIssue = z.core.$ZodIssue

/** Zod's message for a value that was not given at all; see the handler below. */
const MISSING_VALUE_MESSAGE = 'Required'

// A finished issue no longer says what it received, so a missing value would read as an invalid one
// and "Name is required" would be lost. The raw issue still has the value, and this message carries
// the answer to `isMissing`. A schema's own message still wins over it.
z.config({
  customError: (issue) => {
    const missing = issue.input === undefined || issue.input === null
    const reportsMissing = issue.code === 'invalid_type'
      || (issue.code === 'invalid_value' && issue.inst instanceof z.ZodEnum)
    return missing && reportsMissing ? MISSING_VALUE_MESSAGE : undefined
  }
})

/**
 * Marks a Zod message as a catalog key. Returns the key unchanged; it exists so a schema's own
 * messages are visibly keys (and `check:l10n` sees them), never English.
 */
export function validationMessage(key: string): string {
  return key
}

/**
 * The user-facing label of a field users fill in, by the last segment of its schema path. Only
 * fields a person types or picks need one; any other field gets the generic sentence.
 */
export const VALIDATION_FIELD_LABELS: Readonly<Record<string, () => LocalizedText>> = {
  accessCode: () => text('validation.field.access-code'),
  code: () => text('validation.field.code'),
  color: () => text('validation.field.color'),
  comment: () => text('validation.field.comment'),
  description: () => text('validation.field.description'),
  displayName: () => text('validation.field.display-name'),
  email: () => text('validation.field.email'),
  host: () => text('validation.field.host'),
  label: () => text('validation.field.label'),
  message: () => text('validation.field.message'),
  name: () => text('validation.field.name'),
  newPassword: () => text('validation.field.new-password'),
  notes: () => text('validation.field.notes'),
  password: () => text('validation.field.password'),
  port: () => text('validation.field.port'),
  quantity: () => text('validation.field.quantity'),
  serial: () => text('validation.field.serial-number'),
  title: () => text('validation.field.title'),
  url: () => text('validation.field.url'),
  username: () => text('validation.field.username')
}

/** The label for an issue's field, or null when the field has none (the generic sentence then applies). */
function fieldLabel(issue: ZodIssue): LocalizedText | null {
  const last = [...issue.path].reverse().find((segment) => typeof segment === 'string')
  if (typeof last !== 'string' || !Object.hasOwn(VALIDATION_FIELD_LABELS, last)) return null
  return VALIDATION_FIELD_LABELS[last]!()
}

/**
 * One template kind: the labeled sentence and its generic twin, chosen by whether the field has a
 * label. Each is passed as a `text(...)` call with a literal key, so `check:l10n` sees every key;
 * the labeled one also receives `field`.
 */
function templated(
  issue: ZodIssue,
  labeled: (field: LocalizedText) => LocalizedText,
  generic: () => LocalizedText
): LocalizedText {
  const field = fieldLabel(issue)
  return field ? labeled(field) : generic()
}

/** Whether the value the issue reports was missing altogether. */
function isMissing(issue: ZodIssue): boolean {
  return issue.message === MISSING_VALUE_MESSAGE
}

/** A size limit as a plain number, or null for an unusable one (a date, or infinity). */
function limitOf(value: unknown): number | null {
  if (typeof value === 'bigint') return Number(value)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** An exact length (`.length(n)`) that the text or list missed, in either direction. */
function exactSizeText(issue: ZodIssue & { origin: string }, count: number): LocalizedText {
  if (issue.origin === 'array') {
    return templated(issue, (field) => text('validation.exact-items', { count, field }), () => text('validation.exact-items-generic', { count }))
  }
  return templated(issue, (field) => text('validation.exact-length', { count, field }), () => text('validation.exact-length-generic', { count }))
}

/** Zod's own message for an issue, mapped to one of the templates by kind of problem. */
function builtInIssueText(issue: ZodIssue): LocalizedText {
  // A bad record key wraps the reason it was refused.
  if (issue.code === 'invalid_key' && issue.issues[0]) return zodIssueText({ ...issue.issues[0], path: issue.path })
  if (isMissing(issue)) return templated(issue, (field) => text('validation.required', { field }), () => text('validation.required-generic'))
  if (issue.code === 'invalid_type' && issue.expected === 'number') {
    return templated(issue, (field) => text('validation.not-a-number', { field }), () => text('validation.invalid-generic'))
  }
  if (issue.code === 'too_small') {
    const min = limitOf(issue.minimum)
    if (min !== null && issue.exact && (issue.origin === 'string' || issue.origin === 'array')) return exactSizeText(issue, min)
    if (issue.origin === 'string' && min !== null) {
      // An exclusive bound (`> n`) means at least n + 1 characters.
      const count = issue.inclusive ? min : min + 1
      if (count <= 1) return templated(issue, (field) => text('validation.required', { field }), () => text('validation.required-generic'))
      return templated(issue, (field) => text('validation.too-short', { count, field }), () => text('validation.too-short-generic', { count }))
    }
    if (issue.origin === 'array' && min !== null) {
      const count = issue.inclusive ? min : min + 1
      return templated(issue, (field) => text('validation.too-few-items', { count, field }), () => text('validation.too-few-items-generic', { count }))
    }
    if (issue.origin === 'number' && min !== null) {
      // `.positive()` and `.gt(n)` are exclusive: "more than n", not "at least n".
      if (!issue.inclusive) return templated(issue, (field) => text('validation.more-than', { min, field }), () => text('validation.too-small-generic', { min }))
      return templated(issue, (field) => text('validation.too-small', { min, field }), () => text('validation.too-small-generic', { min }))
    }
  }
  if (issue.code === 'too_big') {
    const max = limitOf(issue.maximum)
    if (max !== null && issue.exact && (issue.origin === 'string' || issue.origin === 'array')) return exactSizeText(issue, max)
    if (issue.origin === 'string' && max !== null) {
      const count = issue.inclusive ? max : max - 1
      return templated(issue, (field) => text('validation.too-long', { count, field }), () => text('validation.too-long-generic', { count }))
    }
    if (issue.origin === 'array' && max !== null) {
      const count = issue.inclusive ? max : max - 1
      return templated(issue, (field) => text('validation.too-many-items', { count, field }), () => text('validation.too-many-items-generic', { count }))
    }
    if (issue.origin === 'number' && max !== null) {
      if (!issue.inclusive) return templated(issue, (field) => text('validation.less-than', { max, field }), () => text('validation.too-large-generic', { max }))
      return templated(issue, (field) => text('validation.too-large', { max, field }), () => text('validation.too-large-generic', { max }))
    }
  }
  if (issue.code === 'invalid_format' && issue.format === 'email') {
    return templated(issue, (field) => text('validation.email', { field }), () => text('validation.email-generic'))
  }
  if (issue.code === 'invalid_format' && issue.format === 'url') {
    return templated(issue, (field) => text('validation.url', { field }), () => text('validation.url-generic'))
  }
  return templated(issue, (field) => text('validation.invalid', { field }), () => text('validation.invalid-generic'))
}

/**
 * The values a schema's own message can use: a custom issue's `params` (`ctx.addIssue({ message,
 * params })`, `.refine(check, { message, params })`), or a size check's limit as `min`/`max` (and
 * `count`, for a plural), so `.min(10, validationMessage(...))` can say "at least {{min}}".
 */
function issueParams(issue: ZodIssue): MessageParams | undefined {
  if (issue.code === 'custom') return issue.params ? issue.params as MessageParams : undefined
  if (issue.code === 'too_small') {
    const min = limitOf(issue.minimum)
    return min === null ? undefined : { min, count: min }
  }
  if (issue.code === 'too_big') {
    const max = limitOf(issue.maximum)
    return max === null ? undefined : { max, count: max }
  }
  return undefined
}

/**
 * One Zod issue as catalog text: the schema's own message when it is a catalog key, otherwise the
 * template for its kind of problem.
 */
export function zodIssueText(issue: ZodIssue): LocalizedText {
  if (hasMessage(issue.message)) return text(issue.message, issueParams(issue))
  return builtInIssueText(issue)
}

/**
 * A failed parse as catalog text: its first issue, or "The request was not valid." when Zod gave
 * no issue at all.
 */
export function zodErrorText(error: Pick<ZodError, 'issues'> | null | undefined): LocalizedText {
  const first = error?.issues[0]
  return first ? zodIssueText(first) : text('validation.request-invalid')
}
