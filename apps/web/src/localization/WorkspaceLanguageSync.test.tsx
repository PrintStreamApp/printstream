/** The shown language follows the workspace's, reloading once, and asking first when work would be lost. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()
const { render, cleanup, act } = await import('@testing-library/react')
const { setAppBusy, resetAppBusyForTests } = await import('../lib/appBusy')
const { WorkspaceLanguageSync } = await import('./WorkspaceLanguageSync')
const { currentDisplayLocale } = await import('./i18n')

afterEach(() => {
  cleanup()
  resetAppBusyForTests()
  dom.window.localStorage.clear()
})
after(() => dom.window.close())

test('the same language as shown does nothing', () => {
  let reloads = 0
  render(<WorkspaceLanguageSync workspaceLanguage={currentDisplayLocale()} reload={() => { reloads += 1 }} />)
  assert.equal(reloads, 0)
})

test('settings not loaded yet do nothing', () => {
  let reloads = 0
  render(<WorkspaceLanguageSync workspaceLanguage={undefined} reload={() => { reloads += 1 }} />)
  assert.equal(reloads, 0)
})

test('a new workspace language reloads at once when nothing would be lost, and is remembered', () => {
  let reloads = 0
  render(<WorkspaceLanguageSync workspaceLanguage="de-DE" reload={() => { reloads += 1 }} />)
  assert.equal(reloads, 1)
  assert.equal(dom.window.localStorage.getItem('printstream.general.language.workspace'), 'de-DE')
})

test('with unsaved work it asks first, and Switch now reloads', async () => {
  setAppBusy('dialog-open', true)
  let reloads = 0
  const view = render(<WorkspaceLanguageSync workspaceLanguage="ja-JP" reload={() => { reloads += 1 }} />)
  assert.equal(reloads, 0)
  assert.ok(view.getByText(/unsaved changes on this page will be lost/))
  assert.ok(view.getByText(/日本語/))
  await act(async () => { view.getByRole('button', { name: 'Switch now' }).click() })
  assert.equal(reloads, 1)
})

test('Later keeps the page and leaves the switch to the next start', async () => {
  setAppBusy('dialog-open', true)
  let reloads = 0
  const view = render(<WorkspaceLanguageSync workspaceLanguage="fr-FR" reload={() => { reloads += 1 }} />)
  await act(async () => { view.getByRole('button', { name: 'Later' }).click() })
  assert.equal(reloads, 0)
  assert.equal(dom.window.localStorage.getItem('printstream.general.language.workspace'), 'fr-FR')
})

/**
 * Counts the reloads the real default `reload` attempts. jsdom cannot navigate, so each
 * `location.reload()` reports "Not implemented: navigation" through `console.error` instead.
 */
function countDefaultReloads(t: { after: (fn: () => void) => void }): () => number {
  let reloads = 0
  const original = console.error
  console.error = (...args: unknown[]) => {
    if (String(args[0]).includes('Not implemented: navigation')) reloads += 1
    else original(...args)
  }
  t.after(() => { console.error = original })
  return () => reloads
}

test('Later holds with the default reload: no second question and no reload on later renders', async (t) => {
  const reloads = countDefaultReloads(t)
  // Not `dialog-open`: the question's own dialog clears that source when it closes.
  setAppBusy('library-uploads', true)
  const view = render(<WorkspaceLanguageSync workspaceLanguage="fr-FR" />)
  await act(async () => { view.getByRole('button', { name: 'Later' }).click() })
  view.rerender(<WorkspaceLanguageSync workspaceLanguage="fr-FR" />)
  assert.equal(view.queryByRole('button', { name: 'Later' }), null)

  // The work is done now; a reload would no longer lose anything, but the user said Later.
  resetAppBusyForTests()
  view.rerender(<WorkspaceLanguageSync workspaceLanguage="fr-FR" />)
  assert.equal(reloads(), 0)
})

test('Later lasts until the workspace language changes again, whatever reload the caller passes', async () => {
  // Not `dialog-open`: the question's own dialog clears that source when it closes.
  setAppBusy('library-uploads', true)
  let reloads = 0
  const view = render(<WorkspaceLanguageSync workspaceLanguage="fr-FR" reload={() => { reloads += 1 }} />)
  await act(async () => { view.getByRole('button', { name: 'Later' }).click() })

  // A new `reload` each render reruns the effect; the declined language keeps it quiet.
  view.rerender(<WorkspaceLanguageSync workspaceLanguage="fr-FR" reload={() => { reloads += 1 }} />)
  assert.equal(view.queryByRole('button', { name: 'Later' }), null)
  assert.equal(reloads, 0)

  // A different language is a new question.
  view.rerender(<WorkspaceLanguageSync workspaceLanguage="de-DE" reload={() => { reloads += 1 }} />)
  assert.ok(view.getByRole('button', { name: 'Later' }))
  assert.equal(reloads, 0)
})
