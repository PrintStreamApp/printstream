/**
 * Drives the boot splash screen rendered in index.html: updates its progress bar
 * and status text, then completes and fades it out, enforcing a minimum visible
 * duration so a fast boot doesn't flash. Operates directly on the `app-splash`
 * DOM nodes and no-ops when they are absent. Module-level state tracks the start
 * time and a single scheduled completion; reset only via the test helper.
 *
 * The splash's text is set before the shown language's catalog has loaded, so it starts in English
 * (index.html, then the bundled catalog). Each status is therefore kept as a function that words it,
 * and {@link refreshSplashScreenText} words the title, subtitle and current status again once the
 * catalog arrives, so the splash switches language in place instead of the boot waiting for it.
 */
import { tr } from '../localization/i18n'
const COMPLETE_CLASS = 'is-complete'
const HIDDEN_CLASS = 'is-hidden'
const MIN_VISIBLE_MS = 500
const HIDE_DELAY_MS = 240

let splashScreenStartedAt: number | null = null
let completionScheduled = false
/** Words the status currently shown, so a language change can word it again; null before any status. */
let currentStatus: (() => string) | null = null
/** A problem shown on the splash: its words (functions, so a language change can word them again) and one action. */
interface SplashProblem {
  message: () => string
  action: () => string
  onAction: () => void
}

/** The problem currently shown (a stalled or failed load), worded again on a language change. */
let currentProblem: SplashProblem | null = null
/** Bumped to cancel a scheduled completion, so a problem shown during it is not hidden by it. */
let completionGeneration = 0

/**
 * Moves the splash's progress bar and shows a status.
 *
 * @param status words the status in the shown language (`() => tr('app.boot.preparing')`); it is
 *   called now and again by {@link refreshSplashScreenText} when the language's catalog loads.
 */
export function setSplashScreenProgress(progressPercent: number, status: () => string): void {
  const splash = getSplashRoot()
  if (!splash) return

  ensureSplashScreenStartedAt()

  const clamped = clampProgress(progressPercent)
  splash.style.setProperty('--app-splash-progress', `${clamped}%`)

  const percentNode = document.getElementById('app-splash-percent')
  if (percentNode) percentNode.textContent = `${clamped}%`

  currentStatus = status
  setSplashText('app-splash-status', status())
}

/**
 * Words the splash's title, subtitle and current status again in the shown language. Called once
 * at boot (replacing index.html's English with the catalog's) and again when the shown language's
 * catalog has loaded. Does nothing once there is no splash.
 */
export function refreshSplashScreenText(): void {
  if (!getSplashRoot()) return
  setSplashText('app-splash-title', tr('app.boot.title'))
  setSplashText('app-splash-subtitle', tr('app.boot.subtitle'))
  setSplashText('app-splash-status', currentStatus ? currentStatus() : tr('app.boot.starting-up'))
  if (currentProblem) renderProblem(currentProblem)
}

/**
 * Shows a problem on the splash (the app is slow to load, or failed to) with one action, such as
 * reloading. The words are functions so a language change can word them again. A completion
 * already scheduled is cancelled and the splash made visible and clickable again, so the problem
 * cannot be hidden under it.
 *
 * @param options.focus moves keyboard focus to the action, for a failure where it is the only way on.
 */
export function showSplashScreenProblem(message: () => string, action: () => string, onAction: () => void, options: { focus?: boolean } = {}): void {
  completionGeneration += 1
  completionScheduled = false
  getSplashRoot()?.classList.remove(COMPLETE_CLASS, HIDDEN_CLASS)
  document.body?.classList.remove('app-boot-ready')
  currentProblem = { message, action, onAction }
  renderProblem(currentProblem)
  if (options.focus) document.getElementById('app-splash-problem-action')?.focus()
}

/** Hides the splash's problem, for a load that recovered. */
export function clearSplashScreenProblem(): void {
  currentProblem = null
  const problem = document.getElementById('app-splash-problem')
  if (problem) problem.hidden = true
  const button = document.getElementById('app-splash-problem-action')
  if (button) button.onclick = null
}

/** Puts a problem's words and action on the splash and reveals it. */
function renderProblem(problem: SplashProblem): void {
  const container = document.getElementById('app-splash-problem')
  if (!container) return
  setSplashText('app-splash-problem-text', problem.message())
  const button = document.getElementById('app-splash-problem-action')
  if (button) {
    button.textContent = problem.action()
    button.onclick = problem.onAction
  }
  container.hidden = false
}

/** Sets one splash node's text, when the node exists. */
function setSplashText(id: string, value: string): void {
  const node = document.getElementById(id)
  if (node) node.textContent = value
}

export function completeSplashScreen(): void {
  const splash = getSplashRoot()
  if (!splash || splash.classList.contains(COMPLETE_CLASS) || completionScheduled) return

  const startedAt = ensureSplashScreenStartedAt()
  completionScheduled = true
  const generation = completionGeneration
  const remainingVisibleMs = Math.max(0, MIN_VISIBLE_MS - (Date.now() - startedAt))

  window.setTimeout(() => {
    if (generation !== completionGeneration) return
    setSplashScreenProgress(100, () => tr('app.boot.ready'))
    splash.classList.add(COMPLETE_CLASS)

    window.setTimeout(() => {
      if (generation !== completionGeneration) return
      document.body?.classList.add('app-boot-ready')
      splash.classList.add(HIDDEN_CLASS)
    }, HIDE_DELAY_MS)
  }, remainingVisibleMs)
}

/**
 * Reveal #root and remove the boot splash instantly (no minimum-visible delay). Used for a light
 * marketing cold load so the app-boot splash ("Loading the app…") never dwells on a marketing page.
 */
export function dismissSplashScreenImmediately(): void {
  completionScheduled = true
  document.body?.classList.add('app-boot-ready')
  const splash = getSplashRoot()
  if (splash) splash.classList.add(COMPLETE_CLASS, HIDDEN_CLASS)
}

/**
 * Whether the boot splash is up: not completed, hidden or dismissed for the page. False on a
 * marketing or public tool cold load, which dismissed it at once, and after the app took over.
 */
export function isSplashScreenShown(): boolean {
  const splash = getSplashRoot()
  return !document.body?.classList.contains('app-boot-ready')
    && !(splash?.classList.contains(COMPLETE_CLASS) || splash?.classList.contains(HIDDEN_CLASS))
}

/**
 * Re-show the boot splash after it was dismissed: e.g. when the user enters the app from a marketing
 * page and the heavy app chunk has to load. {@link completeSplashScreen} hides it again once ready.
 */
export function showSplashScreen(): void {
  const splash = getSplashRoot()
  // Leave an already-visible splash alone (e.g. a normal cold app-route load) so its timing isn't reset.
  if (isSplashScreenShown()) return

  completionScheduled = false
  splashScreenStartedAt = Date.now()
  // Clear the pre-bundle marketing flag too, or the index.html CSS would keep the splash hidden when
  // entering the app from a marketing page.
  document.documentElement.classList.remove('ps-marketing-boot')
  document.body?.classList.remove('app-boot-ready')
  if (splash) splash.classList.remove(COMPLETE_CLASS, HIDDEN_CLASS)
  // A re-shown splash starts over in the shown language, which has long loaded by now; without
  // this it would show index.html's English.
  currentStatus = null
  refreshSplashScreenText()
}

export function resetSplashScreenStateForTests(): void {
  splashScreenStartedAt = null
  completionScheduled = false
  currentStatus = null
  currentProblem = null
}

function ensureSplashScreenStartedAt(): number {
  if (splashScreenStartedAt == null) {
    const splash = getSplashRoot()
    const startedAt = splash?.dataset.startedAt ? Number(splash.dataset.startedAt) : Number.NaN
    splashScreenStartedAt = Number.isFinite(startedAt) ? startedAt : Date.now()
  }
  return splashScreenStartedAt
}

function getSplashRoot(): HTMLElement | null {
  return document.getElementById('app-splash')
}

function clampProgress(progressPercent: number): number {
  const rounded = Math.round(progressPercent)
  return Math.max(0, Math.min(100, rounded))
}