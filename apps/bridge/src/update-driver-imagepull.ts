/**
 * Update driver for the combined app image's bridge role. That packaging updates
 * by pulling a newer image (`docker compose pull && docker compose up -d`): it has
 * no launcher, releases directory, or signed app bundle. This driver therefore
 * only *reports* whether the server has moved to a different build, the passive
 * out-of-sync / image-update status the API already derives from the bridge's
 * reported fingerprint covers the rest, and tells operators to pull when an
 * install is requested.
 *
 * The slim Docker bridge has its signed bundle driver, and standalone (SEA)
 * packaging keeps its in-place updater (`src/private/sea/self-update.ts`).
 */
import { text, type BridgeUpdateActionResult } from '@printstream/shared'
import { env } from './env.js'
import {
  bridgeUpdateResult,
  describeBridgeBuild,
  fetchCurrentBridgeBuild,
  type BridgeUpdateDriver
} from './update-driver.js'

const PULL_HINT = 'docker compose pull && docker compose up -d'

export function createImagePullUpdateDriver(): BridgeUpdateDriver {
  return {
    async check(): Promise<BridgeUpdateActionResult> {
      return evaluateCurrentBuild()
    },

    async install(): Promise<BridgeUpdateActionResult> {
      const result = await evaluateCurrentBuild()
      // This image cannot self-apply; surface the manual step instead of a
      // restart. `accepted` stays false so the runtime never schedules one.
      if (result.status === 'updateAvailable') {
        return bridgeUpdateResult(false, 'updateAvailable', text('bridges.update-result.image-pull-available', { command: PULL_HINT }))
      }
      return result
    },

    async confirmHealthy(): Promise<void> {
      // No in-place updates to confirm or roll back.
    }
  }
}

async function evaluateCurrentBuild(): Promise<BridgeUpdateActionResult> {
  const ownFingerprint = env.BRIDGE_RELEASE_FINGERPRINT
  if (!ownFingerprint) {
    return bridgeUpdateResult(false, 'unknown', text('bridges.update-result.no-fingerprint'))
  }

  const build = await fetchCurrentBridgeBuild(env.BRIDGE_SERVER_URL)
  if (!build) {
    return bridgeUpdateResult(false, 'unknown', text('bridges.update-result.no-server-build'))
  }
  // Status is purely fingerprint-based here; the server's update policy
  // (apps/api/src/lib/bridge-update-policy.ts) is authoritative for the richer
  // protocol/ABI gating it shows in Settings. Either way the remedy is the same
  // for the combined app image's bridge role: pull a newer image.
  if (build.sourceFingerprint === ownFingerprint) {
    return bridgeUpdateResult(false, 'current', text('bridges.update-result.matches-server'))
  }
  return bridgeUpdateResult(false, 'updateAvailable', text('bridges.update-result.available', { build: describeBridgeBuild(build) }))
}
