/** Built-in notification wording follows the workspace language; wording someone edited stays as typed. */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { registerCatalog } from '@printstream/shared'
import {
  getNotificationTemplate,
  renderNotificationTemplate,
  resetNotificationTemplateCacheForTests,
  setNotificationTemplateOverrideForTests
} from './notification-templates.js'

// A stand-in German wording for one template, as a drafted catalog would carry it.
registerCatalog('de-DE', {
  'notification.template.job-finished-success.title': '{{printerName}}: Druck abgeschlossen',
  'notification.template.job-finished-success.body': 'Auftrag: {{jobName}}'
})

afterEach(() => resetNotificationTemplateCacheForTests())

const vars = { printerName: 'X1C', jobName: 'Benchy', result: 'finished' }

test('the built-in wording renders in English by default, unchanged', () => {
  const rendered = renderNotificationTemplate('job.finished.success', vars)
  assert.equal(rendered.title, 'X1C: Print finished')
  assert.equal(rendered.body, 'Job: Benchy')
})

test('the built-in wording follows the workspace language', () => {
  const rendered = renderNotificationTemplate('job.finished.success', vars, 'de-DE')
  assert.equal(rendered.title, 'X1C: Druck abgeschlossen')
  assert.equal(rendered.body, 'Auftrag: Benchy')
})

test('a template saved before translation, still holding the English default, follows the language', () => {
  setNotificationTemplateOverrideForTests('job.finished.success', { enabled: true, title: '{{printerName}}: Print finished', body: 'Job: {{jobName}}' })
  const rendered = renderNotificationTemplate('job.finished.success', vars, 'de-DE')
  assert.equal(rendered.title, 'X1C: Druck abgeschlossen')
  assert.equal(getNotificationTemplate('job.finished.success', 'de-DE').customized, false)
})

test('edited wording stays exactly as typed in every language', () => {
  setNotificationTemplateOverrideForTests('job.finished.success', { title: 'Done on {{printerName}}!' })
  assert.equal(renderNotificationTemplate('job.finished.success', vars, 'de-DE').title, 'Done on X1C!')
  // The untouched body still follows the language.
  assert.equal(renderNotificationTemplate('job.finished.success', vars, 'de-DE').body, 'Auftrag: Benchy')
  assert.equal(getNotificationTemplate('job.finished.success', 'de-DE').customized, true)
})

test('the editor shows the defaults in the workspace language', () => {
  const template = getNotificationTemplate('job.finished.success', 'de-DE')
  assert.equal(template.defaults.title, '{{printerName}}: Druck abgeschlossen')
  assert.equal(template.title, '{{printerName}}: Druck abgeschlossen')
})
