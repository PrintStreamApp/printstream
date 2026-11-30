/**
 * Where each permission lands in the role editor.
 *
 * "Other" is the fallback, and anything sitting there is a permission whose
 * home nobody chose, which is how an operator ends up scrolling past the
 * section that decides authority over customer money to find it at the bottom
 * with no heading of its own.
 *
 * Asserts against the whole catalog rather than a list of examples, so a
 * permission added later cannot quietly land in the fallback.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { permissionDefinitions, permissionValues, type Permission } from '@printstream/shared'
import { buildPermissionSections, permissionSectionId } from './permissionMatrix'

test('no permission falls through to Other', () => {
  const orphans = (permissionValues as readonly Permission[])
    .filter((permission) => permissionSectionId(permission) === 'other')
  assert.deepEqual(orphans, [], `these permissions have no section: ${orphans.join(', ')}`)
})

test('accounts, licences and billing share one section', () => {
  for (const permission of [
    'accounts.view',
    'accounts.create',
    'accounts.people.manage',
    'licenses.view',
    'licenses.revealKey',
    'licenses.issue',
    'licenses.revoke',
    'billing.manage'
  ] as Permission[]) {
    assert.equal(permissionSectionId(permission), 'accounts-licensing', permission)
  }
})

test('workspace administration stays under Platform, not with the money', () => {
  assert.equal(permissionSectionId('workspaces.manage'), 'platform')
  assert.equal(permissionSectionId('workspaces.disable'), 'platform')
})

test('every section the catalog produces is one the editor orders', () => {
  // `buildPermissionSections` drops any group whose id is not in its own
  // order list, so a new id without an entry would vanish from the UI
  // silently rather than render out of place.
  const rendered = buildPermissionSections([...permissionDefinitions]).map((section) => section.id)
  const expected = new Set(permissionDefinitions.map((definition) => permissionSectionId(definition.key)))
  for (const id of expected) {
    assert.ok(rendered.includes(id), `section "${id}" is produced but never rendered`)
  }
})

test('sections are grouped and collapsed by id, so a translated name never splits or merges them', () => {
  const sections = buildPermissionSections([...permissionDefinitions])
  const ids = sections.map((section) => section.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.match(id, /^[a-z]+(-[a-z]+)*$/)
})
