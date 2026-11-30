import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText } from './messages/catalogs.js'
import { builtInPluginDescriptionText, builtInPluginNameText, fallbackPluginTitle, pluginNameParam } from './plugin-text.js'

test('a built-in plugin is named and described from the catalog', () => {
  assert.equal(renderText('en-US', builtInPluginNameText('filament-manager')!), 'Filament')
  assert.equal(renderText('en-US', builtInPluginNameText('notifications-ntfy', 'builtin')!), 'ntfy')
  assert.equal(
    renderText('en-US', builtInPluginDescriptionText('plate-clearing')!),
    'Hold new prints until someone confirms the build plate is clear.'
  )
})

test('an unknown or uploaded plugin has no catalog text and is titled from its id', () => {
  assert.equal(builtInPluginNameText('my-uploaded-plugin'), null)
  assert.equal(builtInPluginDescriptionText('my-uploaded-plugin'), null)
  // An upload never borrows a built-in's name, even with the same id.
  assert.equal(builtInPluginNameText('orders', 'upload'), null)
  assert.equal(builtInPluginDescriptionText('orders', 'store'), null)
  // Inherited object keys are not plugin ids.
  assert.equal(builtInPluginNameText('toString'), null)
  assert.equal(pluginNameParam('my-uploaded-plugin'), 'My Uploaded Plugin')
  assert.equal(fallbackPluginTitle('my-printer-tool'), 'My Printer Tool')
})

test('the plugin-unavailable error names a built-in by its catalog name', () => {
  const message = { key: 'error.plugins.not-available-in-workspace', params: { name: pluginNameParam('print-queue') } }
  assert.equal(renderText('en-US', message), 'The Print queue plugin is not available in this workspace.')
  assert.equal(
    renderText('en-US', { ...message, params: { name: pluginNameParam('print-queue', 'upload') } }),
    'The Print Queue plugin is not available in this workspace.'
  )
})
