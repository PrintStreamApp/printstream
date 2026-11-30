/**
 * Keeps a failed or stalled app load from freezing the boot splash.
 *
 * The splash completes only when the app branch mounts (App calls `completeSplashScreen`), and that
 * branch is a lazily loaded chunk. A chunk request that fails (the connection dropped) or never
 * answers (a dead tunnel holds the socket open) would otherwise leave the splash on its last status
 * forever, with no way out but closing the window. This module watches that load: past a grace
 * period it offers a reload while loading continues, and when the chunk cannot be downloaded it says
 * so and offers the same reload. A branch whose code downloaded but threw while starting is a defect,
 * not a connection problem: the load rethrows it unchanged, and the boot boundary shows a neutral
 * "could not start" message with the same reload.
 */
import { Component, type ReactNode } from 'react'
import {
  clearSplashScreenProblem,
  dismissSplashScreenImmediately,
  isSplashScreenShown,
  showSplashScreen,
  showSplashScreenProblem
} from './splashScreen'
import { tr } from '../localization/i18n'

/** How long the app chunk may take before the splash offers a reload, in milliseconds. */
export const BOOT_LOAD_STALL_MS = 20_000

/** A branch's chunk that could not be downloaded, as opposed to an error while the app runs. */
export class BootLoadError extends Error {
  constructor(readonly loadError: unknown) {
    super(loadError instanceof Error ? loadError.message : String(loadError))
    this.name = 'BootLoadError'
  }
}

/** Reloads the page, the one recovery that retries every boot step from the start. */
function reloadApp(): void {
  window.location.reload()
}

/**
 * The messages a chunk download failure arrives with, from each engine's source: Chromium
 * ("Failed to fetch dynamically imported module: <url>", `dynamic_module_resolver.cc`), Firefox
 * ("error loading dynamically imported module: <url>", `JSMSG_DYNAMIC_IMPORT_FAILED`), WebKit
 * ("Importing a module script failed.", `ScriptModuleLoader.cpp`), and Vite's preload helper for a
 * branch's stylesheet ("Unable to preload CSS for <url>"). WebKit also names the type when a chunk
 * a deploy removed comes back as the API's `index.html` ("'text/html' is not a valid JavaScript MIME
 * type for module script"), where the other engines report the fetch failure above. A module that
 * downloaded and then threw while evaluating rejects with its own error instead, which matches none
 * of these.
 */
const CHUNK_LOAD_FAILURE = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|Unable to preload CSS for/i

/** Whether a rejected branch import failed to download (a connection or deploy problem). */
function isChunkLoadFailure(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_FAILURE.test(error.message)
}

/**
 * Wraps a lazily loaded branch's import so a slow load offers a reload on the splash. The import
 * itself is never cancelled: a slow connection may still finish, and the offer clears when it does.
 *
 * A marketing or public tool cold load dismissed the splash at once, so the offer would land on a
 * splash nobody can see. There it brings the splash back to carry the offer, and dismisses it again
 * once the load succeeds; when it fails, the boot boundary needs the splash for its message.
 * (The marketing and public tool branches also dismiss it when they mount; this covers the moment
 * between.)
 *
 * @param load the branch's dynamic import.
 * @param stallMs the grace period before the offer appears.
 * @returns the branch module. A download failure rejects with a {@link BootLoadError}; any other
 *   rejection (the branch threw while starting) is rethrown unchanged.
 */
export async function watchBootLoad<T>(load: Promise<T>, stallMs = BOOT_LOAD_STALL_MS): Promise<T> {
  let revealedSplash = false
  const stall = window.setTimeout(() => {
    if (!isSplashScreenShown()) {
      revealedSplash = true
      showSplashScreen()
    }
    showSplashScreenProblem(() => tr('app.boot.load-slow'), () => tr('app.boot.retry'), reloadApp)
  }, stallMs)

  let failed = false
  try {
    return await load
  } catch (error) {
    failed = true
    // Only a download failure means "check your connection"; a defect keeps its own error.
    if (isChunkLoadFailure(error)) throw new BootLoadError(error)
    throw error
  } finally {
    window.clearTimeout(stall)
    clearSplashScreenProblem()
    // A failed load keeps the splash for the boot boundary's message (connection or "could not
    // start"); a load that succeeded hands the page back.
    if (revealedSplash && !failed) dismissSplashScreenImmediately()
  }
}

/**
 * Catches an error that reaches the top of the app and shows it on the splash with a reload,
 * instead of leaving the splash frozen or the page blank. A boot branch whose chunk could not be
 * downloaded ({@link BootLoadError}) gets the connection message; any other error (a branch that
 * threw while starting, or a defect no inner boundary caught) gets a neutral "could not start"
 * message, because "check your connection" would point the user at the wrong cause. The other
 * errors are still reported as uncaught (`reportError`), so error logging sees them as before.
 */
export class BootErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown): { error: unknown } {
    return { error }
  }

  override componentDidCatch(error: unknown): void {
    const downloadFailed = error instanceof BootLoadError
    if (downloadFailed) {
      console.error('[boot] the app could not load', error.loadError)
    } else {
      console.error('[boot] the app could not start', error)
      // Keep the global uncaught-error path (window "error" listeners) seeing the defect.
      if (typeof globalThis.reportError === 'function') globalThis.reportError(error)
    }

    // A marketing or public tool load, or a running app, had dismissed the splash; bring it back
    // to carry the message.
    showSplashScreen()
    const message = downloadFailed ? () => tr('app.boot.load-failed') : () => tr('app.boot.start-failed')
    showSplashScreenProblem(message, () => tr('app.boot.retry'), reloadApp, { focus: true })
  }

  override render(): ReactNode {
    // Once caught, the splash carries the message and reload; nothing renders under it.
    return this.state.error === null ? this.props.children : null
  }
}
