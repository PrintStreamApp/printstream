import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider
} from '@tanstack/react-query'
import { extractErrorMessage, pluginRouteRefusal } from '@printstream/shared'
// First, so the language is resolved and <html lang> set before anything renders.
import { localeReady, tr } from './localization/i18n'
import { Root } from './Root'
import { PromptDialogProvider } from './components/PromptDialogProvider'
import { shouldRetryQuery } from './lib/queryRetry'
import { getBrowserEnv } from './lib/browserEnv'
import { registerAppServiceWorker } from './lib/appUpdate'
import { trackMutationsAsAppBusy } from './lib/appBusyMutations'
import { checkForServedWebUpdate } from './lib/appStaleness'
import { shouldSuppressGlobalErrorToast, shouldSuppressPassiveAuthQueryError } from './lib/queryErrorToast'
import { getPluginDisplayName } from './lib/pluginSettings'
import { PLUGIN_CATALOG_QUERY_KEY } from './lib/pluginCatalogQuery'
import { marketingRoutePaths, isMarketingPath } from './lib/marketingManifest'
import { isPublicToolPath } from './lib/publicToolManifest'
import { dismissSplashScreenImmediately, refreshSplashScreenText, setSplashScreenProgress } from './lib/splashScreen'
import { toast } from './lib/toast'
import { isNativeApp } from './native/bridge'
import { clearNativeReturnPath } from './native/navigation'
import { shouldManageAppServiceWorker } from './lib/appServiceWorkerHost'
// Self-hosted brand fonts (no Google Fonts CDN dependency). Weights mirror the
// theme: IBM Plex Sans 400/500/600 (body + UI), Space Grotesk 400/500/700 (display).
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/space-grotesk/400.css'
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/700.css'
import './index.css'

const browserEnv = getBrowserEnv()
const STARTUP_UPDATE_CHECK_TIMEOUT_MS = 1_000

/**
 * Give a resumed or cold-started PWA one brief chance to detect a stale UI
 * before it becomes interactive. Offline or slow networks must not block boot.
 */
async function checkForUpdateBeforeRender(): Promise<void> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), STARTUP_UPDATE_CHECK_TIMEOUT_MS)
  try {
    await checkForServedWebUpdate(controller.signal)
  } finally {
    window.clearTimeout(timeout)
  }
}

async function clearOldOriginState(): Promise<void> {
  if ('serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.allSettled(registrations.map((registration) => registration.unregister()))
  }

  if ('caches' in window) {
    const cacheKeys = await caches.keys()
    await Promise.allSettled(cacheKeys.map((cacheKey) => caches.delete(cacheKey)))
  }
}

// A cold load of a public marketing page must not show the app-boot splash ("Loading the app…"),
// so dismiss it immediately and skip the boot-progress text: Root renders the light marketing
// branch. Real app loads (and entering the app from marketing, see Root) keep/re-show the splash.
// Cloud-only public tools get the same treatment for the same reason: they render their own surface
// and never wait on app bootstrap, so the "Loading the app…" splash would be a lie. Their private
// route manifest is empty in self-hosted, native, and OSS builds.
const nativeApp = isNativeApp()
// Consume the native welcome marker before any public header reads its caller.
// This is presentation state, never an authentication or origin-trust signal.
if (nativeApp) {
  const entryUrl = new URL(window.location.href)
  if (entryUrl.searchParams.get('nativeEntry') === 'welcome') {
    clearNativeReturnPath()
    entryUrl.searchParams.delete('nativeEntry')
    window.history.replaceState(window.history.state, '', entryUrl.pathname + entryUrl.search + entryUrl.hash)
  }
}
const marketingColdLoad = isPublicToolPath(window.location.pathname)
  || (marketingRoutePaths.length > 0 && isMarketingPath(window.location.pathname))
const bootProgress = (percent: number, status: () => string): void => {
  if (!marketingColdLoad) setSplashScreenProgress(percent, status)
}
if (marketingColdLoad) {
  dismissSplashScreenImmediately()
} else {
  // The splash's text starts as index.html's English. Word it from the catalog now, and again when
  // the shown language's catalog arrives, rather than holding the boot until it does.
  refreshSplashScreenText()
  void localeReady.then(refreshSplashScreenText)
}

bootProgress(12, () => tr('app.boot.starting-shell'))
if (browserEnv.devMode) {
  void clearOldOriginState()
} else if (shouldManageAppServiceWorker({
  devMode: browserEnv.devMode,
  nativeAndroid: nativeApp
})) {
  registerAppServiceWorker()
  await checkForUpdateBeforeRender()
}
const root = ReactDOM.createRoot(document.getElementById('root')!)

bootProgress(34, () => tr('app.boot.registering-updates'))
// Built-in plugins register when the app shell chunk loads (see App.tsx), not here, so a cold
// load of a marketing page never pulls the plugin graph. Root lazy-loads the app branch.
bootProgress(58, () => tr('app.boot.preparing'))

// Surface any uncaught query/mutation errors as toast notifications so we
// have a single, consistent place users see failures. Individual call sites
// can opt out by handling `onError` themselves and swallowing it (or by
// catching directly when using `apiFetch` outside react-query).
// A plugin was disabled out from under this client (a background query or a user action hit its now-
// dead route). Refetch the catalog so its stale entry points (nav tab, slot actions) disappear
// instead of lingering as buttons that do nothing. Returns the plugin name when it was such an error.
// The plugin is read from the error's code and `plugin` param (or an older server's English), never
// from the shown message, which is in the user's language.
const selfHealDisabledPlugin = (error: unknown): string | null => {
  const refusal = pluginRouteRefusal(error)
  const disabled = refusal?.reason === 'disabled' ? refusal.plugin : null
  if (disabled) void queryClient.invalidateQueries({ queryKey: PLUGIN_CATALOG_QUERY_KEY })
  return disabled
}

const reportQueryError = (error: unknown, query: { meta?: unknown }): void => {
  if (shouldSuppressGlobalErrorToast(query.meta)) return
  if (shouldSuppressPassiveAuthQueryError(error)) return
  const message = extractErrorMessage(error, tr('common.something-went-wrong'))
  // A background query hitting a disabled plugin self-heals silently, toasting dead-route errors the
  // user never triggered would just be noise.
  if (selfHealDisabledPlugin(error)) return
  toast.error(message)
}

const reportMutationError = (error: unknown, _variables: unknown, _context: unknown, mutation: { meta?: unknown }): void => {
  if (shouldSuppressGlobalErrorToast(mutation.meta)) return
  const message = extractErrorMessage(error, tr('common.something-went-wrong'))
  // A user action fired at a since-disabled plugin: self-heal the UI AND tell them, so the click is
  // not a silent no-op (the button just spins, then nothing happens).
  const disabled = selfHealDisabledPlugin(error)
  if (disabled) {
    toast.error(tr('error.plugins.plugin-disabled', { name: getPluginDisplayName(disabled) }))
    return
  }
  toast.error(message)
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: false,
      // Never retry a request the server REFUSED: see `queryRetry.ts` for why.
      retry: shouldRetryQuery
    }
  },
  queryCache: new QueryCache({ onError: reportQueryError }),
  mutationCache: new MutationCache({ onError: reportMutationError })
})

// An in-flight write holds off an automatic reload onto a new build. See `lib/appBusy.ts`.
trackMutationsAsAppBusy(queryClient)

bootProgress(78, () => tr('app.boot.preparing-client-state'))
bootProgress(90, () => tr('app.boot.rendering-interface'))

root.render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <PromptDialogProvider>
          <Root />
        </PromptDialogProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>
)
// The splash is completed by whichever branch mounts (App / MarketingApp) once it's ready, so it
// stays visible across the lazy chunk load instead of being dismissed before anything renders.
