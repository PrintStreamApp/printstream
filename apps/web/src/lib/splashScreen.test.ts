import assert from 'node:assert/strict'
import { test } from 'node:test'
import { completeSplashScreen, refreshSplashScreenText, resetSplashScreenStateForTests, setSplashScreenProgress, showSplashScreen } from './splashScreen.js'

function createFakeElement() {
  const classNames = new Set<string>()
  const dataset: Record<string, string> = {}

  return {
    dataset,
    classList: {
      add: (name: string) => {
        classNames.add(name)
      },
      remove: (...names: string[]) => {
        for (const name of names) classNames.delete(name)
      },
      contains: (name: string) => classNames.has(name)
    },
    style: {
      setProperty: () => {}
    },
    textContent: ''
  }
}

test('completeSplashScreen keeps the splash visible for at least 500ms before hiding it', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 })

  const splash = createFakeElement()
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window

  Object.defineProperty(globalThis, 'document', {
    value: {
      getElementById: (id: string) => (id === 'app-splash' ? splash : null)
    },
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'window', {
    value: { setTimeout },
    configurable: true,
    writable: true
  })

  resetSplashScreenStateForTests()

  try {
    completeSplashScreen()
    assert.equal(splash.classList.contains('is-complete'), false)
    assert.equal(splash.classList.contains('is-hidden'), false)

    t.mock.timers.tick(499)
    assert.equal(splash.classList.contains('is-complete'), false)

    t.mock.timers.tick(1)
    assert.equal(splash.classList.contains('is-complete'), true)
    assert.equal(splash.classList.contains('is-hidden'), false)

    t.mock.timers.tick(240)
    assert.equal(splash.classList.contains('is-hidden'), true)
  } finally {
    Object.defineProperty(globalThis, 'document', {
      value: originalDocument,
      configurable: true,
      writable: true
    })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
    resetSplashScreenStateForTests()
  }
})

test('completeSplashScreen counts from the splash start time instead of from completion time', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 500 })

  const splash = createFakeElement()
  splash.dataset.startedAt = '0'
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window

  Object.defineProperty(globalThis, 'document', {
    value: {
      getElementById: (id: string) => (id === 'app-splash' ? splash : null)
    },
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'window', {
    value: { setTimeout },
    configurable: true,
    writable: true
  })

  resetSplashScreenStateForTests()

  try {
    completeSplashScreen()
    t.mock.timers.tick(0)
    assert.equal(splash.classList.contains('is-complete'), true)
  } finally {
    Object.defineProperty(globalThis, 'document', {
      value: originalDocument,
      configurable: true,
      writable: true
    })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
    resetSplashScreenStateForTests()
  }
})

test('completeSplashScreen only shows 100% when completion begins', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 })

  const splash = createFakeElement()
  const percentNode = createFakeElement()
  const statusNode = createFakeElement()
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window

  Object.defineProperty(globalThis, 'document', {
    value: {
      getElementById: (id: string) => {
        if (id === 'app-splash') return splash
        if (id === 'app-splash-percent') return percentNode
        if (id === 'app-splash-status') return statusNode
        return null
      }
    },
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, 'window', {
    value: { setTimeout },
    configurable: true,
    writable: true
  })

  resetSplashScreenStateForTests()

  try {
    completeSplashScreen()
    assert.equal(percentNode.textContent, '')
    assert.equal(statusNode.textContent, '')

    t.mock.timers.tick(499)
    assert.equal(percentNode.textContent, '')
    assert.equal(statusNode.textContent, '')

    t.mock.timers.tick(1)
    assert.equal(percentNode.textContent, '100%')
    assert.equal(statusNode.textContent, 'App ready')
    assert.equal(splash.classList.contains('is-complete'), true)
  } finally {
    Object.defineProperty(globalThis, 'document', {
      value: originalDocument,
      configurable: true,
      writable: true
    })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
    resetSplashScreenStateForTests()
  }
})

test('the splash words its title and current status again when the language changes', () => {
  const nodes: Record<string, ReturnType<typeof createFakeElement>> = {
    'app-splash': createFakeElement(),
    'app-splash-percent': createFakeElement(),
    'app-splash-status': createFakeElement(),
    'app-splash-title': createFakeElement(),
    'app-splash-subtitle': createFakeElement()
  }
  const originalDocument = globalThis.document
  Object.defineProperty(globalThis, 'document', {
    value: {
      getElementById: (id: string) => nodes[id] ?? null,
      body: createFakeElement(),
      documentElement: createFakeElement()
    },
    configurable: true,
    writable: true
  })
  resetSplashScreenStateForTests()

  try {
    // Before any status, a refresh shows the first status line from the catalog.
    refreshSplashScreenText()
    assert.equal(nodes['app-splash-title']!.textContent, 'Getting ready…')
    assert.equal(nodes['app-splash-subtitle']!.textContent, 'Loading the app and connecting to the API')
    assert.equal(nodes['app-splash-status']!.textContent, 'Starting up')

    // A status is worded by its function, now and again on every refresh.
    let language = 'first'
    setSplashScreenProgress(40, () => `status in ${language}`)
    assert.equal(nodes['app-splash-status']!.textContent, 'status in first')
    language = 'second'
    refreshSplashScreenText()
    assert.equal(nodes['app-splash-status']!.textContent, 'status in second')

    // A splash shown again (entering the app from a marketing page) starts over from the catalog,
    // not from index.html's English or the last status.
    nodes['app-splash-title']!.textContent = 'Getting ready… (index.html)'
    nodes['app-splash']!.classList.add('is-hidden')
    showSplashScreen()
    assert.equal(nodes['app-splash-title']!.textContent, 'Getting ready…')
    assert.equal(nodes['app-splash-status']!.textContent, 'Starting up')
  } finally {
    resetSplashScreenStateForTests()
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true, writable: true })
  }
})
