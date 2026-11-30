/**
 * esbuild helpers for tests that bundle web code to check what ships with it, such as which
 * wording catalogs a worker or a page chunk carries (`workerCatalogs.test.ts`,
 * `private/cloud/publicToolChrome.test.ts`).
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'esbuild'
import { CATALOG_SUBSET_PREFIX, catalogSubsetModule } from '../../catalogSubset'
import { WEB_SRC_ROOT } from './sourceTree'

/** The repository root, the bundles' working directory. */
export const repoRoot = path.resolve(WEB_SRC_ROOT, '../../..')

const sharedSourceRoot = path.join(repoRoot, 'packages/shared/src')

/**
 * The shared package's entry points, resolved to source as the Vite dev server does, so the check
 * needs no build of `packages/shared`. The private entry exists only on private checkouts (the
 * public export deletes it), and it carries the cloud catalogs, so it is mapped whenever present.
 */
function sharedEntryPoints(): Record<string, string> {
  const entries: Record<string, string> = {
    '@printstream/shared': 'index.ts',
    '@printstream/shared/three-mf': 'three-mf/index.ts',
    '@printstream/shared/localized-text': 'messages/localized-text.ts'
  }
  if (existsSync(path.join(sharedSourceRoot, 'private/index.ts'))) {
    entries['@printstream/shared/private'] = 'private/index.ts'
  }
  return entries
}

/**
 * Resolves the shared package to source and leaves third-party packages external, since only
 * first-party code can reach the catalogs. Any other `@printstream/*` import is refused, so a
 * workspace package this helper does not map cannot carry catalogs past a check unseen.
 * `catalog-subset:` imports load the entries they pick, as the Vite build does
 * (`apps/web/catalogSubset.ts`).
 */
export function firstPartySourceOnly(): Plugin {
  const entries = sharedEntryPoints()
  return {
    name: 'first-party-source-only',
    setup(builder) {
      builder.onResolve({ filter: new RegExp(`^${CATALOG_SUBSET_PREFIX}`) }, (args) => ({ path: args.path, namespace: 'catalog-subset' }))
      builder.onLoad({ filter: /.*/, namespace: 'catalog-subset' }, (args) => {
        const { code, catalogFile } = catalogSubsetModule(args.path, sharedSourceRoot)
        return { contents: code, loader: 'js', watchFiles: [catalogFile] }
      })
      builder.onResolve({ filter: /^[^./]/ }, (args) => {
        const entry = entries[args.path]
        if (entry) return { path: path.join(sharedSourceRoot, entry) }
        if (args.path.startsWith('@printstream/')) {
          return { errors: [{ text: `${args.path} is not mapped by test-utils/firstPartyBundle.ts; add it so its catalogs are checked` }] }
        }
        return { path: args.path, external: true }
      })
    }
  }
}
