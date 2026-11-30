/**
 * Express application wiring. Keeps middleware and route mounting in one
 * place; route handlers stay thin and delegate to modules under `src/lib`.
 */
import { tagsRouter } from './routes/tags.js'
import cors from 'cors'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import helmet from 'helmet'
import { buildSecurityHeaderOptions } from './lib/security-headers.js'
import { clientOrigins } from './lib/client-origins.js'
import { env } from './lib/env.js'
import { buildContentSecurityPolicy } from './lib/content-security-policy.js'
import { installAuthContext } from './lib/auth-context.js'
import { installWorkspaceContext } from './lib/workspace-context.js'
import { installRequestContext, getCorrelationId } from './lib/request-context.js'
import { WEB_BUILD_ID_HEADER } from '@printstream/shared'
import { getServedWebBuildId } from './lib/web-build-id.js'
import { isMetricsEnabled, recordHttpRequest } from './lib/metrics.js'
import { HttpError, httpErrorBody } from './lib/http-error.js'
import { authRouter } from './routes/auth.js'
import { cspReportRouter } from './routes/csp-report.js'
import { healthRouter } from './routes/health.js'
import { appRouter } from './routes/app.js'
import { serverBackupsRouter } from './routes/server-backups.js'
import { printersRouter } from './routes/printers.js'
import { libraryRouter } from './routes/library.js'
import { jobsRouter } from './routes/jobs.js'
import { cameraRouter } from './routes/camera.js'
import { logsRouter } from './routes/logs.js'
import { adminPluginsRouter } from './routes/admin-plugins.js'
import { pluginCatalogRouter } from './routes/plugin-catalog.js'
import { notificationsRouter } from './routes/notifications.js'
import { printDispatchRouter } from './routes/print-dispatch.js'
import { slicingRouter } from './routes/slicing.js'
import { editorRouter } from './routes/editor.js'
import { deleteOperationsRouter } from './routes/delete-operations.js'
import { printerViewsRouter } from './routes/printer-views.js'
import { licenseRouter } from './routes/license.js'
import { registerLicenseEnforcement } from './lib/license-enforcement.js'
import { startLicenseRefreshScheduler } from './lib/license-refresh-client.js'
import { settingsRouter } from './routes/settings.js'
import { bridgesRouter } from './routes/bridges.js'
import { bridgeRuntimeRouter } from './routes/bridge-runtime.js'
import { workspaceStatsRouter } from './routes/stats.js'
import { pluginRegistry } from './plugin/registry.js'
import { installAuditLogCapture } from './lib/audit-logs.js'
import { installFeatureUsageCapture } from './lib/feature-usage.js'
import { installLogCapture } from './lib/logs.js'
import { createRateLimitMiddleware } from './lib/rate-limit.js'
import { registerPrivateModules } from './lib/private-modules.js'
import { isSelfHostedDeployment } from './lib/deployment-mode.js'
import { installWebApp } from './lib/serve-web.js'
import { mobileDiscoveryRouter } from './routes/mobile-discovery.js'
import { androidAssetLinksRouter } from './routes/android-asset-links.js'

installLogCapture()

export const app = express()

// When running behind a reverse proxy (nginx, Caddy, etc) Express
// needs to know how many hops to trust so `req.ip` / `req.protocol`
// reflect the real client. Configured via `TRUST_PROXY`; off by
// default for direct-to-internet deployments.
if (env.TRUST_PROXY) {
  const value = env.TRUST_PROXY.trim()
  if (value === 'true' || value === 'false') {
    app.set('trust proxy', value === 'true')
  } else if (/^\d+$/.test(value)) {
    app.set('trust proxy', Number.parseInt(value, 10))
  } else {
    // Comma-separated IP/CIDR list: Express accepts a string or array.
    app.set('trust proxy', value.split(',').map((entry) => entry.trim()).filter(Boolean))
  }
}

// Establish the per-request correlation id first, so every log line emitted
// while handling a request (including rate-limit/auth/workspace failures) shares
// one id and the `X-Request-Id` response header is always set.
app.use(installRequestContext())

// Record HTTP request duration when metrics are enabled. The finish listener is
// only attached in that case, so the disabled path stays zero-overhead. Routes
// are labelled by their matched pattern (`/api/printers/:id`) to bound series
// cardinality; unmatched requests collapse to a single `unmatched` label.
app.use((request: Request, response: Response, next: NextFunction) => {
  if (isMetricsEnabled()) {
    const startedAt = performance.now()
    response.on('finish', () => {
      const route = `${request.baseUrl ?? ''}${request.route?.path ?? ''}` || 'unmatched'
      recordHttpRequest({
        method: request.method,
        route,
        statusCode: response.statusCode,
        durationMs: performance.now() - startedAt
      })
    })
  }
  next()
})

const allowedOrigins = new Set(clientOrigins())

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true)
        return
      }
      callback(null, false)
    },
    credentials: true,
    // Let the browser read rate-budget headers so uploads can self-pace, and the
    // served-bundle id so a stale client can notice itself (see below).
    exposedHeaders: [
      'Retry-After',
      'RateLimit-Limit',
      'RateLimit-Remaining',
      'RateLimit-Reset',
      WEB_BUILD_ID_HEADER
    ]
  })
)
// Advertise which web bundle this server is serving, so a browser running an older one
// finds out on its next API call. The WS `hello` frame carries the same value and is the
// primary channel, but it only reaches routes that hold a socket: the PWA's own
// `start_url` (`/workspaces`) and the public tools open none, so without this header a
// home-screen app could sit on its landing route indefinitely without ever asking.
// Scoped to `/api` on purpose, so it stays off the year-immutable asset responses.
// Counterpart: `apps/web/src/lib/appStaleness.ts`.
app.use('/api', (_request: Request, response: Response, next: NextFunction) => {
  const webBuildId = getServedWebBuildId()
  if (webBuildId) response.setHeader(WEB_BUILD_ID_HEADER, webBuildId)
  next()
})
// Helmet's other protections stay on; we set our own CSP below (helmet's strict
// default would block the proxied MJPEG / blob: camera frames). HSTS is production-only:
// see `lib/security-headers.ts` for why sending it over plain-HTTP dev is actively harmful.
app.use(helmet(buildSecurityHeaderOptions(env.NODE_ENV)))
// Content-Security-Policy for the served SPA: restores XSS defense-in-depth while
// allowing the camera/stream resource paths. Report-only by default (safe); set
// CSP_ENFORCE=true to enforce. See content-security-policy.ts.
const cspHeaderName = env.CSP_ENFORCE ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only'
const cspHeaderValue = buildContentSecurityPolicy({
  analyticsOrigin: env.CSP_ANALYTICS_ORIGIN,
  reportUri: '/api/csp-report'
})
app.use((_request: Request, response: Response, next: NextFunction) => {
  response.setHeader(cspHeaderName, cspHeaderValue)
  next()
})
// The Android shell validates the product and canonical origin before it loads
// any remote code into its bridge-enabled WebView. Keep this ahead of auth and
// audit middleware: it is a static-like, account-free discovery document.
app.use('/.well-known', mobileDiscoveryRouter)
app.use('/.well-known', androidAssetLinksRouter)
const skipHealthChecks = (request: Request) => request.originalUrl.startsWith('/api/health')
app.use('/api', createRateLimitMiddleware({
  name: 'api-preauth',
  windowMs: 60_000,
  max: 1_800,
  skip: skipHealthChecks
}))
// CSP violation reports: browser-generated, unauthenticated, and bursty.
// Mounted before the auth/audit middlewares and the general write limiter so a
// report burst can't consume an anonymous IP's API write budget.
app.use('/api/csp-report', createRateLimitMiddleware({
  name: 'csp-report',
  windowMs: 60_000,
  max: 30
}), cspReportRouter)
// Capture the raw request buffer so webhook routes (e.g. Paddle billing in the
// private cloud module) can verify HMAC signatures over the exact bytes received.
app.use(express.json({
  limit: '4mb',
  verify: (request, _response, buffer) => {
    ;(request as express.Request & { rawBody?: Buffer }).rawBody = buffer
  }
}))
app.use(installAuthContext({ demoMode: false }))
app.use(installWorkspaceContext())
app.use(installAuditLogCapture())
// Feature-usage telemetry: a no-op unless a deployment registers a recorder
// (the private cloud module does; OSS never does). See lib/feature-usage.ts.
app.use(installFeatureUsageCapture())

app.use('/api/auth', createRateLimitMiddleware({
  name: 'auth',
  windowMs: 60_000,
  max: 120
}))
app.use('/api/plugins/auth-local/email-codes', createRateLimitMiddleware({
  name: 'auth-local-email-codes',
  windowMs: 15 * 60_000,
  max: 20
}))
app.use('/api/plugins/auth-password/sign-in', createRateLimitMiddleware({
  name: 'auth-password-sign-in',
  windowMs: 15 * 60_000,
  max: 20
}))
app.use('/api/plugins/auth-password/password-reset', createRateLimitMiddleware({
  name: 'auth-password-reset',
  windowMs: 15 * 60_000,
  max: 20
}))
app.use('/api', createRateLimitMiddleware({
  name: 'api-read',
  windowMs: 60_000,
  max: 900,
  methods: ['GET', 'HEAD'],
  skip: skipHealthChecks
}))
app.use('/api', createRateLimitMiddleware({
  name: 'api-write',
  windowMs: 60_000,
  max: 120,
  methods: ['POST', 'PATCH', 'PUT', 'DELETE'],
  skip: skipHealthChecks
}))

app.use('/api/auth', authRouter)
app.use('/api/health', healthRouter)
app.use('/api/app', appRouter)
app.use('/api/server-backups', serverBackupsRouter)
app.use('/api/printers', printersRouter)
app.use('/api/printer-views', printerViewsRouter)
app.use('/api/library', libraryRouter)
app.use('/api/tags', tagsRouter)
app.use('/api/jobs', jobsRouter)
app.use('/api/print-dispatch', printDispatchRouter)
app.use('/api/slicing', slicingRouter)
app.use('/api/editor', editorRouter)
app.use('/api/delete-operations', deleteOperationsRouter)
app.use('/api/camera', cameraRouter)
app.use('/api/logs', logsRouter)
app.use('/api/notifications', notificationsRouter)
app.use('/api/settings', settingsRouter)
app.use('/api/license', licenseRouter)
// Self-hosted builds (native and Docker/OSS alike) require a license: past the
// grace window, dispatch is guarded and printer adds are blocked. The cloud
// licenses via subscriptions, so both calls are a no-op there.
registerLicenseEnforcement()
// Keeps a subscription-backed key alive. Skipped for perpetual keys, so a
// community or Lifetime install never makes an outbound request.
startLicenseRefreshScheduler()
app.use('/api/bridges', bridgesRouter)
app.use('/api/bridge-runtime', bridgeRuntimeRouter)
app.use('/api/stats', workspaceStatsRouter)
app.use('/api/admin/plugins', adminPluginsRouter)
app.use('/api/plugin-catalog', pluginCatalogRouter)
app.use('/api/plugins', pluginRegistry.router)

let finalized = false

/**
 * Completes app wiring that must run *after* the `/api` routes and *before* the
 * SPA fallback + error handler: it discovers and mounts the first-party private
 * modules (async, since they are loaded by a filesystem scan), then mounts the
 * web SPA and the error handler last so `/api` and private routes always win.
 *
 * This is split out of module load (rather than a top-level `await`) so the API
 * can compile into a CommonJS SEA bundle, which forbids top-level await. The
 * process entry (`index.ts`) awaits it before `listen()`, so it always completes
 * before any request is served; it is idempotent.
 */
export async function finalizeApp(): Promise<void> {
  if (finalized) return
  finalized = true

  // First-party private modules (closed-source cloud surface) mount their own
  // routes here. The directory is absent in public builds; this is a no-op then.
  // `SELF_HOSTED=true` also skips them so a developer can exercise the OSS build
  // from the full private tree without the cloud surface mounting.
  if (!isSelfHostedDeployment()) {
    await registerPrivateModules(app)
  }

  // Single-container topology: when SERVE_WEB_DIR is set, serve the built web SPA
  // on this same port so one image fronts both the API and the app (no separate
  // nginx). No-op otherwise. Mounted last so `/api` and private routes always win.
  installWebApp(app, env.SERVE_WEB_DIR)

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const requestId = getCorrelationId()
    if (error instanceof HttpError) {
      response.status(error.statusCode).json(httpErrorBody(error, requestId))
      return
    }
    console.error(error)
    response.status(500).json({ error: 'Internal server error', requestId })
  })
}
