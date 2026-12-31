import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import { devkitViteServer } from '@dynamic-solutions-canada/devkit/vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { devApiProxy } from './devApiProxy.ts'
import { catalogSubset } from './catalogSubset.ts'
import { devJsonImportAttributes } from './devJsonImportAttributes.ts'
import { webBuildIdPlugin } from './webBuildIdPlugin.ts'
import { zodWithoutEval } from './zodWithoutEval.ts'
import { chunkFileName, workboxConfig } from './serviceWorkerConfig.ts'

const pwaIconVersion = '20260519a'
const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url))
const sharedSourceEntry = fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url))
const sharedThreeMfSourceEntry = fileURLToPath(new URL('../../packages/shared/src/three-mf/index.ts', import.meta.url))
const sharedLocalizedTextSourceEntry = fileURLToPath(new URL('../../packages/shared/src/messages/localized-text.ts', import.meta.url))
const sharedPrivateSourceEntry = fileURLToPath(new URL('../../packages/shared/src/private/index.ts', import.meta.url))
const sharedPrivateExists = existsSync(sharedPrivateSourceEntry)
const sharedSourceRoot = fileURLToPath(new URL('../../packages/shared/src', import.meta.url))

/** The `VITE_`-prefixed entries of a process environment, in `loadEnv`'s shape so they can layer. */
function pickViteEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter(([key, value]) => key.startsWith('VITE_') && value !== undefined)
  ) as Record<string, string>
}

export default defineConfig(({ command, mode }) => {
  const fileEnv = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), 'VITE_')
  // `loadEnv` reads .env FILES only, so a value exported by a parent process would be silently
  // ignored. Multi-checkout dev mode (via @dynamic-solutions-canada/devkit) publishes the port and hostname for
  // this checkout that way, so process.env has to win -- and it also lets a one-off
  // `VITE_API_PORT=4001 npm run dev` work, which reads like it should and previously did not.
  const env = { ...fileEnv, ...pickViteEnv(process.env) }
  // Where dev requests to /api and /ws go. Defaults to the API this repo's
  // `npm run dev` starts; overridable so a second web+API pair can run on spare
  // ports without disturbing the one already in use.
  const apiPort = env.VITE_API_PORT ?? '4000'
  return {
    cacheDir: '.vite',
    envDir: '../..',
    // Translated catalog chunks get a recognisable name for the service worker
    // (`serviceWorkerConfig.ts`); every other chunk keeps the default.
    build: { rolldownOptions: { output: { chunkFileNames: chunkFileName } } },
    optimizeDeps: {
      // The model-studio mesh-parse web worker imports three + three-stdlib. Without
      // pre-bundling, dev serves their raw ESM graph (hundreds of modules) into the
      // worker context, which stalls the worker from ever starting here, so the STL/STEP
      // preview hangs until the worker-task timeout falls back to a slow main-thread
      // parse. Pre-bundling them makes the worker load one optimized chunk.
      include: ['three', 'three-stdlib']
    },
    resolve: command === 'serve'
      ? {
          // Entries are prefix-matched in order, so every subpath must come
          // BEFORE the bare package or it resolves to `.../index.ts/<subpath>`.
          // The private alias only exists on private checkouts (the public
          // export deletes packages/shared/src/private).
          alias: {
            ...(sharedPrivateExists ? { '@printstream/shared/private': sharedPrivateSourceEntry } : {}),
            '@printstream/shared/three-mf': sharedThreeMfSourceEntry,
            '@printstream/shared/localized-text': sharedLocalizedTextSourceEntry,
            '@printstream/shared': sharedSourceEntry
          }
        }
      : undefined,
    // Workers run under the same policy as the page but do not inherit its plugins.
    worker: { plugins: () => [zodWithoutEval()] },
    plugins: [
      devApiProxy(apiPort),
      // Dev only: the translated catalogs' dynamic JSON imports (see the plugin's header).
      devJsonImportAttributes(),
      // `catalog-subset:` imports: a few catalog entries a page shows before its catalog loads.
      catalogSubset(sharedSourceRoot),
      react(),
      webBuildIdPlugin(),
      zodWithoutEval(),
      VitePWA({
        registerType: 'autoUpdate',
        workbox: workboxConfig,
        manifest: {
          name: 'PrintStream',
          short_name: 'PrintStream',
          description: 'Monitor and manage your 3D printers, print jobs and model library.',
          theme_color: '#0d1322',
          background_color: '#070b14',
          display: 'standalone',
          // `launch` reopens the last workspace instead of the chooser (`isWorkspaceLaunchSearch`).
          start_url: '/workspaces?launch=1',
          id: '/',
          icons: [
            {
              src: `/icon-192.png?v=${pwaIconVersion}`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any'
            },
            {
              src: `/icon-512.png?v=${pwaIconVersion}`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any'
            },
            {
              src: `/maskable-icon-192.png?v=${pwaIconVersion}`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'maskable'
            },
            {
              src: `/maskable-icon-512.png?v=${pwaIconVersion}`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable'
            }
          ]
        }
      })
    ],
    server: {
      // Port, bind address, allowed hosts and the `.worktrees/` watch ignore come from devkit
      // (`devkitViteServer`, see its README): the port devkit's proxy publishes for this checkout,
      // an explicit IPv4 bind under devkit (Docker Desktop's WSL forwarding does not relay the IPv6
      // wildcard), and every hostname routed here, including a tunnel's (`VITE_DEV_ALLOWED_HOSTS`).
      ...devkitViteServer(env),
      // The port is an identity under devkit, not a preference: falling through to the next port
      // would start a web server the advertised hostname cannot reach. Outside devkit, keep Vite's
      // ordinary fallback for standalone use.
      strictPort: Boolean(env.VITE_DEV_PORT),
      // Enforce a CSP in dev so the resource directives (notably img/media/connect
      // for camera frames + proxied MJPEG) are exercised here, matching the policy
      // the API serves in production (apps/api/src/lib/content-security-policy.ts).
      // Dev needs the HMR relaxations the prod policy omits: 'unsafe-eval' for the
      // module runtime/react-refresh and ws: for the HMR socket. Camera-relevant
      // directives stay strict so a real camera test is meaningful.
      headers: {
        'Content-Security-Policy': [
          "default-src 'self'",
          "base-uri 'self'",
          "frame-ancestors 'none'",
          "object-src 'none'",
          "form-action 'self'",
          // Provider cover hosts mirror the API's policy
          // (`apps/api/src/lib/content-security-policy.ts`, derived from
          // `REMOTE_IMPORT_THUMBNAIL_CSP_SOURCES`). Literal here like the other
          // cross-origin hosts, so the config stays free of runtime imports.
          "img-src 'self' data: blob: https://*.paddle.com https://bblmw.com https://*.bblmw.com https://makerworld.com https://*.makerworld.com https://printables.com https://*.printables.com",
          "media-src 'self' data: blob:",
          "font-src 'self' data:",
          "style-src 'self' 'unsafe-inline' https://*.paddle.com",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.paddle.com",
          "connect-src 'self' ws: wss: https://*.paddle.com https://printstream.app",
          "frame-src 'self' https://*.paddle.com",
          "worker-src 'self' blob:",
          // The Vite proxy forwards this to the local API's violation sink, so
          // dev violations land in the API log like they do in production.
          'report-uri /api/csp-report'
        ].join('; ')
      },
      // HMR is left to Vite's client inference rather than a forced host/port: the client dials the
      // SAME origin that served the page, ws://localhost:5173 for local access and
      // wss://<proxy-host>(:443) through the tunnel, so BOTH access paths get HMR. The old
      // VITE_DEV_HMR_HOST → { host, protocol:'wss', clientPort:443 } override fixed the tunnel but
      // broke localhost, because one static socket target can't serve both.
      fs: {
        allow: [workspaceRoot]
      },
      // WebSocket upgrades only. Plain HTTP `/api` traffic goes through the devApiProxy
      // plugin above instead of this http-proxy-based config: http-proxy wedges a share of
      // requests that follow an aborted large response (see the measurements in devApiProxy.ts).
      // Upgrades never reach a connect middleware, so these two entries stay here.
      // Target is overridable so a second dev web server can be pointed at a
      // second API: running one of each on spare ports is how you exercise
      // in-progress API changes without restarting the one you are using.
      proxy: {
        '/api/bridge-runtime/connect': { target: `ws://localhost:${apiPort}`, ws: true },
        '/ws': { target: `ws://localhost:${apiPort}`, ws: true }
      }
    }
  }
})
