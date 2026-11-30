/** Every built-in API plugin has a catalog name and description (`packages/shared/src/plugin-text.ts`). */
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { builtInPluginDescriptionText, builtInPluginNameText } from '@printstream/shared'

test('each folder under src/plugins has catalog text for its plugin id', () => {
  const pluginsDir = fileURLToPath(new URL('../plugins/', import.meta.url))
  const pluginIds = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

  assert.ok(pluginIds.length > 0)
  const missing = pluginIds.filter((id) => !builtInPluginNameText(id) || !builtInPluginDescriptionText(id))
  assert.deepEqual(missing, [])
})
