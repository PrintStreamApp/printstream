/**
 * Errors whose message is catalog text, for code that also runs inside a Web Worker.
 *
 * A worker cannot import the wording catalogs or the translation runtime (they would be bundled
 * into every worker, and i18next has no place there), yet the parsers, archive readers and mesh
 * tools it runs raise refusals a user reads. So those refusals carry their text as data: a key and
 * its values (`LocalizedText`), attached to an ordinary `Error` with {@link withText}. The error
 * keeps its class, so `instanceof` checks that classify failures still work.
 *
 * Shared code raises the same kind of refusal as a `LocalizedError` (the shared model parsers'
 * `ModelImportError` and `ThreeMfImportError`), which carries its text in a `text` field instead;
 * {@link errorText} and {@link errorWire} read either.
 *
 * Reading such an error's `message` renders its text in the shown language once `i18n.ts` has
 * installed the renderer, which it does when the page loads. Inside a worker, where nothing is
 * installed, the message is the key; a worker never shows it, it sends the error across
 * `postMessage` as an {@link ErrorWire} and the page rebuilds it with {@link errorFromWire}.
 *
 * Its one runtime import is the catalog-free `@printstream/shared/localized-text`, so a worker
 * bundle that imports it gains no catalogs.
 */
import {
  LocalizedError,
  installTextRenderer,
  renderInstalledText,
  type LocalizedText,
  type TextRenderer
} from '@printstream/shared/localized-text'

/** The text attached to each error by {@link withText}. A map, so no property name can clash. */
const attachedText = new WeakMap<Error, LocalizedText>()

/**
 * An error as it crosses `postMessage`. An `Error` itself loses its class and any extra fields in a
 * structured clone, so a worker sends this plain shape instead.
 *
 * `message` is the English (or, for catalog text, the key) kept for logs and for older code that
 * reads only the message; `text` is what the page shows when present.
 */
export interface ErrorWire {
  message: string
  text?: LocalizedText
}

/**
 * Installs the function that renders attached text, for errors from {@link withText} and the
 * shared `LocalizedError` alike (one renderer, held by the shared module). Called once by
 * `i18n.ts`; never call it from code a worker runs.
 */
export function installTextErrorRenderer(render: TextRenderer): void {
  installTextRenderer(render)
}

/**
 * Builds catalog text without importing the catalogs: the shared catalog-free `text()`, for code
 * a worker runs. Write the key as a string literal at the call site so `check:l10n` can see it.
 */
export { text } from '@printstream/shared/localized-text'

/**
 * Attaches catalog text to `error` and makes its `message` render that text, so code that shows
 * `error.message` shows the shown language. Returns the same error, for `throw withText(...)`.
 */
export function withText<E extends Error>(error: E, value: LocalizedText): E {
  attachedText.set(error, value)
  Object.defineProperty(error, 'message', {
    configurable: true,
    enumerable: false,
    get: () => renderInstalledText(value)
  })
  return error
}

/**
 * The catalog text an error carries: attached by {@link withText}, or the `text` of a shared
 * `LocalizedError`. Null for any other value, including a `LocalizedError` built from a plain
 * string.
 */
export function errorText(error: unknown): LocalizedText | null {
  if (!(error instanceof Error)) return null
  const attached = attachedText.get(error)
  if (attached) return attached
  return error instanceof LocalizedError ? error.text : null
}

/**
 * The wire form of a caught value, for a worker to post.
 *
 * @param fallback what to send when `error` is not an `Error` at all (a thrown string or object):
 *   catalog text, or a plain string to pass through as it was.
 */
export function errorWire(error: unknown, fallback: LocalizedText | string): ErrorWire {
  const attached = errorText(error)
  if (attached) return { message: attached.key, text: attached }
  if (error instanceof Error) return { message: error.message }
  if (typeof fallback === 'string') return { message: fallback }
  return { message: fallback.key, text: fallback }
}

/**
 * Rebuilds an error a worker posted, as the class the receiving code classifies by.
 *
 * @param make constructs the error from the plain message (used as is when no text came with it).
 */
export function errorFromWire<E extends Error>(wire: ErrorWire, make: (message: string) => E): E {
  const error = make(wire.message)
  return isWireText(wire.text) ? withText(error, wire.text) : error
}

/**
 * Whether a value that arrived over `postMessage` has the shape of catalog text. The workers are
 * this app's own code, so this guards against a malformed message rather than validating content.
 */
function isWireText(value: unknown): value is LocalizedText {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { key?: unknown; params?: unknown }
  if (typeof candidate.key !== 'string' || candidate.key.length === 0) return false
  return candidate.params === undefined || (typeof candidate.params === 'object' && candidate.params !== null)
}
