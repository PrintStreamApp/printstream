/**
 * Lets the dev server load JSON through a dynamic import that carries `with { type: 'json' }`.
 *
 * Node needs the attribute (`packages/shared/src/messages/catalogs.ts` loads the translated
 * catalogs that way on the API and the native hosts). Vite 8's dev import analysis removes the
 * attribute from static imports but leaves it on dynamic ones, then serves the JSON file as a
 * JavaScript module (`ja-JP.json?import`). The browser sees a JSON-typed import answered with
 * JavaScript and refuses it ("Failed to fetch dynamically imported module"), so dev always fell
 * back to English. Production builds bundle the JSON and are unaffected, so this runs in dev only.
 */
import type { Plugin } from 'vite'

/** `import('<path>.json', { with: { type: 'json' } })`, capturing the quoted path. */
const DYNAMIC_JSON_IMPORT = /import\(\s*(['"][^'"\n]+\.json['"])\s*,\s*\{\s*with\s*:\s*\{\s*type\s*:\s*['"]json['"]\s*,?\s*\}\s*,?\s*\}\s*,?\s*\)/g

/**
 * Removes the JSON import attribute from every dynamic JSON import in `code`.
 *
 * @returns The rewritten source, or `null` when nothing matched (Vite then keeps the original).
 */
export function stripDynamicJsonImportAttributes(code: string): string | null {
  if (!code.includes('import(')) {
    return null
  }
  const rewritten = code.replace(DYNAMIC_JSON_IMPORT, 'import($1)')
  return rewritten === code ? null : rewritten
}

/** Dev-only Vite plugin applying {@link stripDynamicJsonImportAttributes} to source modules. */
export function devJsonImportAttributes(): Plugin {
  return {
    name: 'printstream:dev-json-import-attributes',
    apply: 'serve',
    // Before the TypeScript transform and import analysis, which is where the attribute trips.
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('/node_modules/') || !/\.[cm]?[jt]sx?(\?|$)/.test(id)) {
        return null
      }
      const rewritten = stripDynamicJsonImportAttributes(code)
      return rewritten === null ? null : { code: rewritten, map: null }
    }
  }
}
