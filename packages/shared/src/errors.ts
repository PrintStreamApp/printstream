/**
 * Small helpers for extracting human-readable messages from API error
 * responses. Both the API and the web app should rely on these instead
 * of repeating ad-hoc shape checks.
 */
import { hasMessageText, type LocalizedText, type MessageParams } from './messages/catalogs.js'

export interface ApiErrorBody {
  error?: unknown
  message?: unknown
  /** A catalog key for the error, when the API sent a translatable one. */
  code?: unknown
  /** The values for the code's placeholders. */
  params?: unknown
}

/**
 * Only this much of an HTML error body is scanned. A human-facing message never
 * needs more, and the cap keeps a huge (or adversarial) response body from
 * stalling the regexes below.
 */
const HTML_MESSAGE_SCAN_LIMIT = 8 * 1024

function extractHtmlErrorMessage(value: string): string | null {
  if (!/<[a-z][\s\S]*>/i.test(value)) return null

  const scan = value.slice(0, HTML_MESSAGE_SCAN_LIMIT)

  const title = scan.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim()
  if (title) return title

  const heading = scan.match(/<h1[^>]*>([^<]*)<\/h1>/i)?.[1]?.trim()
  if (heading) return heading

  const text = scan
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return text || null
}

/**
 * The human-readable message in an error value: a string (plain or an HTML error page), an
 * `Error`, or an API error body.
 *
 * @param translate Renders a catalog message in the user's language. When given, an API body with a
 *   `code` this build knows is shown translated; an unknown code or an unknown message nested in its
 *   params (a newer server) keeps the server's English `error` text instead of showing a raw key.
 */
export function extractErrorMessage(
  value: unknown,
  fallback = 'Something went wrong.',
  translate?: (text: LocalizedText) => string
): string {
  if (translate && value && typeof value === 'object' && !(value instanceof Error)) {
    const { code, params } = value as ApiErrorBody
    if (typeof code === 'string') {
      const values = params && typeof params === 'object' ? (params as MessageParams) : undefined
      const message: LocalizedText = values ? { key: code, params: values } : { key: code }
      // The code and every nested message in its params must be known here; one unknown nested
      // key (a newer server's) would otherwise render as the raw key inside the sentence.
      if (hasMessageText(message)) return translate(message)
    }
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return fallback
    return extractHtmlErrorMessage(trimmed) ?? trimmed
  }
  if (value instanceof Error) {
    return extractErrorMessage(value.message, fallback)
  }
  if (value && typeof value === 'object') {
    const body = value as ApiErrorBody
    if (typeof body.error === 'string') {
      const message = extractErrorMessage(body.error, '')
      if (message) return message
    }
    if (typeof body.message === 'string') {
      const message = extractErrorMessage(body.message, '')
      if (message) return message
    }
  }
  return fallback
}

/**
 * Whether an error is the API error with catalog key `code`, whatever language its message was
 * rendered in. Accepts an API error body or an error object that carries one as `payload` (the web's
 * `ApiError`). A server too old to send codes is recognized by its English `error` text instead.
 *
 * @param english The English text that server sent, matched exactly; omit it to match by code only.
 */
export function isApiErrorCode(value: unknown, code: string, english?: string): boolean {
  if (!value || typeof value !== 'object') return false
  const body = ('payload' in value ? (value as { payload?: unknown }).payload : value) as ApiErrorBody | null | undefined
  if (!body || typeof body !== 'object') return false
  if (body.code === code) return true
  return english !== undefined && body.code === undefined && body.error === english
}
