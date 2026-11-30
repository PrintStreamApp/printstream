import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText } from './messages/catalogs.js'
import {
  legacyPluginDisabledEnglish,
  legacyPluginNotInstalledEnglish,
  pluginDisabledText,
  pluginNotInstalledText,
  pluginRouteRefusal
} from './plugin-route-errors.js'

test('the refusal texts name the plugin and carry its id as the plugin param', () => {
  assert.deepEqual(pluginDisabledText('orders'), {
    key: 'error.plugins.plugin-disabled',
    params: { name: { key: 'plugins.display-name.orders' }, plugin: 'orders' }
  })
  assert.equal(renderText('en-US', pluginDisabledText('orders')), 'The Orders plugin is disabled. Enable it in Settings, then try again.')
  // An uploaded plugin is named by its title-cased id, never a built-in's catalog name.
  assert.equal(renderText('en-US', pluginDisabledText('orders', 'upload')), 'The Orders plugin is disabled. Enable it in Settings, then try again.')
  assert.equal(renderText('en-US', pluginDisabledText('my-tool', 'upload')), 'The My Tool plugin is disabled. Enable it in Settings, then try again.')
  assert.deepEqual(pluginNotInstalledText('orders'), { key: 'error.plugins.plugin-not-installed', params: { plugin: 'orders' } })
  assert.equal(renderText('en-US', pluginNotInstalledText('orders')), 'Plugin is not installed.')
})

test('the legacy English is the exact text released clients match', () => {
  assert.equal(legacyPluginDisabledEnglish('plate-clearing'), 'Plugin disabled: plate-clearing')
  assert.equal(legacyPluginNotInstalledEnglish('plate-clearing'), 'Plugin not installed: plate-clearing')
})

test('a coded refusal is recognized by its code and plugin param, whatever its message language', () => {
  const disabled = { error: 'Plugin disabled: orders', code: 'error.plugins.plugin-disabled', params: { name: { key: 'plugins.display-name.orders' }, plugin: 'orders' } }
  assert.deepEqual(pluginRouteRefusal(disabled), { plugin: 'orders', reason: 'disabled' })
  // The web's ApiError carries the body as `payload`, and its message is the translated sentence.
  const apiError = Object.assign(new Error('Le plug-in Commandes est désactivé.'), { payload: disabled })
  assert.deepEqual(pluginRouteRefusal(apiError), { plugin: 'orders', reason: 'disabled' })

  const notInstalled = { error: 'Plugin not installed: orders', code: 'error.plugins.plugin-not-installed', params: { plugin: 'orders' } }
  assert.deepEqual(pluginRouteRefusal({ payload: notInstalled }), { plugin: 'orders', reason: 'not-installed' })
})

test('a coded body is never read by its English, and a code without a plugin id is not a route refusal', () => {
  // The admin route's "Plugin is not installed." shares the code but names no plugin.
  assert.equal(pluginRouteRefusal({ error: 'Plugin is not installed.', code: 'error.plugins.plugin-not-installed' }), null)
  // Another coded error whose English happens to look like the legacy text is not mistaken for one.
  assert.equal(pluginRouteRefusal({ error: 'Plugin disabled: orders', code: 'error.other' }), null)
  assert.equal(
    pluginRouteRefusal({ error: 'The Orders plugin is not available in this workspace.', code: 'error.plugins.not-available-in-workspace', params: { name: 'Orders' } }),
    null
  )
})

test('a server older than the codes is recognized by its English', () => {
  assert.deepEqual(pluginRouteRefusal({ error: 'Plugin disabled: notifications-browser' }), { plugin: 'notifications-browser', reason: 'disabled' })
  assert.deepEqual(pluginRouteRefusal({ payload: { error: 'Plugin not installed: notifications-browser' } }), { plugin: 'notifications-browser', reason: 'not-installed' })
  assert.deepEqual(pluginRouteRefusal(new Error('Plugin disabled: orders')), { plugin: 'orders', reason: 'disabled' })
  assert.deepEqual(pluginRouteRefusal('Plugin disabled: orders'), { plugin: 'orders', reason: 'disabled' })
  assert.equal(pluginRouteRefusal({ error: 'Authentication required.' }), null)
  assert.equal(pluginRouteRefusal({ error: 'Plugin disabled: ' }), null)
  assert.equal(pluginRouteRefusal(null), null)
})
