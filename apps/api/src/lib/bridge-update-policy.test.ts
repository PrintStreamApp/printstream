import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { bridgeUpdateBlocksPrinting } from '@printstream/shared'
import { buildBridgeUpdateSummary, getBridgeReleaseManifest, isSupportedRunnerAbiVersion } from './bridge-update-policy.js'
import { env } from './env.js'

// Pin the deployment mode: `resolveBridgeUpdateStatus` short-circuits to `current`
// when `isSelfHostedDeployment()` is true, which the public open-core build is by
// default (no `src/private`). These cases exercise the cloud drift/compatibility
// logic, so force cloud mode; the self-hosted case below overrides locally.
env.SELF_HOSTED = false

const FP = 'a'.repeat(64)
const OTHER_FP = 'b'.repeat(64)

function bundleFragment(extras: Record<string, unknown> = {}) {
  return {
    sourceFingerprint: FP,
    buildRevision: 'abc123def456',
    protocolVersion: 1,
    runnerAbiVersion: 'node22-ffmpeg7-v1',
    minimumRunnerAbiVersion: 'node22-ffmpeg7-v1',
    releasedAt: '2026-06-12T01:00:00.000Z',
    notesUrl: null,
    bundle: {
      url: `https://printstream.example.com/api/bridge-runtime/release-assets/bridge-${FP.slice(0, 12)}.zip`,
      sha256: 'abc123',
      signature: 'signature',
      sizeBytes: 42
    },
    ...extras
  }
}

async function writePointer(releasesDir: string, sourceFingerprint = FP) {
  await writeFile(path.join(releasesDir, 'current-bridge-build.json'), JSON.stringify({
    sourceFingerprint,
    buildRevision: 'abc123def456',
    promotedAt: '2026-06-12T02:00:00.000Z'
  }), 'utf8')
}

test('getBridgeReleaseManifest announces the promoted build with merged fragments', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    await writeFile(path.join(releasesDir, `bridge-${FP.slice(0, 12)}.release.json`), JSON.stringify(bundleFragment()), 'utf8')
    await writeFile(path.join(releasesDir, `bridge-standalone-${FP.slice(0, 12)}.release.json`), JSON.stringify(bundleFragment({
      runnerAbiVersion: 'sea-node22-v1',
      minimumRunnerAbiVersion: 'sea-node22-v1',
      bundle: null,
      binaries: {
        'linux-x64': {
          url: `https://printstream.example.com/api/bridge-runtime/release-assets/printstream-bridge-${FP.slice(0, 12)}-linux-x64.gz`,
          sha256: 'def456',
          signature: 'signature',
          sizeBytes: 99,
          compression: 'gzip',
          downloadUrl: `https://printstream.example.com/api/bridge-runtime/release-assets/printstream-bridge-${FP.slice(0, 12)}-linux-x64`
        }
      }
    })), 'utf8')
    // A fragment for an unpromoted build must not leak into the manifest.
    await writeFile(path.join(releasesDir, `bridge-${OTHER_FP.slice(0, 12)}.release.json`), JSON.stringify(bundleFragment({ sourceFingerprint: OTHER_FP })), 'utf8')

    const manifest = getBridgeReleaseManifest(undefined, { releasesDir })
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.current?.sourceFingerprint, FP)
    assert.equal(manifest.current?.bundle?.sha256, 'abc123')
    assert.equal(manifest.current?.binaries?.['linux-x64']?.sha256, 'def456')

    // The two fragments describe different runner families. Top-level ABI
    // coordinates must come from the Docker (bundle) fragment regardless of
    // merge order, legacy Docker bridges gate installs on them, while each
    // artifact carries its own family's coordinate.
    assert.equal(manifest.current?.runnerAbiVersion, 'node22-ffmpeg7-v1')
    assert.equal(manifest.current?.minimumRunnerAbiVersion, 'node22-ffmpeg7-v1')
    assert.equal(manifest.current?.bundle?.minimumRunnerAbiVersion, 'node22-ffmpeg7-v1')
    assert.equal(manifest.current?.binaries?.['linux-x64']?.minimumRunnerAbiVersion, 'sea-node22-v1')
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('getBridgeReleaseManifest advertises no build on a self-hosted bundle', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  const previous = env.SELF_HOSTED
  env.SELF_HOSTED = true
  try {
    // Even with a promoted build present on disk, a self-hosted server must not
    // advertise an installable `current`: the bundled bridge is lockstep with
    // the app and has nothing to converge to. This is the manifest-layer half of
    // the lockstep guarantee, so it does not rely on the bundled bridge's driver.
    await writePointer(releasesDir)
    await writeFile(path.join(releasesDir, `bridge-${FP.slice(0, 12)}.release.json`), JSON.stringify(bundleFragment()), 'utf8')

    const manifest = getBridgeReleaseManifest(undefined, { releasesDir })
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.current, null)
  } finally {
    env.SELF_HOSTED = previous
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('getBridgeReleaseManifest rewrites release-asset URLs to the requesting origin', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    await writeFile(path.join(releasesDir, `bridge-${FP.slice(0, 12)}.release.json`), JSON.stringify(bundleFragment({
      notesUrl: 'https://elsewhere.example.com/notes',
      binaries: {
        'linux-x64': {
          url: `https://printstream.example.com/api/bridge-runtime/release-assets/printstream-bridge-${FP.slice(0, 12)}-linux-x64.gz`,
          sha256: 'def456',
          signature: 'signature',
          sizeBytes: 99,
          compression: 'gzip',
          downloadUrl: `https://printstream.example.com/api/bridge-runtime/release-assets/printstream-bridge-${FP.slice(0, 12)}-linux-x64`
        }
      }
    })), 'utf8')

    // CI bakes one base URL into the shared fragments; each server must hand
    // out its own origin or bridges' same-origin download check rejects them.
    const manifest = getBridgeReleaseManifest(undefined, { releasesDir, assetOrigin: 'https://staging.example.net' })
    assert.equal(manifest.current?.bundle?.url, `https://staging.example.net/api/bridge-runtime/release-assets/bridge-${FP.slice(0, 12)}.zip`)
    assert.equal(manifest.current?.binaries?.['linux-x64']?.url, `https://staging.example.net/api/bridge-runtime/release-assets/printstream-bridge-${FP.slice(0, 12)}-linux-x64.gz`)
    assert.equal(manifest.current?.binaries?.['linux-x64']?.downloadUrl, `https://staging.example.net/api/bridge-runtime/release-assets/printstream-bridge-${FP.slice(0, 12)}-linux-x64`)
    // URLs outside the release-assets route are not the server's to rewrite.
    assert.equal(manifest.current?.notesUrl, 'https://elsewhere.example.com/notes')

    // Without a request origin (e.g. internal callers) URLs pass through.
    const untouched = getBridgeReleaseManifest(undefined, { releasesDir })
    assert.equal(untouched.current?.bundle?.url, `https://printstream.example.com/api/bridge-runtime/release-assets/bridge-${FP.slice(0, 12)}.zip`)
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('getBridgeReleaseManifest has no current build without a promotion pointer or artifacts', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    assert.equal(getBridgeReleaseManifest(undefined, { releasesDir }).current, null)

    // Pointer without published fragments: still nothing to announce.
    await writePointer(releasesDir)
    assert.equal(getBridgeReleaseManifest(undefined, { releasesDir }).current, null)
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('buildBridgeUpdateSummary reports in-sync bridges as current', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    const summary = buildBridgeUpdateSummary({
      releaseFingerprint: FP,
      protocolVersion: 1,
      runnerAbiVersion: 'sea-node22-v1'
    }, { releasesDir })

    assert.equal(summary.status, 'current')
    assert.equal(summary.latestReleaseFingerprint, FP)
    assert.equal(summary.manualUpdateCommand, null)
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('buildBridgeUpdateSummary flags fingerprint mismatches as update available', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    const summary = buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      buildRevision: 'old',
      protocolVersion: 1,
      runnerAbiVersion: 'node22-ffmpeg7-v1'
    }, { releasesDir })

    assert.equal(summary.status, 'updateAvailable')
    assert.equal(summary.currentReleaseFingerprint, OTHER_FP)
    assert.equal(summary.latestBuildRevision, 'abc123def456')
    // No app bundle is published for the promoted build, so this Docker bridge
    // cannot self-apply: the pull command must be surfaced up front (issue #50).
    assert.equal(summary.manualUpdateCommand, 'docker compose pull bridge && docker compose up -d bridge')
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('buildBridgeUpdateSummary omits the manual command when a matching app bundle is published', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    await writeFile(path.join(releasesDir, `bridge-${FP.slice(0, 12)}.release.json`), JSON.stringify(bundleFragment()), 'utf8')

    // The promoted build ships an app bundle for this bridge's exact runner
    // ABI, so the in-app "Update bridge" action self-applies, no manual step.
    const selfApplying = buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      protocolVersion: 1,
      runnerAbiVersion: 'node22-ffmpeg7-v1'
    }, { releasesDir })
    assert.equal(selfApplying.status, 'updateAvailable')
    assert.equal(selfApplying.manualUpdateCommand, null)

    // A bridge on a different exact ABI cannot activate that bundle (the
    // bridge's bundle driver requires an exact match), so it gets the command.
    const abiMismatch = buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      protocolVersion: 1,
      runnerAbiVersion: 'node22.22.3-ffmpeg7-v1'
    }, { releasesDir })
    assert.equal(abiMismatch.status, 'updateAvailable')
    assert.equal(abiMismatch.manualUpdateCommand, 'docker compose pull bridge && docker compose up -d bridge')

    // Standalone bridges self-update their binary; never show a Docker command.
    const standalone = buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      protocolVersion: 1,
      runnerAbiVersion: 'sea-node22-v1'
    }, { releasesDir })
    assert.equal(standalone.status, 'updateAvailable')
    assert.equal(standalone.manualUpdateCommand, null)
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('a Docker bridge is never offered an in-app update built for another Node version', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  const node22 = 'node22.23.4-ffmpeg7-v1'
  const node24 = 'node24.22.3-ffmpeg7-v1'
  const pullCommand = 'docker compose pull bridge && docker compose up -d bridge'

  /** Publishes a build for `buildAbi` and returns what a drifted bridge on `bridgeAbi` is told. */
  async function summaryFor(buildAbi: string, bridgeAbi: string) {
    const fragment = { ...bundleFragment(), runnerAbiVersion: buildAbi, minimumRunnerAbiVersion: buildAbi }
    await writeFile(path.join(releasesDir, `bridge-${FP.slice(0, 12)}.release.json`), JSON.stringify(fragment), 'utf8')
    return buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      protocolVersion: 1,
      runnerAbiVersion: bridgeAbi
    }, { releasesDir })
  }

  try {
    await writePointer(releasesDir)

    // Both directions matter: 22 to 24 is the upgrade, 24 to 22 a server rollback. The bridge
    // keeps printing (`updateAvailable` does not block) but is told to pull an image.
    for (const [buildAbi, bridgeAbi] of [[node24, node22], [node22, node24]] as const) {
      const crossNode = await summaryFor(buildAbi, bridgeAbi)
      assert.equal(crossNode.status, 'updateAvailable')
      assert.equal(bridgeUpdateBlocksPrinting(crossNode.status), false)
      assert.equal(crossNode.manualUpdateCommand, pullCommand)
    }

    // The same Node version on both sides still updates in place.
    const matching = await summaryFor(node24, node24)
    assert.equal(matching.status, 'updateAvailable')
    assert.equal(matching.manualUpdateCommand, null)
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('buildBridgeUpdateSummary preserves a reported hold-back while fingerprints differ', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    const summary = buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      protocolVersion: 1,
      runnerAbiVersion: 'sea-node22-v1',
      updateStatus: 'updateHeldBack'
    }, { releasesDir })

    assert.equal(summary.status, 'updateHeldBack')
    assert.equal(summary.manualUpdateCommand, 'printstream-bridge update apply')
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('buildBridgeUpdateSummary reports a bundled self-hosted bridge as current regardless of drift', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  const previous = env.SELF_HOSTED
  env.SELF_HOSTED = true
  try {
    await writePointer(releasesDir)
    // A fingerprint mismatch (would be `updateAvailable` on cloud), a drifted
    // runner ABI (would be `runnerUpdateRequired`), and a self-reported
    // `unsupported` status all collapse to `current`: the bundled bridge is
    // lockstep with the app and has no independent update to surface or apply.
    const drifted = buildBridgeUpdateSummary({
      releaseFingerprint: OTHER_FP,
      protocolVersion: 1,
      runnerAbiVersion: 'old-runner',
      updateStatus: 'unsupported'
    }, { releasesDir })
    assert.equal(drifted.status, 'current')
    assert.equal(drifted.manualUpdateCommand, null)
  } finally {
    env.SELF_HOSTED = previous
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('isSupportedRunnerAbiVersion accepts both Docker ABI spellings and the SEA ABI', () => {
  // Legacy images report the bare family string; bundle-self-update images
  // embed the exact pinned Node version. Both must stay print-compatible:
  // rejecting the legacy spelling would blanket-block every existing Docker
  // bridge (`runnerUpdateRequired` blocks printing).
  assert.equal(isSupportedRunnerAbiVersion('node22-ffmpeg7-v1'), true)
  assert.equal(isSupportedRunnerAbiVersion('node22.22.3-ffmpeg7-v1'), true)
  assert.equal(isSupportedRunnerAbiVersion('node22.99.0-ffmpeg7-v1'), true)
  assert.equal(isSupportedRunnerAbiVersion('sea-node22-v1'), true)
  // Node 24 images report only the full version.
  assert.equal(isSupportedRunnerAbiVersion('node24.22.3-ffmpeg7-v1'), true)
  assert.equal(isSupportedRunnerAbiVersion('node24-ffmpeg7-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('node24.22-ffmpeg7-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('node24.22.3-ffmpeg8-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('node23.1.0-ffmpeg7-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('node26.1.0-ffmpeg7-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('sea-node24-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('node20-ffmpeg7-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('node22-ffmpeg8-v1'), false)
  assert.equal(isSupportedRunnerAbiVersion('old-runner'), false)
})

test('buildBridgeUpdateSummary keeps protocol and runner compatibility gates', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    assert.equal(buildBridgeUpdateSummary({
      releaseFingerprint: FP,
      protocolVersion: 0,
      runnerAbiVersion: 'node22-ffmpeg7-v1'
    }, { releasesDir }).status, 'updateRequired')

    const runner = buildBridgeUpdateSummary({
      releaseFingerprint: FP,
      protocolVersion: 1,
      runnerAbiVersion: 'old-runner'
    }, { releasesDir })
    assert.equal(runner.status, 'runnerUpdateRequired')
    assert.equal(runner.manualUpdateCommand, 'docker compose pull bridge && docker compose up -d bridge')

    assert.equal(buildBridgeUpdateSummary({
      protocolVersion: 1,
      runnerAbiVersion: 'sea-node22-v1'
    }, { releasesDir }).status, 'unknown')
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})

test('buildBridgeUpdateSummary carries a stored update error as catalog text beside its English', async () => {
  const releasesDir = await mkdtemp(path.join(tmpdir(), 'bridge-builds-'))
  try {
    await writePointer(releasesDir)
    const english = 'This bridge build has no release fingerprint; updates are disabled.'
    const withText = buildBridgeUpdateSummary({
      releaseFingerprint: FP,
      lastUpdateError: english,
      lastUpdateErrorText: { key: 'bridges.update-result.no-fingerprint' }
    }, { releasesDir })
    assert.equal(withText.lastError, english)
    assert.deepEqual(withText.lastErrorText, { key: 'bridges.update-result.no-fingerprint' })

    // An older bridge's English-only reason, and a malformed stored value, both show the English.
    for (const lastUpdateErrorText of [null, { notAKey: true }, { key: '' }]) {
      const summary = buildBridgeUpdateSummary({ releaseFingerprint: FP, lastUpdateError: english, lastUpdateErrorText }, { releasesDir })
      assert.equal(summary.lastError, english)
      assert.equal(summary.lastErrorText, null)
    }

    // A rolled-back build rewrote the English and left the earlier reason's text: the English wins.
    const stale = buildBridgeUpdateSummary({
      releaseFingerprint: FP,
      lastUpdateError: 'Bridge update download failed.',
      lastUpdateErrorText: { key: 'bridges.update-result.no-fingerprint' }
    }, { releasesDir })
    assert.equal(stale.lastError, 'Bridge update download failed.')
    assert.equal(stale.lastErrorText, null)

    // Text with no English reason beside it is never shown on its own.
    const orphan = buildBridgeUpdateSummary({ releaseFingerprint: FP, lastUpdateError: null, lastUpdateErrorText: { key: 'bridges.update-result.no-fingerprint' } }, { releasesDir })
    assert.equal(orphan.lastErrorText, null)
  } finally {
    await rm(releasesDir, { recursive: true, force: true })
  }
})
