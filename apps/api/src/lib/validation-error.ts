/**
 * The one way a route refuses a request body, query or parameter that failed its Zod schema.
 *
 * The error carries catalog text (see `zodErrorText` in `@printstream/shared`): the schema's own
 * message when it wrote one as a catalog key, a template naming the field for Zod's built-in
 * messages, or "The request was not valid." when Zod reported no issue. `HttpError` still renders
 * the English `error` text for older clients and the Home Assistant integration, and adds the
 * `code` and `params` the web shows in the reader's language.
 */
import { zodErrorText } from '@printstream/shared'
import type { ZodError } from 'zod'
import { badRequest, type HttpError } from './http-error.js'

/** A 400 for a failed parse: `throw invalidRequest(parsed.error)`. */
export function invalidRequest(error: Pick<ZodError, 'issues'> | null | undefined): HttpError {
  return badRequest(zodErrorText(error))
}
