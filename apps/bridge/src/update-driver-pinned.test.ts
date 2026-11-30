/** A pinned bridge never installs an update, but still confirms one applied by hand. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BridgeUpdateActionResult } from '@printstream/shared'
import { withInstallsWithheld, type BridgeUpdateDriver } from './update-driver.js'

function recordingDriver() {
  const calls: string[] = []
  const driver: BridgeUpdateDriver = {
    async check(): Promise<BridgeUpdateActionResult> {
      calls.push('check')
      return { accepted: false, status: 'updateAvailable', message: 'newer build' }
    },
    async install(): Promise<BridgeUpdateActionResult> {
      calls.push('install')
      return { accepted: true, status: 'updateAvailable', message: 'installed' }
    },
    async confirmHealthy(): Promise<void> {
      calls.push('confirmHealthy')
    }
  }
  return { driver, calls }
}

test('a pinned bridge reports a newer build but never installs it', async () => {
  const { driver, calls } = recordingDriver()
  const pinned = withInstallsWithheld(driver)
  assert.equal((await pinned.check()).status, 'updateAvailable')
  const install = await pinned.install({ ignoreHoldBack: true })
  assert.equal(install.accepted, false)
  assert.equal(install.messageText?.key, 'bridges.update-result.pinned')
  assert.equal(
    install.message,
    'This bridge is pinned (BRIDGE_UPDATE_MODE=pinned), so it does not install updates. Run "update apply" on the bridge machine, or change its update mode.',
    'the console and older servers keep the English sentence'
  )
  assert.deepEqual(calls, ['check', 'check'])
})

test('a pinned bridge still confirms an update the operator applied by hand', async () => {
  const { driver, calls } = recordingDriver()
  await withInstallsWithheld(driver).confirmHealthy()
  assert.deepEqual(calls, ['confirmHealthy'])
})
