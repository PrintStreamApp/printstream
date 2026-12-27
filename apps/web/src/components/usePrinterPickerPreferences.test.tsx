import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import React from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { JSDOM } from 'jsdom'
import { installJsdomGlobals } from '../test-utils/jsdom'
import { usePrinterPickerPreferences, type PrinterPickerSort } from './usePrinterPickerPreferences'
import {
  printerPickerGroupKey,
  printerPickerModelFilterKeys,
  printerPickerPageSizeKey,
  printerPickerRankedSortKey,
  printerPickerSortDirKey,
  printerPickerSortKey
} from '../lib/storageKeys'
import { readCurrentWorkspaceScopeKey } from '../lib/workspaceScope'

/**
 * The printer picker is mounted only while it is open, so a view setting held in component state
 * reset on every opening (the reported bug). These tests remount the hook to stand in for closing
 * and reopening the dialog, and cover the two ways a remembered setting could trap the user on a
 * surface that lists different machines.
 */

let dom: JSDOM

before(() => {
  dom = installJsdomGlobals({ url: 'http://localhost/' })
})

afterEach(() => {
  window.localStorage.clear()
  cleanup()
})

after(() => {
  dom.window.close()
})

const RANKED_OPTIONS = [
  { value: 'match' as const, label: 'Best match' },
  { value: 'name' as const, label: 'Name' },
  { value: 'model' as const, label: 'Model' }
]
const PLAIN_OPTIONS = RANKED_OPTIONS.slice(1)
const TWO_MODELS = ['P1S', 'X1C']
const TWO_NOZZLES = ['0.2 mm', '0.4 mm']

function Harness({
  hasRanks = false,
  modelFacets = TWO_MODELS,
  nozzleFacets = TWO_NOZZLES
}: {
  hasRanks?: boolean
  modelFacets?: string[]
  nozzleFacets?: string[]
}) {
  const prefs = usePrinterPickerPreferences({
    hasRanks,
    sortOptions: hasRanks ? RANKED_OPTIONS : PLAIN_OPTIONS,
    sortAriaLabel: 'Sort printers',
    modelFacets,
    nozzleFacets
  })
  const state = [prefs.sortBy, prefs.sortDirection, prefs.group, prefs.pageSize, prefs.models.join('+') || '-'].join('/')
  return (
    <div>
      <span data-testid="state">{state}</span>
      <button type="button" onClick={() => prefs.sortProps.onSortValueChange('model' as PrinterPickerSort)}>sort</button>
      <button type="button" onClick={() => prefs.sortProps.onSortDirectionChange('desc')}>direction</button>
      <button type="button" onClick={() => prefs.setGroup('model')}>group</button>
      <button type="button" onClick={() => prefs.setPageSize(50)}>page size</button>
      <button type="button" onClick={() => prefs.setModels(['X1C'])}>model filter</button>
      <button type="button" onClick={() => prefs.setModels(['A1'])}>model filter A1</button>
      <button type="button" onClick={() => prefs.clearFilters()}>clear</button>
    </div>
  )
}

test('sort, grouping, page size and filters survive closing and reopening the picker', async () => {
  const first = render(<Harness />)
  assert.equal(first.getByTestId('state').textContent, 'name/asc/none/25/-')

  for (const label of ['sort', 'direction', 'group', 'page size', 'model filter']) {
    fireEvent.click(first.getByText(label))
  }
  await waitFor(() => assert.equal(window.localStorage.getItem(printerPickerPageSizeKey.key), '50'))
  first.unmount()

  // Reopening is a fresh mount: everything must come back from storage.
  const reopened = render(<Harness />)
  assert.equal(reopened.getByTestId('state').textContent, 'model/desc/model/50/X1C')
  assert.equal(window.localStorage.getItem(printerPickerSortKey.key), 'model')
  assert.equal(window.localStorage.getItem(printerPickerSortDirKey.key), 'desc')
  assert.equal(window.localStorage.getItem(printerPickerGroupKey.key), 'model')
})

test('a saved model filter is not applied where that model is not listed, and is kept for later', () => {
  const modelKey = printerPickerModelFilterKeys.at(readCurrentWorkspaceScopeKey()).key
  window.localStorage.setItem(modelKey, JSON.stringify(['X1C']))

  // No X1C here: applying the filter would empty the list.
  const elsewhere = render(<Harness modelFacets={['A1', 'P1S']} />)
  assert.equal(elsewhere.getByTestId('state').textContent, 'name/asc/none/25/-')
  elsewhere.unmount()

  // One model only: the toolbar hides the filter, so nothing may filter behind it.
  const single = render(<Harness modelFacets={['X1C']} />)
  assert.equal(single.getByTestId('state').textContent, 'name/asc/none/25/-')
  single.unmount()

  assert.equal(window.localStorage.getItem(modelKey), JSON.stringify(['X1C']))
  const back = render(<Harness />)
  assert.equal(back.getByTestId('state').textContent, 'name/asc/none/25/X1C')
})

test('editing a filter keeps the saved values this surface does not list; clearing drops them all', async () => {
  const modelKey = printerPickerModelFilterKeys.at(readCurrentWorkspaceScopeKey()).key
  window.localStorage.setItem(modelKey, JSON.stringify(['X1C', 'P1S']))

  // This surface lists P1S and A1, so only P1S applies; X1C belongs to another surface.
  const elsewhere = render(<Harness modelFacets={['A1', 'P1S']} />)
  assert.equal(elsewhere.getByTestId('state').textContent, 'name/asc/none/25/P1S')

  // Choosing A1 here replaces this surface's values and keeps X1C for the next surface.
  fireEvent.click(elsewhere.getByText('model filter A1'))
  await waitFor(() => assert.equal(window.localStorage.getItem(modelKey), JSON.stringify(['X1C', 'A1'])))
  assert.equal(elsewhere.getByTestId('state').textContent, 'name/asc/none/25/A1')

  // Clearing means "every machine", everywhere.
  fireEvent.click(elsewhere.getByText('clear'))
  await waitFor(() => assert.equal(window.localStorage.getItem(modelKey), JSON.stringify([])))
})

test('a saved grouping does not apply where the grouping control is hidden', () => {
  window.localStorage.setItem(printerPickerGroupKey.key, 'model')

  const single = render(<Harness modelFacets={['X1C']} />)

  assert.equal(single.getByTestId('state').textContent, 'name/asc/none/25/-')
  assert.equal(window.localStorage.getItem(printerPickerGroupKey.key), 'model')
})

test('a ranking surface keeps its own sort, and a plain one cannot overwrite it', async () => {
  // The plain surface (slice settings) chose Model.
  const plain = render(<Harness />)
  fireEvent.click(plain.getByText('sort'))
  await waitFor(() => assert.equal(window.localStorage.getItem(printerPickerSortKey.key), 'model'))
  plain.unmount()

  // The ranking surface (the queue's start dialog) still opens on Best match.
  const ranked = render(<Harness hasRanks />)
  assert.equal(ranked.getByTestId('state').textContent, 'match/asc/none/25/-')
  ranked.unmount()
  assert.equal(window.localStorage.getItem(printerPickerRankedSortKey.key), 'match')

  // And opening the plain surface again does not touch the ranked choice.
  render(<Harness />)
  assert.equal(window.localStorage.getItem(printerPickerRankedSortKey.key), 'match')
})

test('a page size the menu does not offer falls back to the default', () => {
  window.localStorage.setItem(printerPickerPageSizeKey.key, '37')

  const view = render(<Harness />)

  assert.equal(view.getByTestId('state').textContent, 'name/asc/none/25/-')
})
