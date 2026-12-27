import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { MaterialSyncEntry } from './useMaterialSlots'

const dom = installJsdomGlobals()
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react')
const { SyncAmsDialog } = await import('./SyncAmsDialog')

afterEach(cleanup)
after(() => dom.window.close())

const slot = (trayId: number, materialType: string, color: string) => ({
  id: `loaded:${trayId}`, trayId, slotLabel: `A${trayId + 1}`, materialType, color, label: materialType, remainPercent: null, remainingGrams: null
}) as SliceMaterialOption
const material = (projectFilamentId: number, color: string) => ({ projectFilamentId, number: projectFilamentId, type: 'PLA', color, presetName: null, product: null })

/** A white body and a black text, with the AMS holding them the other way round, and one material nothing uses. */
function open(overrideBlocked = false): { synced: Array<[number | null, string | undefined]> } {
  const result: { synced: Array<[number | null, string | undefined]> } = { synced: [] }
  render(
    <SyncAmsDialog
      printerModel="P1S"
      materials={[material(1, '#ffffff'), material(2, '#000000'), material(3, '#00ff00')]}
      unusedIds={new Set([3])}
      options={[slot(0, 'PLA', '#000000'), slot(1, 'PETG', '#ff0000'), slot(2, 'PLA', '#ffffff')]}
      choiceOf={(option) => ({ optionId: option.id, color: option.color!, label: option.label })}
      overrideBlocked={overrideBlocked}
      onSync={(entries: MaterialSyncEntry[]) => { result.synced = entries.map((entry) => [entry.projectFilamentId, entry.choice?.optionId]) }}
      onClose={() => {}}
    />
  )
  return result
}

const sync = () => screen.getByRole('button', { name: 'Synchronize now' }) as HTMLButtonElement

test('mapping is the default: each material keeps its colour, and the unused slots join the list', () => {
  const result = open()
  assert.ok(screen.getByText('1 material the project does not use is removed.'))
  fireEvent.click(sync())
  assert.deepEqual(result.synced, [[1, 'loaded:2'], [2, 'loaded:0'], [null, 'loaded:1']])
})

test('the unused slots are left out when that is not wanted', () => {
  const result = open()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(sync())
  assert.deepEqual(result.synced, [[1, 'loaded:2'], [2, 'loaded:0']])
})

test('direct override replaces the list in AMS order, and is refused when an object would lose its material', () => {
  const result = open()
  fireEvent.click(screen.getByRole('button', { name: 'Direct override' }))
  fireEvent.click(sync())
  assert.deepEqual(result.synced, [[1, 'loaded:0'], [2, 'loaded:1'], [3, 'loaded:2']])

  cleanup()
  open(true)
  assert.equal(sync().disabled, false, 'mapping is not affected')
  fireEvent.click(screen.getByRole('button', { name: 'Direct override' }))
  assert.equal(sync().disabled, true)
})

test('each row names the slot it was matched to before its list is ever opened', () => {
  open()
  const shown = (number: number) => screen.getByRole('combobox', { name: new RegExp(`material ${number}\\b`) }).textContent
  assert.equal(shown(1), 'A3 · PLA')
  assert.equal(shown(2), 'A1 · PLA')
})
