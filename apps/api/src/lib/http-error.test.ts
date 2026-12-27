import assert from 'node:assert/strict'
import { test } from 'node:test'
import { text } from '@printstream/shared'
import { badRequest, httpErrorBody } from './http-error.js'

test('a translatable error keeps its English text and adds the catalog code and values', () => {
  const error = badRequest(text('error.ams.drying-temperature-range', { min: 45, max: 65 }))
  assert.equal(error.statusCode, 400)
  assert.equal(error.message, 'Drying temperature must be between 45 and 65 °C on this AMS.')
  assert.deepEqual(httpErrorBody(error, 'req-1'), {
    error: 'Drying temperature must be between 45 and 65 °C on this AMS.',
    requestId: 'req-1',
    code: 'error.ams.drying-temperature-range',
    params: { min: 45, max: 65 }
  })
})

test('a plain-string error keeps the old body, with no code', () => {
  assert.deepEqual(httpErrorBody(badRequest('Printer not found.'), null), { error: 'Printer not found.', requestId: null })
})

test('nested message values travel as data for the client to render', () => {
  const body = httpErrorBody(
    badRequest(text('error.ams.drying-deforms-filament', {
      temperature: 65,
      risks: [text('ams.drying.risk-label', { slot: 'A1', filamentType: text('ams.drying.unidentified-filament'), maxTemperature: 45 })]
    })),
    null
  )
  assert.match(String(body.error), /Slot A1, Unidentified filament: safe up to 45 °C/)
  assert.deepEqual((body.params as { risks: unknown[] }).risks[0], {
    key: 'ams.drying.risk-label',
    params: { slot: 'A1', filamentType: { key: 'ams.drying.unidentified-filament' }, maxTemperature: 45 }
  })
})
