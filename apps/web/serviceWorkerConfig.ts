/**
 * How the service worker answers NAVIGATIONS, and why every option here is what it is.
 *
 * Extracted from `vite.config.ts` so it can be asserted on
 * (`src/lib/serviceWorkerRouting.test.ts`). It is worth that on its own: every mistake
 * this file has made was invisible in the source and only observable in the generated
 * `dist/sw.js`, because the thing that decides behaviour is the ORDER workbox registers
 * routes in, which nothing in the config states.
 *
 * The rule underneath all of it: a navigation must be able to reach the network, and the
 * only cached shell worth falling back to is the PRECACHED one. Precache-first
 * navigations pin a client to a build that no user action can shift, which on an iOS
 * home-screen app (no hard refresh, no devtools) leaves deleting and re-adding the app as
 * the only cure. Any runtime cache of navigations is worse than none, because nothing
 * prunes it: `cleanupOutdatedCaches` only deletes caches whose name contains `-precache-`,
 * while precache activation deletes the previous build's chunks, so a runtime-cached shell
 * outlives the assets it references and offline becomes a blank page.
 *
 * Counterpart: `src/lib/appStaleness.ts`, whose reload only does anything because
 * navigations are network-first here.
 *
 * One sub-resource route sits after the navigation route: the translated catalogs, kept out of
 * the precache and cached when first loaded under the worker (see `chunkFileName` and the catalog
 * route below).
 */
import type { VitePWAOptions } from 'vite-plugin-pwa'

type WorkboxOptions = Partial<VitePWAOptions>['workbox']

/**
 * A translated wording catalog's module: `messages/<identity>.json`, public or private, other than
 * `en-US`. The English catalogs stay precached: the public one is bundled as the synchronous
 * fallback, and the private one, which the public tool pages import on demand (for English readers,
 * or when a translation fails), is also a static import of the app's private module, so it must load
 * offline like the rest of the app.
 */
const TRANSLATED_CATALOG_MODULE = /[\\/]messages[\\/](?!en-US\.json$)[a-z]{2}-[A-Z]{2}\.json$/

/**
 * Names the build's chunks (`build.rolldownOptions.output.chunkFileNames`). A translated catalog
 * gets a `catalog-` prefix so the service worker can tell it apart by name alone (see the
 * `globIgnores` and the catalog route below); every other chunk keeps Vite's default name.
 *
 * @param chunk the chunk being named; only its entry module matters.
 * @returns the file name pattern for that chunk.
 */
export function chunkFileName(chunk: { facadeModuleId: string | null }): string {
  const translatedCatalog = chunk.facadeModuleId !== null && TRANSLATED_CATALOG_MODULE.test(chunk.facadeModuleId)
  if (translatedCatalog) {
    return 'assets/catalog-[name]-[hash].js'
  }
  return 'assets/[name]-[hash].js'
}

export const workboxConfig: WorkboxOptions = {
  cleanupOutdatedCaches: true,
  clientsClaim: true,
  maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
  // The OpenCASCADE build is ~7.6 MB and is only reached when someone imports a STEP file
  // in the 3MF editor. Precaching it would make every install pay that download up front
  // (and trip the size limit above, which fails the build); it is fetched on demand.
  // The served-build probe must describe the network, never the worker's precache.
  // The translated catalogs come to about 1 MB gzipped and a user reads one language, so they are
  // not precached: every install would otherwise download all of them. The catalog route below
  // caches the one in use instead. The pattern takes only the `catalog-xx-XX-` shape the route
  // matches, so no other chunk can drop out of the precache without being cached there.
  globIgnores: ['**/occt-import-js*.wasm', '**/build-id.json', '**/assets/catalog-[a-z][a-z]-[A-Z][A-Z]-*.js'],
  // OFF, and it must stay off. vite-plugin-pwa defaults it to `index.html`, which
  // registers a precache-first NavigationRoute BEFORE any `runtimeCaching` entry. Workbox
  // takes the first matching route, so leaving it set silently turns the route below into
  // dead code.
  navigateFallback: undefined,
  // Also off, for the same reason one level down, and this one is subtler. Precaching
  // registers ahead of every runtime route, and with the default
  // `directoryIndex: 'index.html'` workbox rewrites a navigation to `/` into
  // `/index.html`, which IS a precache entry. So `/` alone stayed precache-first even with
  // `navigateFallback` off: the landing page, and the manifest `id`, was the one path the
  // fix did not reach.
  directoryIndex: null,
  runtimeCaching: [{
    // Workbox serializes this with `.toString()` and evaluates it inside the worker, so it
    // must be entirely SELF-CONTAINED: a reference to any module-scope constant compiles
    // fine here and is a ReferenceError in the browser. Hence the inline literals. The
    // exclusions mirror what used to live in `navigateFallbackDenylist`, and are
    // case-insensitive because Express routes case-insensitively, so `/API/...` reaches
    // the API and must not be treated as a page. `serviceWorkerRouting.test.ts` calls this
    // exact function rather than a copy of its rules.
    urlPattern: ({ request, url }) => request.mode === 'navigate'
      && !/^\/api(?:\/|$)/i.test(url.pathname)
      && !/^\/ws(?:\/|$)/i.test(url.pathname),
    // `NetworkOnly`, not `NetworkFirst`, so there is no runtime cache to go stale (see the
    // module header). The fallback below is what keeps offline working.
    handler: 'NetworkOnly',
    options: {
      // NO `networkTimeoutSeconds`, and it cannot be added: workbox-build hard-fails the
      // build unless the handler is `NetworkFirst`, and `NetworkFirst` is what reintroduces
      // the stale runtime cache. Its timeout would not help regardless, because it resolves
      // to whatever is in that cache and falls through to the full fetch on a miss.
      //
      // The accepted cost: a NAVIGATION on a barely-alive connection now waits for the
      // browser's own fetch timeout, where precache-first painted instantly. Offline is
      // unaffected (the fetch rejects at once and the fallback is immediate), and the SPA
      // only navigates on a cold launch, so this is the first paint on bad wifi, not
      // ongoing use. Taken deliberately: the alternative is a client that cannot be
      // updated by any means, which is the bug this whole change exists to fix.
      //
      // The precached `index.html` is the only shell guaranteed to match the precached
      // assets. Serving it also IMPROVES the previous behaviour: a deep link never visited
      // offline now resolves to the app instead of failing.
      precacheFallback: { fallbackURL: 'index.html' },
      plugins: [{
        // A 5xx resolves like any other response, so without this a mid-deploy 502 would
        // paint the proxy's error page where the app shell belongs.
        fetchDidSucceed: async ({ response }: { response: Response }) => {
          if (response.ok) return response
          throw new Error(`Navigation request failed with ${response.status}`)
        }
      }]
    }
  }, {
    // The translated catalogs left out of the precache (see `globIgnores`). Cache-first is safe
    // because the names are content-hashed: a URL's bytes never change. Self-contained for the
    // same reason as the matcher above.
    urlPattern: ({ url }) => /^\/assets\/catalog-[a-z]{2}-[A-Z]{2}-[\w-]+\.js$/.test(url.pathname),
    handler: 'CacheFirst',
    options: {
      cacheName: 'printstream-catalogs',
      // Nothing else prunes a runtime cache (`cleanupOutdatedCaches` only touches precaches), and
      // each build renames its catalogs, so the cap keeps the newest few: the shown language's
      // public and private catalog across a language switch and a couple of builds.
      expiration: { maxEntries: 8, purgeOnQuotaError: true },
      plugins: [{
        // The API answers an unknown path with `index.html` and a 200, and cache-first would keep
        // that page under a catalog's URL for the whole build. Only a script is kept. Self-contained,
        // like the matcher.
        cacheWillUpdate: async ({ response }: { response: Response }) => {
          const isScript = (response.headers.get('content-type') ?? '').includes('javascript')
          return response.status === 200 && isScript ? response : null
        }
      }]
    }
  }],
  skipWaiting: true,
  // Pulled in verbatim by the generated service worker. Adds the `push` and
  // `notificationclick` listeners used by the notifications-browser plugin.
  importScripts: ['/push-handler.js']
}
