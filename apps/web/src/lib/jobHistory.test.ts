import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrintJob } from '@printstream/shared'
import { formatJobDispatchDetails, shouldShowJobsConnectionPlaceholder } from './jobHistory.js'

function makeJob(overrides: Partial<PrintJob>): PrintJob {
  return {
    id: 'job-1',
    printerId: 'printer-1',
    printerName: 'Prototype X1C',
    jobName: 'Storage Box',
    // A normal library job still holds its retained copy; the reclaimed case overrides this.
    fileId: 'file-1',
    fileName: null,
    fileSizeBytes: null,
    sourceProjectFileId: null,
    sourceProjectFileName: null,
    sliceSettings: null,
    projectFilamentChips: [],
    plate: null,
    printSetup: null,
    useAms: true,
    bedLevel: true,
    amsMapping: null,
    printOptions: null,
    skippedInstanceIds: null,
    pauseSchedule: null,
    activity: [],
    jobKind: 'file',
    calibrationOption: null,
    result: 'success',
    progressPercent: 100,
    durationSeconds: 1800,
    thumbnailPath: null,
    snapshotPath: null,
    startedAt: '2026-05-01T00:00:00.000Z',
    finishedAt: '2026-05-01T00:30:00.000Z',
    ...overrides
  }
}

test('formatJobDispatchDetails keeps library jobs labeled as plate prints even without a file name', () => {
  assert.equal(
    formatJobDispatchDetails(makeJob({ jobKind: 'file', fileName: null, plate: null })),
    'Plate 1'
  )
})

test('formatJobDispatchDetails preserves calibration labeling', () => {
  assert.equal(
    formatJobDispatchDetails(makeJob({ jobKind: 'calibration', calibrationOption: 2 })),
    'Calibration routine'
  )
})

test('formatJobDispatchDetails labels external jobs clearly', () => {
  assert.equal(
    formatJobDispatchDetails(makeJob({ jobKind: 'external', fileName: null, plate: null })),
    'Started outside PrintStream'
  )
})

test('formatJobDispatchDetails appends library file size when available', () => {
  assert.equal(
    formatJobDispatchDetails(makeJob({ fileSizeBytes: 1_536, plate: 2 })),
    'Plate 2 - 1.5 KB'
  )
})

// The retained copy is reclaimed once nothing references it, which is why such a row keeps its
// name, size and thumbnail but offers no Reprint. It must say so, and it must never read as
// "Started outside PrintStream": PrintStream dispatched this print.
test('formatJobDispatchDetails says so when the stored file has been reclaimed', () => {
  assert.equal(
    formatJobDispatchDetails(makeJob({ jobKind: 'file', fileId: null, fileSizeBytes: 1_536, plate: 2 })),
    'Plate 2 - 1.5 KB - Stored file no longer available'
  )
})


test('disconnected bridges preserve standalone fault history and uncertain active jobs', () => {
  const disconnected = { hasNoConnectedBridges: true, historyLoaded: true, jobsLoaded: true, historyCount: 0, inProgressCount: 0 }
  assert.equal(shouldShowJobsConnectionPlaceholder({ ...disconnected, historyCount: 1 }), false, 'a standalone fault keeps History visible without a connected bridge')
  assert.equal(shouldShowJobsConnectionPlaceholder({ ...disconnected, inProgressCount: 1 }), false, 'an unfinished job and its uncertain faults remain visible')
  assert.equal(shouldShowJobsConnectionPlaceholder({ ...disconnected, historyLoaded: false }), false, 'an in-flight history read is not an empty workspace')
  assert.equal(shouldShowJobsConnectionPlaceholder(disconnected), true, 'a truly empty disconnected workspace keeps the connection help')
})
