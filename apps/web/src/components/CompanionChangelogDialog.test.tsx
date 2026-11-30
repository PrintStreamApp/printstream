import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import type { JSDOM } from 'jsdom'
import { installJsdomGlobals } from '../test-utils/jsdom'

let dom: JSDOM
let createElement: typeof import('react').createElement
let cleanup: typeof import('@testing-library/react').cleanup
let render: typeof import('@testing-library/react').render
let CompanionChangelogDialog: typeof import('./CompanionChangelogDialog').CompanionChangelogDialog
let companionReleases: typeof import('../lib/companionChangelog').companionReleases
let applyLocale: typeof import('../localization/i18n').applyLocale

before(async () => {
  // Joy decides whether it can mount a modal at import time, so install the DOM first.
  dom = installJsdomGlobals()
  dom.window.requestAnimationFrame = (callback) => dom.window.setTimeout(() => callback(Date.now()), 0)
  dom.window.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)
  createElement = (await import('react')).createElement
  const testingLibrary = await import('@testing-library/react')
  cleanup = testingLibrary.cleanup
  render = testingLibrary.render
  CompanionChangelogDialog = (await import('./CompanionChangelogDialog')).CompanionChangelogDialog
  companionReleases = (await import('../lib/companionChangelog')).companionReleases
  applyLocale = (await import('../localization/i18n')).applyLocale
})

afterEach(() => cleanup())

after(() => {
  cleanup()
  dom.window.close()
})

test('shows only in-app changes, in the shown language', async () => {
  // Substitute a localized catalogue without publishing invented release notes.
  const originalReleases = [...companionReleases]
  companionReleases.splice(0, companionReleases.length, {
    version: '2.0.0',
    releasedOn: '2026-12-01',
    changes: ['Everywhere.', { text: 'Play listing only.', channels: ['play'] }],
    localizedChanges: Object.fromEntries(
      ['es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP'].map((catalog) => [catalog, [`${catalog}: everywhere.`, `${catalog}: Play.`]])
    )
  })
  const shownChanges = () => {
    const view = render(createElement(CompanionChangelogDialog, { currentVersion: '2.0.0', onClose: () => undefined }))
    const items = view.getAllByRole('listitem').map((item) => item.textContent)
    cleanup()
    return items
  }
  try {
    assert.deepEqual(shownChanges(), ['Everywhere.'])
    await applyLocale('pt-BR')
    assert.deepEqual(shownChanges(), ['pt-BR: everywhere.'])
  } finally {
    await applyLocale('en-US')
    companionReleases.splice(0, companionReleases.length, ...originalReleases)
  }
})
