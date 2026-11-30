/**
 * Permission catalog shared by the API and web client: the canonical list of
 * permission keys and finer-grained scopes, their human-facing definitions,
 * workspace/platform visibility filters, prerequisite implications, and the
 * scope-to-permission fallback map.
 */
import { z } from 'zod'
import { renderText, text, type LocalizedText } from './messages/catalogs.js'

export const permissionValues = [
  'accounts.create',
  'accounts.people.manage',
  'accounts.view',
  'auth.access.view',
  'auth.bypassSupportAccess',
  'auth.manageSupportAccess',
  'auth.passkeys.edit',
  'auth.passkeys.revoke',
  'auth.passkeys.view',
  'auth.providers.manage',
  'auth.roles.assign',
  'auth.roles.create',
  'auth.roles.delete',
  'auth.roles.edit',
  'auth.roles.view',
  'auth.serviceAccounts.assignRoles',
  'auth.serviceAccounts.create',
  'auth.serviceAccounts.edit',
  'auth.serviceAccounts.revoke',
  'auth.serviceAccounts.view',
  'auth.sessionPolicy.manage',
  'auth.users.assignRoles',
  // Retained for stored permission compatibility. It is no longer exposed or honored for managed-user email changes.
  'auth.users.changeEmail',
  'auth.users.create',
  'auth.users.delete',
  'auth.users.disableSignIn',
  'auth.users.edit',
  'auth.users.revokeSessions',
  'auth.users.view',
  'auth.users.viewSessions',
  'billing.manage',
  'billing.manageOwn',
  'camera.view',
  'jobs.delete',
  'jobs.view',
  'library.download',
  'library.manage',
  'library.upload',
  'library.view',
  'licenses.issue',
  'licenses.revealKey',
  'licenses.revoke',
  'licenses.view',
  'plugins.manage',
  'printerStorage.download',
  'printerStorage.view',
  'printers.clearPlate',
  'printers.control',
  'printers.manage',
  'printers.view',
  'prints.dispatch',
  'settings.manage',
  'workspaces.disable',
  'workspaces.manage'
] as const

export const permissionSchema = z.enum(permissionValues)

export type Permission = z.infer<typeof permissionSchema>

export const permissionScopeValues = [
  'printerStorage.view.models',
  'printerStorage.view.timelapses',
  'prints.dispatch.printerStorage',
  'printers.control.calibrate',
  'printers.control.hmsClear',
  'printers.control.manualControls',
  'printers.control.refresh',
  'printers.manage.ams',
  'printers.manage.settings',
  'printers.manage.storageEdit',
  'printers.manage.storageUpload'
] as const

export type PermissionScope = Permission | (typeof permissionScopeValues)[number]

export const permissionDefinitionSchema = z.object({
  key: permissionSchema,
  label: z.string(),
  description: z.string()
})

export type PermissionDefinition = z.infer<typeof permissionDefinitionSchema>

/**
 * Customer accounts and self-hosted licences, as an OPERATOR sees them.
 *
 * Platform-only, and deliberately granular: these gate real money and other
 * people's credentials. Before them the licence routes checked only the
 * `isPlatformUser` boolean, so the built-in Support role, defined with no
 * permissions at all, could reveal, revoke and issue any customer's key.
 */
export const ACCOUNTS_CREATE_PERMISSION: Permission = 'accounts.create'
export const ACCOUNTS_PEOPLE_MANAGE_PERMISSION: Permission = 'accounts.people.manage'
export const ACCOUNTS_VIEW_PERMISSION: Permission = 'accounts.view'
export const LICENSES_ISSUE_PERMISSION: Permission = 'licenses.issue'
export const LICENSES_REVEAL_KEY_PERMISSION: Permission = 'licenses.revealKey'
export const LICENSES_REVOKE_PERMISSION: Permission = 'licenses.revoke'
export const LICENSES_VIEW_PERMISSION: Permission = 'licenses.view'

export const AUTH_ACCESS_VIEW_PERMISSION: Permission = 'auth.access.view'
export const AUTH_BYPASS_SUPPORT_ACCESS_PERMISSION: Permission = 'auth.bypassSupportAccess'
export const AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION: Permission = 'auth.manageSupportAccess'
export const AUTH_PASSKEYS_EDIT_PERMISSION: Permission = 'auth.passkeys.edit'
export const AUTH_PASSKEYS_REVOKE_PERMISSION: Permission = 'auth.passkeys.revoke'
export const AUTH_PASSKEYS_VIEW_PERMISSION: Permission = 'auth.passkeys.view'
export const AUTH_PROVIDERS_MANAGE_PERMISSION: Permission = 'auth.providers.manage'
export const AUTH_ROLES_ASSIGN_PERMISSION: Permission = 'auth.roles.assign'
export const AUTH_ROLES_CREATE_PERMISSION: Permission = 'auth.roles.create'
export const AUTH_ROLES_DELETE_PERMISSION: Permission = 'auth.roles.delete'
export const AUTH_ROLES_EDIT_PERMISSION: Permission = 'auth.roles.edit'
export const AUTH_ROLES_VIEW_PERMISSION: Permission = 'auth.roles.view'
export const AUTH_SERVICE_ACCOUNTS_ASSIGN_ROLES_PERMISSION: Permission = 'auth.serviceAccounts.assignRoles'
export const AUTH_SERVICE_ACCOUNTS_CREATE_PERMISSION: Permission = 'auth.serviceAccounts.create'
export const AUTH_SERVICE_ACCOUNTS_EDIT_PERMISSION: Permission = 'auth.serviceAccounts.edit'
export const AUTH_SERVICE_ACCOUNTS_REVOKE_PERMISSION: Permission = 'auth.serviceAccounts.revoke'
export const AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION: Permission = 'auth.serviceAccounts.view'
export const AUTH_SESSION_POLICY_MANAGE_PERMISSION: Permission = 'auth.sessionPolicy.manage'
export const AUTH_USERS_ASSIGN_ROLES_PERMISSION: Permission = 'auth.users.assignRoles'
export const AUTH_USERS_CHANGE_EMAIL_PERMISSION: Permission = 'auth.users.changeEmail'
export const AUTH_USERS_CREATE_PERMISSION: Permission = 'auth.users.create'
export const AUTH_USERS_DELETE_PERMISSION: Permission = 'auth.users.delete'
export const AUTH_USERS_DISABLE_SIGN_IN_PERMISSION: Permission = 'auth.users.disableSignIn'
export const AUTH_USERS_EDIT_PERMISSION: Permission = 'auth.users.edit'
export const AUTH_USERS_REVOKE_SESSIONS_PERMISSION: Permission = 'auth.users.revokeSessions'
export const AUTH_USERS_VIEW_PERMISSION: Permission = 'auth.users.view'
export const AUTH_USERS_VIEW_SESSIONS_PERMISSION: Permission = 'auth.users.viewSessions'
export const BILLING_MANAGE_PERMISSION: Permission = 'billing.manage'
export const BILLING_MANAGE_OWN_PERMISSION: Permission = 'billing.manageOwn'
export const CAMERA_VIEW_PERMISSION: Permission = 'camera.view'
export const JOBS_DELETE_PERMISSION: Permission = 'jobs.delete'
export const JOBS_VIEW_PERMISSION: Permission = 'jobs.view'
export const LIBRARY_DOWNLOAD_PERMISSION: Permission = 'library.download'
export const LIBRARY_MANAGE_PERMISSION: Permission = 'library.manage'
export const LIBRARY_UPLOAD_PERMISSION: Permission = 'library.upload'
export const LIBRARY_VIEW_PERMISSION: Permission = 'library.view'
export const PLUGINS_MANAGE_PERMISSION: Permission = 'plugins.manage'
export const PRINTER_STORAGE_DOWNLOAD_PERMISSION: Permission = 'printerStorage.download'
export const PRINTER_STORAGE_VIEW_PERMISSION: Permission = 'printerStorage.view'
export const PRINTERS_CLEAR_PLATE_PERMISSION: Permission = 'printers.clearPlate'
export const PRINTERS_CONTROL_PERMISSION: Permission = 'printers.control'
export const PRINTERS_MANAGE_PERMISSION: Permission = 'printers.manage'
export const PRINTERS_VIEW_PERMISSION: Permission = 'printers.view'
export const PRINTS_DISPATCH_PERMISSION: Permission = 'prints.dispatch'
export const SETTINGS_MANAGE_PERMISSION: Permission = 'settings.manage'
// The permission STRINGS stay `tenants.*`: they are stored in every
// `AuthGroup.permissions` array, so renaming them would revoke these
// capabilities from existing groups.
export const WORKSPACES_DISABLE_PERMISSION: Permission = 'workspaces.disable'
export const WORKSPACES_MANAGE_PERMISSION: Permission = 'workspaces.manage'

const workspaceHiddenPermissions = new Set<Permission>([
  ACCOUNTS_CREATE_PERMISSION,
  ACCOUNTS_PEOPLE_MANAGE_PERMISSION,
  ACCOUNTS_VIEW_PERMISSION,
  LICENSES_ISSUE_PERMISSION,
  LICENSES_REVEAL_KEY_PERMISSION,
  LICENSES_REVOKE_PERMISSION,
  LICENSES_VIEW_PERMISSION,
  AUTH_BYPASS_SUPPORT_ACCESS_PERMISSION,
  BILLING_MANAGE_PERMISSION,
  PLUGINS_MANAGE_PERMISSION,
  WORKSPACES_DISABLE_PERMISSION,
  WORKSPACES_MANAGE_PERMISSION
])

const platformVisiblePermissions = new Set<Permission>([
  ACCOUNTS_CREATE_PERMISSION,
  ACCOUNTS_PEOPLE_MANAGE_PERMISSION,
  ACCOUNTS_VIEW_PERMISSION,
  LICENSES_ISSUE_PERMISSION,
  LICENSES_REVEAL_KEY_PERMISSION,
  LICENSES_REVOKE_PERMISSION,
  LICENSES_VIEW_PERMISSION,
  AUTH_ACCESS_VIEW_PERMISSION,
  AUTH_BYPASS_SUPPORT_ACCESS_PERMISSION,
  BILLING_MANAGE_PERMISSION,
  PLUGINS_MANAGE_PERMISSION,
  AUTH_PASSKEYS_EDIT_PERMISSION,
  AUTH_PASSKEYS_REVOKE_PERMISSION,
  AUTH_PASSKEYS_VIEW_PERMISSION,
  AUTH_PROVIDERS_MANAGE_PERMISSION,
  AUTH_ROLES_ASSIGN_PERMISSION,
  AUTH_ROLES_CREATE_PERMISSION,
  AUTH_ROLES_DELETE_PERMISSION,
  AUTH_ROLES_EDIT_PERMISSION,
  AUTH_ROLES_VIEW_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_ASSIGN_ROLES_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_CREATE_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_EDIT_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_REVOKE_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION,
  AUTH_SESSION_POLICY_MANAGE_PERMISSION,
  AUTH_USERS_ASSIGN_ROLES_PERMISSION,
  AUTH_USERS_CREATE_PERMISSION,
  AUTH_USERS_DELETE_PERMISSION,
  AUTH_USERS_DISABLE_SIGN_IN_PERMISSION,
  AUTH_USERS_EDIT_PERMISSION,
  AUTH_USERS_REVOKE_SESSIONS_PERMISSION,
  AUTH_USERS_VIEW_PERMISSION,
  AUTH_USERS_VIEW_SESSIONS_PERMISSION,
  SETTINGS_MANAGE_PERMISSION,
  WORKSPACES_DISABLE_PERMISSION,
  WORKSPACES_MANAGE_PERMISSION
])

export function isPermissionVisibleInWorkspaceContext(permission: Permission): boolean {
  return !workspaceHiddenPermissions.has(permission)
}

export function filterPermissionsForWorkspaceContext(permissions: readonly Permission[]): Permission[] {
  return permissions.filter(isPermissionVisibleInWorkspaceContext)
}

export function filterPermissionDefinitionsForWorkspaceContext(
  definitions: readonly PermissionDefinition[]
): PermissionDefinition[] {
  return definitions.filter((definition) => isPermissionVisibleInWorkspaceContext(definition.key))
}

export function isPermissionVisibleInPlatformContext(permission: Permission): boolean {
  return platformVisiblePermissions.has(permission)
}

export function filterPermissionsForPlatformContext(permissions: readonly Permission[]): Permission[] {
  return permissions.filter(isPermissionVisibleInPlatformContext)
}

export function filterPermissionDefinitionsForPlatformContext(
  definitions: readonly PermissionDefinition[]
): PermissionDefinition[] {
  return definitions.filter((definition) => isPermissionVisibleInPlatformContext(definition.key))
}

export const PRINTER_STORAGE_VIEW_MODELS_SCOPE = 'printerStorage.view.models' as const
export const PRINTER_STORAGE_VIEW_TIMELAPSES_SCOPE = 'printerStorage.view.timelapses' as const
export const PRINTS_DISPATCH_PRINTER_STORAGE_SCOPE = 'prints.dispatch.printerStorage' as const
export const PRINTERS_CONTROL_CALIBRATE_SCOPE = 'printers.control.calibrate' as const
export const PRINTERS_CONTROL_HMS_CLEAR_SCOPE = 'printers.control.hmsClear' as const
export const PRINTERS_CONTROL_MANUAL_CONTROLS_SCOPE = 'printers.control.manualControls' as const
export const PRINTERS_CONTROL_REFRESH_SCOPE = 'printers.control.refresh' as const
export const PRINTERS_MANAGE_AMS_SCOPE = 'printers.manage.ams' as const
export const PRINTERS_MANAGE_SETTINGS_SCOPE = 'printers.manage.settings' as const
export const PRINTERS_MANAGE_STORAGE_EDIT_SCOPE = 'printers.manage.storageEdit' as const
export const PRINTERS_MANAGE_STORAGE_UPLOAD_SCOPE = 'printers.manage.storageUpload' as const

const permissionScopeFallbacks = new Map<(typeof permissionScopeValues)[number], Permission>([
  [PRINTER_STORAGE_VIEW_MODELS_SCOPE, PRINTER_STORAGE_VIEW_PERMISSION],
  [PRINTER_STORAGE_VIEW_TIMELAPSES_SCOPE, PRINTER_STORAGE_VIEW_PERMISSION],
  [PRINTS_DISPATCH_PRINTER_STORAGE_SCOPE, PRINTS_DISPATCH_PERMISSION],
  [PRINTERS_CONTROL_CALIBRATE_SCOPE, PRINTERS_CONTROL_PERMISSION],
  [PRINTERS_CONTROL_HMS_CLEAR_SCOPE, PRINTERS_CONTROL_PERMISSION],
  [PRINTERS_CONTROL_MANUAL_CONTROLS_SCOPE, PRINTERS_CONTROL_PERMISSION],
  [PRINTERS_CONTROL_REFRESH_SCOPE, PRINTERS_CONTROL_PERMISSION],
  [PRINTERS_MANAGE_AMS_SCOPE, PRINTERS_MANAGE_PERMISSION],
  [PRINTERS_MANAGE_SETTINGS_SCOPE, PRINTERS_MANAGE_PERMISSION],
  [PRINTERS_MANAGE_STORAGE_EDIT_SCOPE, PRINTERS_MANAGE_PERMISSION],
  [PRINTERS_MANAGE_STORAGE_UPLOAD_SCOPE, PRINTERS_MANAGE_PERMISSION]
])

export function resolvePermissionScope(permission: PermissionScope): Permission {
  return permissionScopeFallbacks.get(permission as (typeof permissionScopeValues)[number]) ?? permission as Permission
}

/**
 * Maps each permission to the set of permissions it requires to be useful.
 * Only direct (immediate) prerequisites are listed; transitive closure is computed by `resolveImpliedPermissions`.
 */
const permissionImplications = new Map<Permission, readonly Permission[]>([
  // Auth - Passkeys
  [AUTH_PASSKEYS_VIEW_PERMISSION, [AUTH_USERS_VIEW_PERMISSION]],
  [AUTH_PASSKEYS_EDIT_PERMISSION, [AUTH_PASSKEYS_VIEW_PERMISSION]],
  [AUTH_PASSKEYS_REVOKE_PERMISSION, [AUTH_PASSKEYS_VIEW_PERMISSION]],
  // Auth - Roles
  [AUTH_ROLES_CREATE_PERMISSION, [AUTH_ROLES_VIEW_PERMISSION]],
  [AUTH_ROLES_EDIT_PERMISSION, [AUTH_ROLES_VIEW_PERMISSION]],
  [AUTH_ROLES_DELETE_PERMISSION, [AUTH_ROLES_VIEW_PERMISSION]],
  [AUTH_ROLES_ASSIGN_PERMISSION, [AUTH_ROLES_VIEW_PERMISSION, AUTH_USERS_VIEW_PERMISSION]],
  // Auth - Users
  [AUTH_USERS_VIEW_PERMISSION, [AUTH_ACCESS_VIEW_PERMISSION]],
  [AUTH_USERS_CREATE_PERMISSION, [AUTH_USERS_VIEW_PERMISSION]],
  [AUTH_USERS_EDIT_PERMISSION, [AUTH_USERS_VIEW_PERMISSION]],
  [AUTH_USERS_DELETE_PERMISSION, [AUTH_USERS_VIEW_PERMISSION]],
  [AUTH_USERS_ASSIGN_ROLES_PERMISSION, [AUTH_USERS_VIEW_PERMISSION, AUTH_ROLES_VIEW_PERMISSION]],
  [AUTH_USERS_DISABLE_SIGN_IN_PERMISSION, [AUTH_USERS_VIEW_PERMISSION]],
  [AUTH_USERS_VIEW_SESSIONS_PERMISSION, [AUTH_USERS_VIEW_PERMISSION]],
  [AUTH_USERS_REVOKE_SESSIONS_PERMISSION, [AUTH_USERS_VIEW_SESSIONS_PERMISSION]],
  // Auth - Service Accounts
  [AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION, [AUTH_ACCESS_VIEW_PERMISSION]],
  [AUTH_SERVICE_ACCOUNTS_CREATE_PERMISSION, [AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION]],
  [AUTH_SERVICE_ACCOUNTS_EDIT_PERMISSION, [AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION]],
  [AUTH_SERVICE_ACCOUNTS_REVOKE_PERMISSION, [AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION]],
  [AUTH_SERVICE_ACCOUNTS_ASSIGN_ROLES_PERMISSION, [AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION, AUTH_ROLES_VIEW_PERMISSION]],
  // Auth - Other
  [AUTH_ROLES_VIEW_PERMISSION, [AUTH_ACCESS_VIEW_PERMISSION]],
  [AUTH_PROVIDERS_MANAGE_PERMISSION, [AUTH_ACCESS_VIEW_PERMISSION]],
  [AUTH_SESSION_POLICY_MANAGE_PERMISSION, [AUTH_ACCESS_VIEW_PERMISSION]],
  [AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION, [AUTH_ACCESS_VIEW_PERMISSION]],
  [WORKSPACES_DISABLE_PERMISSION, [WORKSPACES_MANAGE_PERMISSION]],
  // Library
  [LIBRARY_UPLOAD_PERMISSION, [LIBRARY_VIEW_PERMISSION]],
  [LIBRARY_DOWNLOAD_PERMISSION, [LIBRARY_VIEW_PERMISSION]],
  [LIBRARY_MANAGE_PERMISSION, [LIBRARY_VIEW_PERMISSION]],
  // Jobs
  [JOBS_DELETE_PERMISSION, [JOBS_VIEW_PERMISSION]],
  // Printers
  [PRINTERS_CONTROL_PERMISSION, [PRINTERS_VIEW_PERMISSION]],
  [PRINTERS_MANAGE_PERMISSION, [PRINTERS_VIEW_PERMISSION]],
  [PRINTERS_CLEAR_PLATE_PERMISSION, [PRINTERS_VIEW_PERMISSION, PRINTERS_CONTROL_PERMISSION]],
  [CAMERA_VIEW_PERMISSION, [PRINTERS_VIEW_PERMISSION]],
  // Printer Storage
  [PRINTER_STORAGE_VIEW_PERMISSION, [PRINTERS_VIEW_PERMISSION]],
  [PRINTER_STORAGE_DOWNLOAD_PERMISSION, [PRINTER_STORAGE_VIEW_PERMISSION]],
  // Prints
  [PRINTS_DISPATCH_PERMISSION, [PRINTERS_VIEW_PERMISSION, LIBRARY_VIEW_PERMISSION]]
])

/**
 * Given a set of selected permissions, returns all additional permissions that are
 * implied as prerequisites (transitive closure). Does not include the input permissions.
 */
export function resolveImpliedPermissions(selected: readonly Permission[]): Permission[] {
  const result = new Set<Permission>()
  const queue = [...selected]
  const visited = new Set<Permission>(selected)

  while (queue.length > 0) {
    const current = queue.pop()!
    const implications = permissionImplications.get(current)
    if (!implications) continue
    for (const implied of implications) {
      if (!visited.has(implied)) {
        visited.add(implied)
        result.add(implied)
        queue.push(implied)
      }
    }
  }

  return [...result]
}

/**
 * Returns the direct prerequisite permissions for a single permission.
 * Returns an empty array if none are defined.
 */
export function getPermissionPrerequisites(permission: Permission): readonly Permission[] {
  return permissionImplications.get(permission) ?? []
}

/**
 * Returns all permissions that directly require the given permission as a prerequisite.
 * Useful for UI to show what depends on a permission being granted.
 */
export function getPermissionDependents(permission: Permission): Permission[] {
  const dependents: Permission[] = []
  for (const [child, parents] of permissionImplications) {
    if (parents.includes(permission)) {
      dependents.push(child)
    }
  }
  return dependents
}

/**
 * Each permission's label and description as catalog text, so the role and permission screens show
 * them in the reader's language. Keys follow the permission id in kebab case.
 */
export const PERMISSION_TEXT: Readonly<Partial<Record<Permission, { label: LocalizedText; description: LocalizedText }>>> = {
  [ACCOUNTS_VIEW_PERMISSION]: { label: text('permission.accounts.view.label'), description: text('permission.accounts.view.description') },
  [ACCOUNTS_CREATE_PERMISSION]: { label: text('permission.accounts.create.label'), description: text('permission.accounts.create.description') },
  [ACCOUNTS_PEOPLE_MANAGE_PERMISSION]: { label: text('permission.accounts.people.manage.label'), description: text('permission.accounts.people.manage.description') },
  [LICENSES_VIEW_PERMISSION]: { label: text('permission.licenses.view.label'), description: text('permission.licenses.view.description') },
  [LICENSES_REVEAL_KEY_PERMISSION]: { label: text('permission.licenses.reveal-key.label'), description: text('permission.licenses.reveal-key.description') },
  [LICENSES_ISSUE_PERMISSION]: { label: text('permission.licenses.issue.label'), description: text('permission.licenses.issue.description') },
  [LICENSES_REVOKE_PERMISSION]: { label: text('permission.licenses.revoke.label'), description: text('permission.licenses.revoke.description') },
  [AUTH_ACCESS_VIEW_PERMISSION]: { label: text('permission.auth.access.view.label'), description: text('permission.auth.access.view.description') },
  [AUTH_BYPASS_SUPPORT_ACCESS_PERMISSION]: { label: text('permission.auth.bypass-support-access.label'), description: text('permission.auth.bypass-support-access.description') },
  [AUTH_PROVIDERS_MANAGE_PERMISSION]: { label: text('permission.auth.providers.manage.label'), description: text('permission.auth.providers.manage.description') },
  [AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION]: { label: text('permission.auth.manage-support-access.label'), description: text('permission.auth.manage-support-access.description') },
  [AUTH_PASSKEYS_VIEW_PERMISSION]: { label: text('permission.auth.passkeys.view.label'), description: text('permission.auth.passkeys.view.description') },
  [AUTH_PASSKEYS_EDIT_PERMISSION]: { label: text('permission.auth.passkeys.edit.label'), description: text('permission.auth.passkeys.edit.description') },
  [AUTH_PASSKEYS_REVOKE_PERMISSION]: { label: text('permission.auth.passkeys.revoke.label'), description: text('permission.auth.passkeys.revoke.description') },
  [AUTH_ROLES_VIEW_PERMISSION]: { label: text('permission.auth.roles.view.label'), description: text('permission.auth.roles.view.description') },
  [AUTH_ROLES_CREATE_PERMISSION]: { label: text('permission.auth.roles.create.label'), description: text('permission.auth.roles.create.description') },
  [AUTH_ROLES_EDIT_PERMISSION]: { label: text('permission.auth.roles.edit.label'), description: text('permission.auth.roles.edit.description') },
  [AUTH_ROLES_DELETE_PERMISSION]: { label: text('permission.auth.roles.delete.label'), description: text('permission.auth.roles.delete.description') },
  [AUTH_ROLES_ASSIGN_PERMISSION]: { label: text('permission.auth.roles.assign.label'), description: text('permission.auth.roles.assign.description') },
  [AUTH_USERS_VIEW_PERMISSION]: { label: text('permission.auth.users.view.label'), description: text('permission.auth.users.view.description') },
  [AUTH_USERS_CREATE_PERMISSION]: { label: text('permission.auth.users.create.label'), description: text('permission.auth.users.create.description') },
  [AUTH_USERS_EDIT_PERMISSION]: { label: text('permission.auth.users.edit.label'), description: text('permission.auth.users.edit.description') },
  [AUTH_USERS_ASSIGN_ROLES_PERMISSION]: { label: text('permission.auth.users.assign-roles.label'), description: text('permission.auth.users.assign-roles.description') },
  [AUTH_USERS_DISABLE_SIGN_IN_PERMISSION]: { label: text('permission.auth.users.disable-sign-in.label'), description: text('permission.auth.users.disable-sign-in.description') },
  [AUTH_USERS_DELETE_PERMISSION]: { label: text('permission.auth.users.delete.label'), description: text('permission.auth.users.delete.description') },
  [AUTH_USERS_VIEW_SESSIONS_PERMISSION]: { label: text('permission.auth.users.view-sessions.label'), description: text('permission.auth.users.view-sessions.description') },
  [AUTH_USERS_REVOKE_SESSIONS_PERMISSION]: { label: text('permission.auth.users.revoke-sessions.label'), description: text('permission.auth.users.revoke-sessions.description') },
  [AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION]: { label: text('permission.auth.service-accounts.view.label'), description: text('permission.auth.service-accounts.view.description') },
  [AUTH_SERVICE_ACCOUNTS_CREATE_PERMISSION]: { label: text('permission.auth.service-accounts.create.label'), description: text('permission.auth.service-accounts.create.description') },
  [AUTH_SERVICE_ACCOUNTS_EDIT_PERMISSION]: { label: text('permission.auth.service-accounts.edit.label'), description: text('permission.auth.service-accounts.edit.description') },
  [AUTH_SERVICE_ACCOUNTS_ASSIGN_ROLES_PERMISSION]: { label: text('permission.auth.service-accounts.assign-roles.label'), description: text('permission.auth.service-accounts.assign-roles.description') },
  [AUTH_SERVICE_ACCOUNTS_REVOKE_PERMISSION]: { label: text('permission.auth.service-accounts.revoke.label'), description: text('permission.auth.service-accounts.revoke.description') },
  [AUTH_SESSION_POLICY_MANAGE_PERMISSION]: { label: text('permission.auth.session-policy.manage.label'), description: text('permission.auth.session-policy.manage.description') },
  [CAMERA_VIEW_PERMISSION]: { label: text('permission.camera.view.label'), description: text('permission.camera.view.description') },
  [JOBS_DELETE_PERMISSION]: { label: text('permission.jobs.delete.label'), description: text('permission.jobs.delete.description') },
  [JOBS_VIEW_PERMISSION]: { label: text('permission.jobs.view.label'), description: text('permission.jobs.view.description') },
  [LIBRARY_DOWNLOAD_PERMISSION]: { label: text('permission.library.download.label'), description: text('permission.library.download.description') },
  [LIBRARY_MANAGE_PERMISSION]: { label: text('permission.library.manage.label'), description: text('permission.library.manage.description') },
  [LIBRARY_UPLOAD_PERMISSION]: { label: text('permission.library.upload.label'), description: text('permission.library.upload.description') },
  [LIBRARY_VIEW_PERMISSION]: { label: text('permission.library.view.label'), description: text('permission.library.view.description') },
  [PLUGINS_MANAGE_PERMISSION]: { label: text('permission.plugins.manage.label'), description: text('permission.plugins.manage.description') },
  [PRINTER_STORAGE_DOWNLOAD_PERMISSION]: { label: text('permission.printer-storage.download.label'), description: text('permission.printer-storage.download.description') },
  [PRINTER_STORAGE_VIEW_PERMISSION]: { label: text('permission.printer-storage.view.label'), description: text('permission.printer-storage.view.description') },
  [PRINTERS_CLEAR_PLATE_PERMISSION]: { label: text('permission.printers.clear-plate.label'), description: text('permission.printers.clear-plate.description') },
  [PRINTERS_CONTROL_PERMISSION]: { label: text('permission.printers.control.label'), description: text('permission.printers.control.description') },
  [PRINTERS_MANAGE_PERMISSION]: { label: text('permission.printers.manage.label'), description: text('permission.printers.manage.description') },
  [PRINTERS_VIEW_PERMISSION]: { label: text('permission.printers.view.label'), description: text('permission.printers.view.description') },
  [PRINTS_DISPATCH_PERMISSION]: { label: text('permission.prints.dispatch.label'), description: text('permission.prints.dispatch.description') },
  [SETTINGS_MANAGE_PERMISSION]: { label: text('permission.settings.manage.label'), description: text('permission.settings.manage.description') },
  [WORKSPACES_DISABLE_PERMISSION]: { label: text('permission.workspaces.disable.label'), description: text('permission.workspaces.disable.description') },
  [WORKSPACES_MANAGE_PERMISSION]: { label: text('permission.workspaces.manage.label'), description: text('permission.workspaces.manage.description') },
  [BILLING_MANAGE_PERMISSION]: { label: text('permission.billing.manage.label'), description: text('permission.billing.manage.description') },
  [BILLING_MANAGE_OWN_PERMISSION]: { label: text('permission.billing.manage-own.label'), description: text('permission.billing.manage-own.description') }
}

/**
 * The permission catalog the API sends, in display order. Its `label` and `description` are the
 * English text, kept for older clients; the web shows {@link PERMISSION_TEXT} in the reader's language.
 */
export const permissionDefinitions: PermissionDefinition[] = [
  ACCOUNTS_VIEW_PERMISSION,
  ACCOUNTS_CREATE_PERMISSION,
  ACCOUNTS_PEOPLE_MANAGE_PERMISSION,
  LICENSES_VIEW_PERMISSION,
  LICENSES_REVEAL_KEY_PERMISSION,
  LICENSES_ISSUE_PERMISSION,
  LICENSES_REVOKE_PERMISSION,
  AUTH_ACCESS_VIEW_PERMISSION,
  AUTH_BYPASS_SUPPORT_ACCESS_PERMISSION,
  AUTH_PROVIDERS_MANAGE_PERMISSION,
  AUTH_MANAGE_SUPPORT_ACCESS_PERMISSION,
  AUTH_PASSKEYS_VIEW_PERMISSION,
  AUTH_PASSKEYS_EDIT_PERMISSION,
  AUTH_PASSKEYS_REVOKE_PERMISSION,
  AUTH_ROLES_VIEW_PERMISSION,
  AUTH_ROLES_CREATE_PERMISSION,
  AUTH_ROLES_EDIT_PERMISSION,
  AUTH_ROLES_DELETE_PERMISSION,
  AUTH_ROLES_ASSIGN_PERMISSION,
  AUTH_USERS_VIEW_PERMISSION,
  AUTH_USERS_CREATE_PERMISSION,
  AUTH_USERS_EDIT_PERMISSION,
  AUTH_USERS_ASSIGN_ROLES_PERMISSION,
  AUTH_USERS_DISABLE_SIGN_IN_PERMISSION,
  AUTH_USERS_DELETE_PERMISSION,
  AUTH_USERS_VIEW_SESSIONS_PERMISSION,
  AUTH_USERS_REVOKE_SESSIONS_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_VIEW_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_CREATE_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_EDIT_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_ASSIGN_ROLES_PERMISSION,
  AUTH_SERVICE_ACCOUNTS_REVOKE_PERMISSION,
  AUTH_SESSION_POLICY_MANAGE_PERMISSION,
  CAMERA_VIEW_PERMISSION,
  JOBS_DELETE_PERMISSION,
  JOBS_VIEW_PERMISSION,
  LIBRARY_DOWNLOAD_PERMISSION,
  LIBRARY_MANAGE_PERMISSION,
  LIBRARY_UPLOAD_PERMISSION,
  LIBRARY_VIEW_PERMISSION,
  PLUGINS_MANAGE_PERMISSION,
  PRINTER_STORAGE_DOWNLOAD_PERMISSION,
  PRINTER_STORAGE_VIEW_PERMISSION,
  PRINTERS_CLEAR_PLATE_PERMISSION,
  PRINTERS_CONTROL_PERMISSION,
  PRINTERS_MANAGE_PERMISSION,
  PRINTERS_VIEW_PERMISSION,
  PRINTS_DISPATCH_PERMISSION,
  SETTINGS_MANAGE_PERMISSION,
  WORKSPACES_DISABLE_PERMISSION,
  WORKSPACES_MANAGE_PERMISSION,
  BILLING_MANAGE_PERMISSION,
  BILLING_MANAGE_OWN_PERMISSION
].map((key) => {
  const wording = PERMISSION_TEXT[key]
  if (!wording) throw new Error(`Permission ${key} has no catalog text`)
  return { key, label: renderText('en-US', wording.label), description: renderText('en-US', wording.description) }
})