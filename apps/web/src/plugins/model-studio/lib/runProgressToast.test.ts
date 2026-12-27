import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { toast, type ToastEntry } from '../../../lib/toast'
import { showRunProgressToast } from './runProgressToast'

afterEach(() => { toast.clear(); mock.timers.reset() })

function shown(): ToastEntry[] {
  let entries: ToastEntry[] = []
  toast.subscribe((current) => { entries = current })()
  return entries
}

test('a quick run shows nothing, a longer one its progress and Cancel', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  showRunProgressToast('Working', () => {}).close()
  mock.timers.tick(1000)
  assert.deepEqual(shown(), [])

  const run = showRunProgressToast('Working', () => {})
  run.report({ fraction: 0.254 })
  mock.timers.tick(1000)
  assert.deepEqual(shown().map(({ message, progress, action }) => [message, progress, action?.label]), [['Working', 25, 'Cancel']])
  run.report({ fraction: null })
  assert.equal(shown()[0]?.progress, null)
  run.close()
  assert.deepEqual(shown(), [])
})

test('a dismissed toast stays away until it is asked for, and shows where the run is then', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  let cancels = 0
  const run = showRunProgressToast('Working', () => { cancels += 1 })
  run.reveal()
  toast.dismiss(shown()[0]!.id)
  run.report({ fraction: 0.5 })
  mock.timers.tick(10)
  assert.deepEqual([shown(), cancels], [[], 0], 'dismissing is not cancelling')
  run.reveal()
  run.reveal()
  assert.deepEqual(shown().map((entry) => entry.progress), [50])
  run.close()
})
