/**
 * Imports a few entries of a wording catalog, picked from the catalog file when the bundle is built.
 *
 * A page that must show some catalog text synchronously, before the rest of its catalog could
 * load, would otherwise bundle the whole JSON: a bundler cannot drop unused entries of an imported
 * object, so a few dozen strings needed at first paint would cost a catalog of hundreds of KiB, even
 * for readers who are shown another language and never read that catalog at all.
 *
 * A module imports a subset as
 * `import entries from 'catalog-subset:private/messages/en-US.json?keys=cloud.public.,app.title'`:
 * the path is relative to `packages/shared/src`, and each comma-separated item is either an exact
 * key or, when it ends with a dot, a key prefix. The import resolves to `export default { ... }` with
 * the matching entries, read from the catalog itself, so the subset can never drift from it. An
 * item that matches nothing fails the build, so a renamed key cannot silently drop out.
 *
 * The picking is domain-neutral: which keys a page needs stays with that page's import.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

/** The import prefix that names a catalog subset. */
export const CATALOG_SUBSET_PREFIX = 'catalog-subset:'

/** Vite's convention for a module id that has no file of its own. */
const RESOLVED_PREFIX = `\0${CATALOG_SUBSET_PREFIX}`

/** A parsed subset import: the catalog file and the keys or key prefixes to keep. */
export interface CatalogSubsetRequest {
  /** Absolute path of the catalog JSON. */
  catalogFile: string
  /** Exact keys, and key prefixes ending in a dot. */
  selectors: string[]
}

/**
 * Reads a `catalog-subset:` import specifier.
 *
 * @param specifier the import as written, with or without the `catalog-subset:` prefix.
 * @param sharedSourceRoot absolute path of `packages/shared/src`, which the catalog path is relative to.
 * @throws when the specifier names no keys, or a file outside a `messages` folder of the shared sources.
 */
export function parseCatalogSubsetSpecifier(specifier: string, sharedSourceRoot: string): CatalogSubsetRequest {
  const body = specifier.startsWith(CATALOG_SUBSET_PREFIX) ? specifier.slice(CATALOG_SUBSET_PREFIX.length) : specifier
  const [relativePath, query = ''] = body.split('?', 2)
  const selectors = (new URLSearchParams(query).get('keys') ?? '')
    .split(',')
    .map((selector) => selector.trim())
    .filter(Boolean)
  if (selectors.length === 0) {
    throw new Error(`${specifier} names no keys; add ?keys=<key or prefix.>,...`)
  }

  // Only wording catalogs may be read this way, never an arbitrary file next to the sources.
  const catalogFile = path.resolve(sharedSourceRoot, relativePath ?? '')
  const insideShared = catalogFile.startsWith(`${path.resolve(sharedSourceRoot)}${path.sep}`)
  if (!insideShared || !/[\\/]messages[\\/][^\\/]+\.json$/.test(catalogFile)) {
    throw new Error(`${specifier} must name a catalog JSON in a messages folder of packages/shared/src`)
  }
  return { catalogFile, selectors }
}

/**
 * The entries of a catalog that a subset keeps.
 *
 * @param catalog the whole catalog.
 * @param selectors exact keys, and key prefixes ending in a dot.
 * @throws when a selector matches no entry, which means the key was renamed or removed.
 */
export function pickCatalogEntries(catalog: Readonly<Record<string, string>>, selectors: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const selector of selectors) {
    const isPrefix = selector.endsWith('.')
    let matched = false
    for (const [key, value] of Object.entries(catalog)) {
      if (isPrefix ? key.startsWith(selector) : key === selector) {
        picked[key] = value
        matched = true
      }
    }
    if (!matched) {
      throw new Error(`catalog subset selector "${selector}" matches no key`)
    }
  }
  return picked
}

/**
 * The module source for a subset import, read from the catalog on disk.
 *
 * @returns the module code and the catalog file it was read from, for the bundler to watch.
 */
export function catalogSubsetModule(specifier: string, sharedSourceRoot: string): { code: string; catalogFile: string } {
  const { catalogFile, selectors } = parseCatalogSubsetSpecifier(specifier, sharedSourceRoot)
  const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')) as Record<string, string>
  const entries = pickCatalogEntries(catalog, selectors)
  return { code: `export default ${JSON.stringify(entries)}\n`, catalogFile }
}

/**
 * Vite plugin resolving `catalog-subset:` imports, in the dev server and the build alike.
 *
 * @param sharedSourceRoot absolute path of `packages/shared/src`.
 */
export function catalogSubset(sharedSourceRoot: string): Plugin {
  return {
    name: 'printstream:catalog-subset',
    enforce: 'pre',
    resolveId(source) {
      return source.startsWith(CATALOG_SUBSET_PREFIX) ? `\0${source}` : null
    },
    load(id) {
      if (!id.startsWith(RESOLVED_PREFIX)) {
        return null
      }
      const { code, catalogFile } = catalogSubsetModule(id.slice(1), sharedSourceRoot)
      // A wording edit in the catalog reloads the subset in the dev server.
      this.addWatchFile(catalogFile)
      return code
    }
  }
}
