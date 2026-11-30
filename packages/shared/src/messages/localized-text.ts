/**
 * User-facing text as data, without the wording catalogs.
 *
 * Everything here is catalog-free on purpose: the shared model parsers and the web's archive
 * readers run inside Web Workers, and anything there that reads the catalogs would bundle
 * `en-US.json` into the worker. `catalogs.ts` re-exports this module, so code that imports `text()` or
 * `LocalizedText` from `@printstream/shared` keeps working; code a worker runs imports
 * `@printstream/shared/localized-text` (or this file, inside the shared package) instead.
 *
 * {@link LocalizedError} is the error a shared refusal throws: it keeps its catalog text as data so
 * each host shows it in its own user's language. Its `message` is rendered by whichever renderer the
 * host installed with {@link installTextRenderer}: English on the API (for its logs and older
 * clients), the shown language on the web page, and the bare key in a worker, where nothing is
 * installed and the text crosses `postMessage` as data instead.
 */

/**
 * A value inserted into a message: plain text or a number, another message rendered first, or a
 * list of messages joined the way the locale writes a list (`Intl.ListFormat`).
 */
export type MessageParam = string | number | LocalizedText | readonly LocalizedText[]
export type MessageParams = Readonly<Record<string, MessageParam>>

/** User-facing text as data: the catalog key and the values for its placeholders. */
export interface LocalizedText {
  readonly key: string
  readonly params?: MessageParams
}

/** Builds a {@link LocalizedText}. The key must exist in the `en-US` catalog (`check:l10n`). */
export function text(key: string, params?: MessageParams): LocalizedText {
  return params ? { key, params } : { key }
}

/** Whether a value is a {@link LocalizedText}, for code that accepts either text or a message. */
export function isLocalizedText(value: unknown): value is LocalizedText {
  return Boolean(value) && typeof value === 'object' && typeof (value as { key?: unknown }).key === 'string'
}

/** Renders catalog text for an error's `message`; see {@link installTextRenderer}. */
export type TextRenderer = (value: LocalizedText) => string

let installedRenderer: TextRenderer | null = null

/**
 * Installs the function that renders the `message` of errors carrying catalog text: the API
 * installs English (`http-error.ts`), the web page its shown language (`textError.ts`, from
 * `i18n.ts`). Never call it from code a worker runs. A later call replaces the earlier renderer.
 */
export function installTextRenderer(render: TextRenderer): void {
  installedRenderer = render
}

/**
 * Catalog text as a plain string through the installed renderer, or its key when none is installed
 * (inside a worker, or a unit test that loads no host). For an error's `message`; anything shown
 * to a user renders the text itself.
 */
export function renderInstalledText(value: LocalizedText): string {
  return installedRenderer ? installedRenderer(value) : value.key
}

/**
 * An error whose message is catalog text, for shared code that refuses input a user supplied (an
 * unreadable model file, a mesh over the triangle limit). Like the API's `HttpError`, it takes
 * either catalog text or a plain string; with text, `text` holds it and `message` renders it on
 * each read (see {@link renderInstalledText}), so it follows the language a host installed. With a
 * plain string, `text` is null and `message` is that string unchanged.
 *
 * Subclasses exist to be caught by type; classify by class or by `text.key`, never by `message`.
 */
export class LocalizedError extends Error {
  /** The catalog text this error was built from, or null for a plain-string message. */
  readonly text: LocalizedText | null

  constructor(messageOrText?: string | LocalizedText) {
    const value = isLocalizedText(messageOrText) ? messageOrText : null
    super(value ? value.key : (messageOrText as string | undefined))
    this.text = value
    // Subclasses report their own name in logs and stack traces.
    this.name = new.target.name
    if (value) {
      Object.defineProperty(this, 'message', {
        configurable: true,
        enumerable: false,
        get: () => renderInstalledText(value)
      })
    }
  }
}
