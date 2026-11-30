/**
 * The lost-slice watchdog (see slicer-contact.ts). Before it, a slice whose slicer had restarted
 * kept appending its healthy "Slicing..." heartbeat until the 30-minute request ceiling, because the
 * progress poller collapsed every failure into "nothing new".
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText, type LocalizedText } from '@printstream/shared'
import {
  INITIAL_SLICER_CONTACT,
  UNKNOWN_JOB_GRACE_MS,
  UNREACHABLE_GRACE_MS,
  nextSlicerContact,
  slicerContactGiveUpMessage,
  slicerContactHeartbeat,
  slicerContactLostForMs
} from './slicer-contact.js'

/** The give-up message's English, or '' when there is none, for matching. */
const giveUpEnglish = (message: LocalizedText | null): string => (message ? renderText('en-US', message) : '')

const output = { kind: 'output', lines: [] } as { kind: 'output'; lines: [] }
const unknown = { kind: 'unknown' } as const
const unclaimed = { kind: 'unclaimed' } as const
const unreachable = { kind: 'unreachable', reason: 'fetch failed' } as const

test('a job the slicer disowns is given up on after the short grace', () => {
  let state = nextSlicerContact(INITIAL_SLICER_CONTACT, unknown, 1_000)
  assert.equal(state.kind, 'unknown')
  assert.equal(slicerContactGiveUpMessage(state, 1_000), null)
  // Still within grace: the narrow race is a slice that just finished.
  state = nextSlicerContact(state, unknown, 1_000 + UNKNOWN_JOB_GRACE_MS - 1)
  assert.equal(slicerContactGiveUpMessage(state, 1_000 + UNKNOWN_JOB_GRACE_MS - 1), null)
  const message = slicerContactGiveUpMessage(state, 1_000 + UNKNOWN_JOB_GRACE_MS)
  assert.match(giveUpEnglish(message), /slicer restarted/i)
  assert.match(giveUpEnglish(message), /Slice again/i)
})

test('an unreachable slicer gets a much longer grace than one that disowns the job', () => {
  let state = INITIAL_SLICER_CONTACT
  state = nextSlicerContact(state, unreachable, 0)
  // A restart blip must not kill a long slice.
  assert.equal(slicerContactGiveUpMessage(state, UNKNOWN_JOB_GRACE_MS + 1), null)
  assert.equal(slicerContactGiveUpMessage(state, UNREACHABLE_GRACE_MS - 1), null)
  assert.match(giveUpEnglish(slicerContactGiveUpMessage(state, UNREACHABLE_GRACE_MS)), /Lost contact/i)
})

test('any answered poll clears the streak, so a blip never accumulates', () => {
  let state = nextSlicerContact(INITIAL_SLICER_CONTACT, unreachable, 0)
  state = nextSlicerContact(state, output, 5_000)
  assert.deepEqual(state, INITIAL_SLICER_CONTACT)
  assert.equal(slicerContactLostForMs(state, 10_000), 0)
  // A second, separate blip starts its own clock rather than resuming the first.
  state = nextSlicerContact(state, unreachable, 10_000)
  assert.equal(slicerContactGiveUpMessage(state, 10_000 + UNREACHABLE_GRACE_MS - 1), null)
})

test('unclaimed is neutral: it neither starts a streak nor clears one', () => {
  // A queued job has no instance yet, and a finished one has just been released. Treating either
  // as a lost slice would fail every job before it started.
  assert.deepEqual(nextSlicerContact(INITIAL_SLICER_CONTACT, unclaimed, 1_000), INITIAL_SLICER_CONTACT)
  assert.equal(slicerContactGiveUpMessage(nextSlicerContact(INITIAL_SLICER_CONTACT, unclaimed, 1_000), 10 * 60_000), null)

  const lost = nextSlicerContact(INITIAL_SLICER_CONTACT, unknown, 0)
  const stillLost = nextSlicerContact(lost, unclaimed, 5_000)
  assert.equal(stillLost.lostSince, 0, 'an unclaimed poll must not reset the clock')
})

test('a streak that changes kind restarts the clock on the new kind', () => {
  // Unreachable (service down) settling into unknown (service back, job gone) is the ordinary
  // restart sequence: judge it on the short unknown grace from when the instance came back.
  let state = nextSlicerContact(INITIAL_SLICER_CONTACT, unreachable, 0)
  state = nextSlicerContact(state, unknown, 30_000)
  assert.equal(state.lostSince, 30_000)
  assert.equal(slicerContactGiveUpMessage(state, 30_000 + UNKNOWN_JOB_GRACE_MS - 1), null)
  assert.match(giveUpEnglish(slicerContactGiveUpMessage(state, 30_000 + UNKNOWN_JOB_GRACE_MS)), /restarted/i)
})

test('the heartbeat never claims progress once contact is lost', () => {
  const healthy = slicerContactHeartbeat(INITIAL_SLICER_CONTACT, 0, 120)
  assert.equal(healthy.english, 'Slicing... 2m elapsed')
  assert.deepEqual(healthy.text, { key: 'slicing.progress.heartbeat', params: { elapsed: '2m', elapsedSeconds: 120 } })

  const disowned = nextSlicerContact(INITIAL_SLICER_CONTACT, unknown, 0)
  const disownedLine = slicerContactHeartbeat(disowned, 4_000, 120)
  assert.doesNotMatch(disownedLine.english, /^Slicing\.\.\./)
  assert.match(disownedLine.english, /no longer tracking this job \(4s\)/)
  assert.equal(disownedLine.text.key, 'slicing.progress.heartbeat-untracked')
  assert.match(renderText('en-US', disownedLine.text), /not responding to this slice \(4 s\)/)

  const offline = nextSlicerContact(INITIAL_SLICER_CONTACT, unreachable, 0)
  const offlineLine = slicerContactHeartbeat(offline, 7_000, 120)
  assert.doesNotMatch(offlineLine.english, /^Slicing\.\.\./)
  assert.match(offlineLine.english, /Lost contact with the slicer service \(7s\)/)
  assert.equal(offlineLine.text.key, 'slicing.progress.heartbeat-unreachable')
})

test('the heartbeat keeps its pre-catalog English for older web builds, which match it', () => {
  const disowned = nextSlicerContact(INITIAL_SLICER_CONTACT, unknown, 0)
  const offline = nextSlicerContact(INITIAL_SLICER_CONTACT, unreachable, 0)

  assert.equal(slicerContactHeartbeat(INITIAL_SLICER_CONTACT, 0, 45).english, 'Slicing... 45s elapsed')
  assert.equal(slicerContactHeartbeat(INITIAL_SLICER_CONTACT, 0, 480).english, 'Slicing... 8m elapsed')
  assert.equal(
    slicerContactHeartbeat(disowned, 90_000, 500).english,
    'The slicer service is no longer tracking this job (90s); it may have restarted. 8m 20s elapsed'
  )
  assert.equal(
    slicerContactHeartbeat(offline, 7_000, 500).english,
    'Lost contact with the slicer service (7s). 8m 20s elapsed'
  )
})

test('the heartbeat carries its elapsed time as seconds for the reader, and as the English label', () => {
  const line = slicerContactHeartbeat(INITIAL_SLICER_CONTACT, 0, 500)
  assert.deepEqual(line.text.params, { elapsed: '8m 20s', elapsedSeconds: 500 })
  assert.equal(renderText('en-US', line.text), 'Slicing\u2026 8m 20s elapsed')
})
