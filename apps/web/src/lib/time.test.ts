import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatClockTime,
  formatDateTime,
  formatEtaFromNow,
  formatDurationSeconds,
  formatElapsedMinutes,
  formatElapsedSeconds
} from './time.js'

const reference = new Date('2026-04-29T12:00:00Z')

test('formatDateTime uses time-only formatting for same-day values', () => {
  const sameDay = new Date('2026-04-29T18:30:00Z')
  assert.equal(formatDateTime(sameDay, reference), formatClockTime(sameDay))
})

test('formatDateTime includes the year for older dates and omits it for same-year dates', () => {
  const sameYear = formatDateTime(new Date('2026-03-01T08:15:00Z'), reference)
  const olderYear = formatDateTime(new Date('2025-03-01T08:15:00Z'), reference)

  assert.equal(sameYear.includes('2026'), false)
  assert.equal(olderYear.includes('2025'), true)
})

test('ETA and duration helpers produce compact display strings', () => {
  assert.equal(formatEtaFromNow(90, reference), `~${formatDateTime(new Date(reference.getTime() + 90 * 60_000), reference)}`)
  assert.equal(formatElapsedMinutes(135, 'en-US'), '2h 15m')
  assert.equal(formatDurationSeconds(45, 'en-US'), '45s')
  assert.equal(formatDurationSeconds(120, 'en-US'), '2m')
})

test('formatElapsedMinutes rolls into days past 24 hours', () => {
  assert.equal(formatElapsedMinutes(23 * 60 + 59, 'en-US'), '23h 59m')
  assert.equal(formatElapsedMinutes(24 * 60, 'en-US'), '1d')
  assert.equal(formatElapsedMinutes(30 * 60, 'en-US'), '1d 6h')
  assert.equal(formatElapsedMinutes(52 * 60 + 13, 'en-US'), '2d 4h')
  assert.equal(formatDurationSeconds(30 * 3600, 'en-US'), '1d 6h')
})

test('formatEtaFromNow omits the date for next-morning ETAs shown from the prior evening', () => {
  const eveningReference = new Date('2026-04-29T21:53:00Z')
  const nextMorning = new Date('2026-04-30T05:53:00Z')

  assert.equal(formatEtaFromNow(8 * 60, eveningReference), `~${formatClockTime(nextMorning)}`)
})

test('formatEtaFromNow keeps the date when a next-day ETA is not obviously tomorrow morning', () => {
  const eveningReference = new Date('2026-04-29T21:53:00Z')
  const nextAfternoon = new Date('2026-04-30T13:53:00Z')

  assert.equal(formatEtaFromNow(16 * 60, eveningReference), `~${formatDateTime(nextAfternoon, eveningReference)}`)
})

test('formatElapsedSeconds writes the shown language\'s units, and the API\'s English label in en-US', () => {
  assert.equal(formatElapsedSeconds(45, 'en-US'), '45s')
  assert.equal(formatElapsedSeconds(480, 'en-US'), '8m')
  assert.equal(formatElapsedSeconds(500, 'en-US'), '8m 20s')
  assert.match(formatElapsedSeconds(500, 'pt-BR'), /^8\s?min\s20\s?s$/)
})

test('formatElapsedMinutes keeps the compact English units in en-US and uses the shown language\'s units', () => {
  const english: Array<[number, string]> = [
    [0, '0m'], [5, '5m'], [59, '59m'], [60, '1h'], [135, '2h 15m'], [23 * 60 + 59, '23h 59m'],
    [24 * 60, '1d'], [30 * 60, '1d 6h'], [52 * 60 + 13, '2d 4h'], [1234 * 24 * 60, '1234d']
  ]
  for (const [minutes, expected] of english) {
    assert.equal(formatElapsedMinutes(minutes, 'en-US'), expected)
  }
  assert.match(formatElapsedMinutes(30 * 60, 'fr-FR'), /^1\s?j\s6\s?h$/)
  // The printer card's "31m left" reads in Japanese units, not an English "m".
  assert.doesNotMatch(formatElapsedMinutes(31, 'ja-JP'), /m$/)
})

test('formatDurationSeconds writes seconds under a minute and rounded minutes above, in the shown language', () => {
  assert.equal(formatDurationSeconds(59, 'en-US'), '59s')
  assert.equal(formatDurationSeconds(89, 'en-US'), '1m')
  assert.equal(formatDurationSeconds(90, 'en-US'), '2m')
  assert.doesNotMatch(formatDurationSeconds(45, 'ja-JP'), /s$/)
})

test('Japanese and Chinese durations attach their units with no space', () => {
  assert.equal(formatElapsedMinutes(31, 'ja-JP'), '31分')
  assert.equal(formatElapsedMinutes(185, 'ja-JP'), '3時間5分')
  assert.equal(formatElapsedMinutes(30 * 60, 'ja-JP'), '1日6時間')
  assert.equal(formatDurationSeconds(45, 'ja-JP'), '45秒')
  assert.equal(formatElapsedSeconds(500, 'ja-JP'), '8分20秒')
  assert.equal(formatElapsedMinutes(31, 'zh-CN'), '31分钟')
  assert.equal(formatElapsedMinutes(185, 'zh-CN'), '3小时5分钟')
})
