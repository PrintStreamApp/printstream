import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { renderText } from './catalogs.js'
import { validationMessage, zodErrorText, zodIssueText } from './validation.js'

/** The English a failed parse shows, the way the API's `error` field and an English reader see it. */
function englishFor(schema: z.ZodTypeAny, value: unknown): string {
  const parsed = schema.safeParse(value)
  assert.equal(parsed.success, false)
  return renderText('en-US', zodErrorText(parsed.success ? null : parsed.error))
}

test('a schema message written as a catalog key renders as its own sentence, unchanged', () => {
  const schema = z.object({ message: z.string().trim().min(1, validationMessage('validation.support.message-required')) })
  assert.equal(englishFor(schema, { message: '  ' }), 'A message is required.')
  const parsed = schema.safeParse({ message: '' })
  assert.equal(parsed.success ? null : zodIssueText(parsed.error.issues[0]!).key, 'validation.support.message-required')
})

test('a custom issue passes its values to its sentence', () => {
  const schema = z.object({ field: z.string() }).superRefine((value, context) => {
    context.addIssue({ code: 'custom', message: validationMessage('validation.slicing.field-not-with-prepared-source'), params: { field: value.field } })
  })
  assert.equal(englishFor(schema, { field: 'plates' }), 'plates cannot be combined with a browser-prepared slicing source.')
})

test("Zod's built-in messages name a labeled field", () => {
  const schema = z.object({
    name: z.string().min(1).max(10),
    email: z.string().email(),
    quantity: z.number().min(1).max(5),
    url: z.string().url()
  })
  const valid = { name: 'Ok', email: 'a@b.co', quantity: 2, url: 'https://example.com' }
  assert.equal(englishFor(schema, { ...valid, name: undefined }), 'Name is required.')
  assert.equal(englishFor(schema, { ...valid, name: '' }), 'Name is required.')
  assert.equal(englishFor(schema, { ...valid, name: 'x'.repeat(11) }), 'Name is too long (at most 10 characters).')
  assert.equal(englishFor(schema, { ...valid, email: 'nope' }), 'Email must be a valid email address.')
  assert.equal(englishFor(schema, { ...valid, quantity: 'two' }), 'Quantity must be a number.')
  assert.equal(englishFor(schema, { ...valid, quantity: 9 }), 'Quantity must be at most 5.')
  assert.equal(englishFor(schema, { ...valid, quantity: 0 }), 'Quantity must be at least 1.')
  assert.equal(englishFor(schema, { ...valid, url: 'not a url' }), 'URL must be a valid URL.')
})

test('a field with no label gets a generic sentence, never its schema key', () => {
  const schema = z.object({
    printerId: z.string(),
    sliceTag: z.string().max(4),
    layers: z.array(z.number()).min(2),
    mode: z.enum(['a', 'b'])
  })
  const valid = { printerId: 'p', sliceTag: 'ab', layers: [1, 2], mode: 'a' }
  assert.equal(englishFor(schema, { ...valid, printerId: undefined }), 'A required value is missing.')
  assert.equal(englishFor(schema, { ...valid, sliceTag: 'toolong' }), 'A value is too long.')
  assert.equal(englishFor(schema, { ...valid, layers: [1] }), 'A list has too few items.')
  assert.equal(englishFor(schema, { ...valid, mode: 'c' }), 'A value is not valid.')
  for (const sentence of [englishFor(schema, { ...valid, printerId: undefined }), englishFor(schema, { ...valid, mode: 'c' })]) {
    assert.doesNotMatch(sentence, /printerId|mode/)
  }
})

test('plural limits read as singular at one', () => {
  const schema = z.object({ code: z.string().max(1), tags: z.array(z.string()).max(1) })
  assert.equal(englishFor(schema, { code: 'ab', tags: [] }), 'Code is too long (at most 1 character).')
  assert.equal(englishFor(z.object({ tags: z.array(z.string()).max(1) }), { tags: ['a', 'b'] }), 'A list has too many items.')
})

test('a failure with no issue says the request was not valid', () => {
  assert.equal(renderText('en-US', zodErrorText({ issues: [] })), 'The request was not valid.')
  assert.equal(renderText('en-US', zodErrorText(null)), 'The request was not valid.')
})

test('exclusive number bounds say "more than" and "less than", not "at least" and "at most"', () => {
  assert.equal(englishFor(z.object({ quantity: z.number().int().positive() }), { quantity: 0 }), 'Quantity must be more than 0.')
  assert.equal(englishFor(z.object({ quantity: z.number().gt(5) }), { quantity: 5 }), 'Quantity must be more than 5.')
  assert.equal(englishFor(z.object({ quantity: z.number().lt(100) }), { quantity: 100 }), 'Quantity must be less than 100.')
  assert.equal(englishFor(z.object({ quantity: z.number().min(2) }), { quantity: 1 }), 'Quantity must be at least 2.')
  assert.equal(englishFor(z.object({ other: z.number().positive() }), { other: -1 }), 'A value is too small.')
})

test('an exact length names the exact size, for text and for lists', () => {
  assert.equal(englishFor(z.object({ code: z.string().length(6) }), { code: '123' }), 'Code must be exactly 6 characters long.')
  assert.equal(englishFor(z.object({ code: z.string().length(6) }), { code: '1234567' }), 'Code must be exactly 6 characters long.')
  assert.equal(englishFor(z.object({ code: z.string().length(1) }), { code: '' }), 'Code must be exactly 1 character long.')
  assert.equal(englishFor(z.object({ notes: z.array(z.string()).length(2) }), { notes: [] }), 'Notes must have exactly 2 items.')
  assert.equal(englishFor(z.object({ other: z.array(z.string()).length(2) }), { other: ['a'] }), 'A list has the wrong number of items.')
  assert.equal(englishFor(z.object({ other: z.string().length(3) }), { other: 'a' }), 'A value is not the right length.')
})

test("a schema's own message can use its size limit", () => {
  const password = z.object({ newPassword: z.string().min(10, validationMessage('validation.auth.password-too-short')).max(128, validationMessage('validation.auth.password-too-long')) })
  assert.equal(englishFor(password, { newPassword: 'short' }), 'Use at least 10 characters.')
  assert.equal(englishFor(password, { newPassword: 'x'.repeat(129) }), 'Use at most 128 characters.')
  const attachment = z.string().refine(() => false, { message: validationMessage('validation.project-files.attachment-too-large'), params: { bytes: 1024 } })
  assert.equal(englishFor(attachment, 'x'), 'An attachment must be at most 1024 bytes.')
})

test('labels follow the field names the schemas use', () => {
  assert.equal(englishFor(z.object({ serial: z.string().min(1) }), { serial: '' }), 'Serial number is required.')
  assert.equal(englishFor(z.object({ newPassword: z.string() }), {}), 'New password is required.')
})

test('a choice, number or text that was not given reads as required, not as invalid', () => {
  const schema = z.object({ color: z.enum(['red', 'blue']), quantity: z.number(), name: z.string() })
  const valid = { color: 'red', quantity: 1, name: 'Ok' }
  for (const missing of [undefined, null]) {
    assert.equal(englishFor(schema, { ...valid, color: missing }), 'Color is required.')
    assert.equal(englishFor(schema, { ...valid, quantity: missing }), 'Quantity is required.')
    assert.equal(englishFor(schema, { ...valid, name: missing }), 'Name is required.')
  }
  assert.equal(zodErrorText(schema.safeParse({ ...valid, color: 'green' }).error).key, 'validation.invalid')
})
