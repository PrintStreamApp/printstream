import assert from 'node:assert/strict'
import { test } from 'node:test'
import { missingCloudRetentionReason } from './server-backup-manager.js'

test('a hosted production server without BACKUPS_DIR reports that retention cannot run', () => {
  const reason = missingCloudRetentionReason({ kind: 'cloud', nodeEnv: 'production', backupsDir: null })
  assert.match(reason ?? '', /BACKUPS_DIR is not set/)
})

test('nothing is reported when the folder is set, the install is self-hosted, or it is a development server', () => {
  assert.equal(missingCloudRetentionReason({ kind: 'cloud', nodeEnv: 'production', backupsDir: '/backups' }), null)
  assert.equal(missingCloudRetentionReason({ kind: 'self-hosted', nodeEnv: 'production', backupsDir: null }), null)
  assert.equal(missingCloudRetentionReason({ kind: 'native', nodeEnv: 'production', backupsDir: null }), null)
  assert.equal(missingCloudRetentionReason({ kind: 'cloud', nodeEnv: 'development', backupsDir: null }), null)
})
