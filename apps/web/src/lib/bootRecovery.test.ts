import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BootLoadError, watchBootLoad } from './bootRecovery.js'
import { resetSplashScreenStateForTests } from './splashScreen.js'

function fakeNode() {
  return { textContent: '', hidden: true, onclick: null as null | (() => void), classList: { add(..._names: string[]) {}, remove(..._names: string[]) {}, contains: (_name: string): boolean => false }, style: { setProperty() {} }, dataset: {} }
}

/** A splash with the problem nodes, installed as the document for one test. */
function withSplash(t: { after: (fn: () => void) => void }) {
  const nodes: Record<string, ReturnType<typeof fakeNode>> = {}
  for (const id of ['app-splash', 'app-splash-status', 'app-splash-problem', 'app-splash-problem-text', 'app-splash-problem-action']) nodes[id] = fakeNode()
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window
  Object.defineProperty(globalThis, 'document', { value: { getElementById: (id: string) => nodes[id] ?? null }, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'window', { value: { setTimeout, clearTimeout }, configurable: true, writable: true })
  resetSplashScreenStateForTests()
  t.after(() => {
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true, writable: true })
  })
  return nodes
}

test('a stalled app load offers a reload on the splash, and the offer clears when it finishes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nodes = withSplash(t)
  let finish!: (value: string) => void
  const loading = watchBootLoad(new Promise<string>((resolve) => { finish = resolve }), 1000)

  t.mock.timers.tick(999)
  assert.equal(nodes['app-splash-problem']!.hidden, true)
  t.mock.timers.tick(1)
  assert.equal(nodes['app-splash-problem']!.hidden, false)
  assert.equal(nodes['app-splash-problem-text']!.textContent, 'Loading is taking longer than usual. Check your connection, or try again.')
  assert.equal(nodes['app-splash-problem-action']!.textContent, 'Try again')
  assert.equal(typeof nodes['app-splash-problem-action']!.onclick, 'function')

  finish('app')
  assert.equal(await loading, 'app')
  assert.equal(nodes['app-splash-problem']!.hidden, true)
})

test('a failed app load still rejects, for the boot boundary to show the failure', async (t) => {
  withSplash(t)
  await assert.rejects(watchBootLoad(Promise.reject(new Error('Failed to fetch dynamically imported module')), 1000), /Failed to fetch/)
})

test('each engine\'s chunk download failure becomes a BootLoadError', async (t) => {
  withSplash(t)
  for (const message of [
    'Failed to fetch dynamically imported module: https://printstream.app/assets/App-abc.js',
    'error loading dynamically imported module: https://printstream.app/assets/App-abc.js',
    'Importing a module script failed.',
    "'text/html' is not a valid JavaScript MIME type for module script 'https://printstream.app/assets/App-abc.js'.",
    'Unable to preload CSS for https://printstream.app/assets/App-abc.css'
  ]) {
    await assert.rejects(watchBootLoad(Promise.reject(new TypeError(message)), 1000), (error) => error instanceof BootLoadError, message)
  }
})

test('a branch that downloaded but threw while starting passes through unchanged', async (t) => {
  withSplash(t)
  const defect = new ReferenceError('appConfig is not defined')
  await assert.rejects(watchBootLoad(Promise.reject(defect), 1000), (error) => error === defect)
})

/** Marks the faked page as a marketing cold load: the splash dismissed at once and the page ready. */
function asMarketingColdLoad(nodes: ReturnType<typeof withSplash>) {
  const classes = (initial: string[]) => {
    const set = new Set(initial)
    return {
      add: (...names: string[]) => { for (const name of names) set.add(name) },
      remove: (...names: string[]) => { for (const name of names) set.delete(name) },
      contains: (name: string) => set.has(name)
    }
  }
  const splash = classes(['is-complete', 'is-hidden'])
  const body = classes(['app-boot-ready'])
  const html = classes(['ps-marketing-boot'])
  nodes['app-splash']!.classList = splash
  Object.assign(globalThis.document, { body: { classList: body }, documentElement: { classList: html } })
  return { splash, body, html }
}

test('a stalled marketing cold load brings the dismissed splash back for the offer, then dismisses it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nodes = withSplash(t)
  const { splash, body, html } = asMarketingColdLoad(nodes)

  let finish!: (value: string) => void
  const loading = watchBootLoad(new Promise<string>((resolve) => { finish = resolve }), 1000)
  t.mock.timers.tick(1000)
  assert.equal(html.contains('ps-marketing-boot'), false)
  assert.equal(splash.contains('is-hidden'), false)
  assert.equal(nodes['app-splash-problem']!.hidden, false)

  finish('marketing')
  assert.equal(await loading, 'marketing')
  assert.equal(splash.contains('is-hidden'), true)
  assert.equal(body.contains('app-boot-ready'), true)
})

test('a stalled marketing load that then throws a defect keeps the splash for the start failure message', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nodes = withSplash(t)
  const { splash } = asMarketingColdLoad(nodes)

  let fail!: (error: Error) => void
  const loading = watchBootLoad(new Promise<string>((_resolve, reject) => { fail = reject }), 1000)
  t.mock.timers.tick(1000)
  assert.equal(splash.contains('is-hidden'), false)

  fail(new ReferenceError('appConfig is not defined'))
  await assert.rejects(loading, ReferenceError)
  assert.equal(splash.contains('is-hidden'), false)
})

test('a stalled marketing load whose chunk cannot download keeps the splash for the failure message', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nodes = withSplash(t)
  const { splash } = asMarketingColdLoad(nodes)

  let fail!: (error: Error) => void
  const loading = watchBootLoad(new Promise<string>((_resolve, reject) => { fail = reject }), 1000)
  t.mock.timers.tick(1000)
  fail(new TypeError('Failed to fetch dynamically imported module: https://printstream.app/assets/MarketingApp-abc.js'))
  await assert.rejects(loading, BootLoadError)
  assert.equal(splash.contains('is-hidden'), false)
})
