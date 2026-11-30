import assert from 'node:assert/strict'
import test from 'node:test'
import { text } from '@printstream/shared'
import { SliceFailure } from '../slice-failure.js'
import { beginInstall, failInstall, finishInstall, installHealthSummary, installStatus, reportInstall } from './progress.js'

test('an install reports each step as catalog text beside its English', () => {
  beginInstall('engine-a')
  assert.deepEqual(installStatus('engine-a')?.labelText, { key: 'slicer.engine-install.starting' })
  assert.equal(installStatus('engine-a')?.label, 'Starting')

  reportInstall('engine-a', text('slicer.engine-install.downloading-engine', { engine: 'Bambu Studio 2.3.0' }), 0.5)
  const downloading = installStatus('engine-a')
  assert.equal(downloading?.label, 'Downloading Bambu Studio 2.3.0')
  assert.equal(downloading?.fraction, 0.5)
  // The health payload, which the install toast reads, carries the catalog text too.
  assert.deepEqual(installHealthSummary(downloading!), {
    state: 'installing',
    label: 'Downloading Bambu Studio 2.3.0',
    labelText: { key: 'slicer.engine-install.downloading-engine', params: { engine: 'Bambu Studio 2.3.0' } },
    fraction: 0.5
  })
  finishInstall('engine-a')
  assert.equal(installStatus('engine-a'), null)
})

test('a failed install keeps a worded reason as catalog text and any other reason as English', () => {
  beginInstall('engine-b')
  failInstall('engine-b', new SliceFailure(text('slicer.engine-install.runtime-not-configured')))
  const worded = installStatus('engine-b')
  assert.equal(worded?.state, 'failed')
  assert.equal(worded?.label, 'Install failed')
  assert.equal(worded?.error, 'This engine needs the Linux runtime libraries, and this deployment is not configured to fetch them.')
  assert.deepEqual(worded?.errorText, { key: 'slicer.engine-install.runtime-not-configured' })

  failInstall('engine-c', new Error('ENOSPC: no space left on device'))
  assert.equal(installStatus('engine-c')?.error, 'ENOSPC: no space left on device')
  assert.equal(installStatus('engine-c')?.errorText, undefined)
})

test('an install that fails without a reason says so in every language', () => {
  failInstall('engine-d', new Error(''))
  assert.equal(installStatus('engine-d')?.error, 'Install failed')
  assert.deepEqual(installStatus('engine-d')?.errorText, { key: 'slicer.engine-install.failed' })
  failInstall('engine-e', 'tar exited with code 2')
  assert.equal(installStatus('engine-e')?.error, 'tar exited with code 2')
})
