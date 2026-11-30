import assert from 'node:assert/strict'
import test from 'node:test'
import { installJsdomGlobals } from '../test-utils/jsdom'

/** The splash markup the boundary writes into, as index.html has it. */
const SPLASH_MARKUP = `
  <div id="app-splash">
    <div id="app-splash-status"></div>
    <div id="app-splash-problem" hidden>
      <p id="app-splash-problem-text"></p>
      <button id="app-splash-problem-action" type="button"></button>
    </div>
  </div>`

test('a failed app download shows the failure and a focused retry on the splash', async () => {
  const dom = installJsdomGlobals()
  const { cleanup, render } = await import('@testing-library/react')
  const { BootErrorBoundary, BootLoadError } = await import('./bootRecovery')
  const { resetSplashScreenStateForTests } = await import('./splashScreen')
  document.body.innerHTML = SPLASH_MARKUP
  resetSplashScreenStateForTests()
  const consoleError = console.error
  console.error = () => {}
  try {
    function FailedChunk(): never {
      throw new BootLoadError(new Error('Failed to fetch dynamically imported module'))
    }
    render(<BootErrorBoundary><FailedChunk /></BootErrorBoundary>, { container: document.body.appendChild(document.createElement('div')) })
    const problem = document.getElementById('app-splash-problem')!
    assert.equal(problem.hidden, false)
    assert.equal(document.getElementById('app-splash-problem-text')!.textContent, 'PrintStream could not finish loading. Check your connection and try again.')
    assert.equal(document.getElementById('app-splash-problem-action')!.textContent, 'Try again')
    assert.equal(document.activeElement, document.getElementById('app-splash-problem-action'))
  } finally {
    console.error = consoleError
    cleanup()
    dom.window.close()
  }
})

test('an error that is not a failed download shows a neutral start failure and is still reported', async () => {
  const dom = installJsdomGlobals()
  const { cleanup, render } = await import('@testing-library/react')
  const { BootErrorBoundary } = await import('./bootRecovery')
  const { resetSplashScreenStateForTests } = await import('./splashScreen')
  document.body.innerHTML = SPLASH_MARKUP
  resetSplashScreenStateForTests()
  const consoleError = console.error
  console.error = () => {}
  const reported: unknown[] = []
  const previousReportError = globalThis.reportError
  globalThis.reportError = (error: unknown) => { reported.push(error) }
  try {
    function Broken(): never {
      throw new Error('a defect while rendering')
    }
    render(<BootErrorBoundary><Broken /></BootErrorBoundary>, { container: document.body.appendChild(document.createElement('div')) })
    const problem = document.getElementById('app-splash-problem')!
    assert.equal(problem.hidden, false)
    // Not the connection message: the download worked, so the cause is not the connection.
    assert.equal(
      document.getElementById('app-splash-problem-text')!.textContent,
      'PrintStream could not start. Try again, and contact support if this keeps happening.'
    )
    assert.equal(document.getElementById('app-splash-problem-action')!.textContent, 'Try again')
    assert.equal(reported.length, 1)
    assert.match(String((reported[0] as Error).message), /a defect while rendering/)
  } finally {
    globalThis.reportError = previousReportError
    console.error = consoleError
    cleanup()
    dom.window.close()
  }
})

test('a problem shown while the splash is completing keeps the splash on screen', async () => {
  const dom = installJsdomGlobals()
  const { completeSplashScreen, resetSplashScreenStateForTests, showSplashScreenProblem } = await import('./splashScreen')
  document.body.innerHTML = SPLASH_MARKUP
  resetSplashScreenStateForTests()
  try {
    // The app mounted (completion scheduled), then its load failed before the splash hid.
    completeSplashScreen()
    showSplashScreenProblem(() => 'failed', () => 'Try again', () => {})
    await new Promise((resolve) => setTimeout(resolve, 900))
    const splash = document.getElementById('app-splash')!
    assert.equal(splash.classList.contains('is-hidden'), false)
    assert.equal(splash.classList.contains('is-complete'), false)
    assert.equal(document.getElementById('app-splash-problem')!.hidden, false)
  } finally {
    dom.window.close()
  }
})
