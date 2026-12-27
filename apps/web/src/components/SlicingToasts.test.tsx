import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SlicingJob, SlicingJobsResponse } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { act, cleanup, render, screen } = await import('@testing-library/react')
const { SlicingToasts } = await import('./SlicingToasts')
const { suppressJobToast } = await import('../lib/dialogToastSuppression')
const { readCurrentWorkspaceScopeKey, workspaceQueryKeys } = await import('../lib/workspaceScope')

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

/** A finished slice of three plates that left plate 1 out. */
function partialJob(id: string): SlicingJob {
  const now = new Date().toISOString()
  return {
    id, sourceFileId: 'project-1', sourceFileName: 'project.3mf', outputFileId: 'output-1', outputFileName: 'project.gcode.3mf',
    target: { mode: 'manualProfile', printerModel: 'H2D', printerProfileId: 'printer', filamentMappings: [] },
    plate: 0, status: 'ready', queuePosition: null, slicerName: 'stable',
    metadata: { plates: [{ index: 2 }, { index: 3 }], failedPlates: [{ plate: 1, text: 'Out of reach' }] },
    output: [], error: null, createdAt: now, updatedAt: now, startedAt: now, finishedAt: now, cancelRequested: false
  }
}

function renderToasts(job: SlicingJob) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } })
  queryClient.setQueryData<SlicingJobsResponse>(workspaceQueryKeys.slicingJobs(readCurrentWorkspaceScopeKey()), { jobs: [job] })
  render(<QueryClientProvider client={queryClient}><SlicingToasts /></QueryClientProvider>)
}

test('a result with plates missing names them', () => {
  renderToasts(partialJob('slice-partial'))
  assert.ok(screen.getByText('2 of 3 plates sliced'))
  assert.ok(screen.getByText('Plate 1'))
})

test('an outcome a dialog has shown is not said again when the dialog closes', () => {
  const release = suppressJobToast('slicing', 'slice-seen')
  renderToasts(partialJob('slice-seen'))
  act(() => { release() })
  assert.equal(screen.queryByText('2 of 3 plates sliced'), null)
})
