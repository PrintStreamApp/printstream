/**
 * Typed HTTP errors that the global Express error handler turns into JSON
 * responses. Routes throw these instead of calling `response.status(...)`
 * inline so the error shape stays consistent.
 *
 * An error built from a {@link LocalizedText} (a catalog key and its values)
 * is translatable: the response carries that key as `code` and its values as
 * `params`, beside the same English `error` text every client already reads,
 * so the web shows it in its user's language while older clients and the
 * Home Assistant integration keep the English. An error built from a plain
 * string stays English-only; new user-facing errors use a catalog key.
 */
import { installTextRenderer, renderText, type LocalizedText } from '@printstream/shared'

// Shared refusals (`LocalizedError`, such as the model parsers' `ModelImportError`) render their
// `message` through an installed renderer. The API's logs and its English `error` field read
// English, so this module, which every route's error path loads, installs it.
installTextRenderer((value) => renderText('en-US', value))

/** Options for an {@link HttpError}. */
export interface HttpErrorOptions {
  /**
   * The English `error` to send instead of the catalog text's English, for a refusal that released
   * clients still recognize by its older English wording (the plugin route guard's "Plugin disabled:
   * <id>"). The web shows the catalog text from `code` either way; only clients that read `error`
   * see this.
   */
  readonly legacyEnglish?: string
}

export class HttpError extends Error {
  /** The catalog message this error was built from, when it is translatable. */
  public readonly text: LocalizedText | null

  constructor(public readonly statusCode: number, messageOrText: string | LocalizedText, options: HttpErrorOptions = {}) {
    const text = typeof messageOrText === 'string' ? null : messageOrText
    super(options.legacyEnglish ?? (text ? renderText('en-US', text) : (messageOrText as string)))
    this.name = 'HttpError'
    this.text = text
  }
}

export const badRequest = (message: string | LocalizedText) => new HttpError(400, message)
export const unauthorized = (message: string | LocalizedText) => new HttpError(401, message)
export const forbidden = (message: string | LocalizedText) => new HttpError(403, message)
export const notFound = (message: string | LocalizedText) => new HttpError(404, message)
export const conflict = (message: string | LocalizedText) => new HttpError(409, message)

/**
 * The JSON body for an HTTP error: the English `error` every client reads, plus `code` and
 * `params` when the error is translatable. Exported for the error handler and its tests.
 */
export function httpErrorBody(error: HttpError, requestId: string | null): Record<string, unknown> {
  const body: Record<string, unknown> = { error: error.message, requestId }
  if (error.text) {
    body.code = error.text.key
    if (error.text.params) body.params = error.text.params
  }
  return body
}
