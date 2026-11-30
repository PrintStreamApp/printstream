/**
 * Pins the service worker's navigation policy.
 *
 * This exists because every bug this config has had was invisible in review. What decides
 * behaviour is the ORDER workbox registers routes in, which the config never states, so a
 * setting that reads as correct can silently make the route below it dead code. Two
 * separate options had to be turned off before a navigation to `/` actually reached the
 * network, and the second was found only by reading the generated `dist/sw.js`.
 *
 * Asserted against the real exported config, and the matcher is CALLED rather than
 * re-described, so the test cannot agree with a copy of the rules while the shipped
 * function says something else.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { wordingCatalogs } from '@printstream/shared'
import { chunkFileName, workboxConfig } from '../../serviceWorkerConfig'

type NavigationMatcher = (context: { request: { mode: string }; url: URL }) => boolean

const appShellRoute = workboxConfig?.runtimeCaching?.[0]
const matches = (pathname: string, mode = 'navigate'): boolean => (
  (appShellRoute!.urlPattern as unknown as NavigationMatcher)({
    request: { mode },
    url: new URL(pathname, 'https://printstream.app')
  })
)

test('navigation fallbacks that would pre-empt the network route stay off', () => {
  // `navigateFallback` registers a precache-first NavigationRoute ahead of every runtime
  // route. `directoryIndex` is the subtler one: left at its 'index.html' default, workbox
  // rewrites a navigation to `/` into `/index.html`, which IS a precache entry, so `/`
  // alone stayed precache-first and unshiftable. Both must be off, or a client whose
  // update check never runs cannot reach a new build by any user action.
  assert.equal(workboxConfig?.navigateFallback, undefined)
  assert.equal(workboxConfig?.directoryIndex, null)
})

test('the app shell is served network-only with no runtime cache of its own', () => {
  // A runtime cache of navigations is worse than none: nothing prunes it, while precache
  // activation deletes the previous build's chunks, so a cached shell outlives the assets
  // it references and offline becomes a blank page on a route the user had visited.
  assert.equal(appShellRoute?.handler, 'NetworkOnly')
  assert.equal((appShellRoute?.options as { cacheName?: string } | undefined)?.cacheName, undefined)
})

test('offline falls back to the precached shell', () => {
  const options = appShellRoute?.options as {
    precacheFallback?: { fallbackURL?: string }
    networkTimeoutSeconds?: number
  } | undefined
  assert.equal(options?.precacheFallback?.fallbackURL, 'index.html')
  // Asserted as ABSENT rather than merely omitted: workbox-build hard-fails the build if
  // this is set alongside any handler but `NetworkFirst`, and `NetworkFirst` is exactly
  // the runtime cache this route must not have.
  assert.equal(options?.networkTimeoutSeconds, undefined)
})

test('the app shell route claims page navigations, including the root', () => {
  for (const pathname of ['/', '/workspaces', '/printers', '/library?folder=x', '/3mf-editor', '/pricing']) {
    assert.equal(matches(pathname), true, pathname)
  }
})

test('it never claims API or WebSocket paths', () => {
  for (const pathname of ['/api', '/api/', '/api/printers', '/ws', '/ws/']) {
    assert.equal(matches(pathname), false, pathname)
  }
  // Express routes case-insensitively, so these reach the API and must not be treated as
  // pages, or the worker would answer them with the app shell.
  assert.equal(matches('/API/printers'), false)
  assert.equal(matches('/WS'), false)
})

test('it does not claim non-navigation requests', () => {
  // Sub-resources must keep falling through to the precache and the network.
  assert.equal(matches('/assets/index-abc123.js', 'cors'), false)
  assert.equal(matches('/icon-192.png', 'no-cors'), false)
})

test('a path that merely starts with the letters api is still a page', () => {
  // `/apiary` is a page; only a real `/api` segment is excluded.
  assert.equal(matches('/apiary'), true)
  assert.equal(matches('/wsx'), true)
})

type CatalogMatcher = (context: { url: URL }) => boolean

const catalogRoute = workboxConfig?.runtimeCaching?.[1]
const isCatalog = (pathname: string): boolean => (
  (catalogRoute!.urlPattern as unknown as CatalogMatcher)({ url: new URL(pathname, 'https://printstream.app') })
)
const translatedCatalogs = wordingCatalogs.filter((catalog) => catalog !== 'en-US')

test('every translated catalog chunk, public and private, gets the catalog name, and nothing else does', () => {
  for (const catalog of translatedCatalogs) {
    for (const folder of ['/repo/packages/shared/src/messages', '/repo/packages/shared/src/private/messages']) {
      assert.equal(chunkFileName({ facadeModuleId: `${folder}/${catalog}.json` }), 'assets/catalog-[name]-[hash].js', `${folder}/${catalog}`)
    }
  }
  // The English catalogs, public and private, are precached like the rest of the app.
  for (const folder of ['/repo/packages/shared/src/messages', '/repo/packages/shared/src/private/messages']) {
    assert.equal(chunkFileName({ facadeModuleId: `${folder}/en-US.json` }), 'assets/[name]-[hash].js', `${folder}/en-US`)
  }
  assert.equal(chunkFileName({ facadeModuleId: '/repo/apps/web/src/App.tsx' }), 'assets/[name]-[hash].js')
  assert.equal(chunkFileName({ facadeModuleId: null }), 'assets/[name]-[hash].js')
})

test('translated catalogs are left out of the precache and cached on first use instead', () => {
  // A user reads one language, so precaching all of them made every install download the rest.
  assert.ok(workboxConfig?.globIgnores?.includes('**/assets/catalog-[a-z][a-z]-[A-Z][A-Z]-*.js'))
  assert.equal(catalogRoute?.handler, 'CacheFirst')
  for (const catalog of translatedCatalogs) {
    assert.equal(isCatalog(`/assets/catalog-${catalog}-D4wlS0ab.js`), true, catalog)
    assert.equal(isCatalog(`/assets/catalog-${catalog}-QdGsPuX-.js`), true, catalog)
  }
  for (const pathname of ['/assets/index-CAjcNFUl.js', '/assets/i18n-DrIwZIqP.js', '/assets/de-DE-3N67DHuR.js', '/', '/assets/catalog-de-DE-x.css']) {
    assert.equal(isCatalog(pathname), false, pathname)
  }
})

test('the catalog cache is capped, because nothing else prunes a runtime cache', () => {
  // Each build renames its catalogs and `cleanupOutdatedCaches` only deletes precaches.
  const options = catalogRoute?.options as { expiration?: { maxEntries?: number } } | undefined
  assert.ok((options?.expiration?.maxEntries ?? 0) > 0)
})

test('the catalog cache keeps only scripts, never the app shell served for a missing file', async () => {
  // The API answers an unknown path with `index.html` and a 200; cache-first would keep it for the build.
  const plugins = (catalogRoute?.options as { plugins?: Array<{ cacheWillUpdate?: (context: { response: Response }) => Promise<Response | null> }> } | undefined)?.plugins
  const cacheWillUpdate = plugins?.find((plugin) => plugin.cacheWillUpdate)?.cacheWillUpdate
  assert.ok(cacheWillUpdate)
  const script = new Response('export default {}', { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8' } })
  assert.equal(await cacheWillUpdate({ response: script }), script)
  assert.equal(await cacheWillUpdate({ response: new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }) }), null)
  assert.equal(await cacheWillUpdate({ response: new Response('', { status: 404, headers: { 'content-type': 'text/javascript' } }) }), null)
})
