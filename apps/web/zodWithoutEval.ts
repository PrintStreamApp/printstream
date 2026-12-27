/**
 * Keeps Zod from generating code in the browser.
 *
 * Zod compiles a faster parser with `new Function` and, to find out whether it may, tries one as
 * soon as the first object schema is created. The production Content-Security-Policy
 * (`apps/api/src/lib/content-security-policy.ts`) has no `'unsafe-eval'`, so that attempt sent a
 * violation report from every page load. Zod's `jitless` option skips it.
 *
 * The option has to be set before any schema module runs. An import in `main.tsx` cannot promise
 * that, because shared chunks run before the entry chunk does, so every `zod` import is routed
 * through a module that sets it first.
 *
 * Web Workers are bundled with their own plugin list, so register this there as well. Development
 * allows `'unsafe-eval'` and is left alone.
 */
import type { Plugin } from 'vite'

const WRAPPER_ID = '\0zod-without-eval'

/** Routes `zod` imports through a wrapper that turns code generation off before any schema exists. */
export function zodWithoutEval(): Plugin {
  return {
    name: 'zod-without-eval',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      // The wrapper's own import must reach the real package.
      return source === 'zod' && importer !== WRAPPER_ID ? WRAPPER_ID : null
    },
    load(id) {
      if (id !== WRAPPER_ID) return null
      return {
        code: [
          "import { config } from 'zod'",
          'config({ jitless: true })',
          "export * from 'zod'",
          "export { default } from 'zod'"
        ].join('\n'),
        moduleSideEffects: true
      }
    }
  }
}
