/**
 * Dialog and overview-card components for the auth-access settings surfaces:
 * support-access action picker, user/role/service-account create and edit
 * dialogs, their delete confirmations, the one-time service-account token
 * reveal, and the management overview cards. Each component is presentational
 * and stateful only in the local-form sense; persistence and mutation wiring
 * live in `AuthAccessSection`. Permission editing reuses the tree/matrix logic
 * from `./permissionMatrix`.
 */
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormLabel,
  Input,
  ModalClose,
  Option,
  Select,
  Sheet,
  Stack,
  Textarea,
  Typography
} from '@mui/joy'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded'
import KeyboardArrowRightRoundedIcon from '@mui/icons-material/KeyboardArrowRightRounded'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import {
  type AuthBootstrap,
  type AuthGroup,
  type AuthServiceAccount,
  type AuthSessionListResponse,
  type AuthUser,
  type CreateManagedAuthUserRequest,
  type CreateAuthServiceAccountRequest,
  type CreateAuthGroupRequest,
  type OrganisationCandidateListResponse,
  type Permission,
  type UpdateAuthServiceAccountRequest,
  type UpdateAuthGroupRequest
} from '@printstream/shared'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../lib/apiClient'
import {
  orderGroupsForDisplay,
  type RevealedServiceAccountToken,
  samePermissions,
  sameIds,
  toggleCollapsedSection
} from './authAccessHelpers'
import {
  addPermissions,
  buildPermissionTree,
  type PermissionPromptAnchor,
  type PermissionPrerequisitePrompt,
  type PermissionSection,
  PermissionDependencyPopover,
  permissionSectionLabel,
  PermissionTreeNode,
  resolveDependentRemovals,
  resolveMissingPrerequisites
} from './permissionMatrix'
import { AuthSessionList } from './AuthSessionList'
import { BackAwareModal as Modal } from './BackAwareModal'
import { DialogSection } from './DialogSection'
import { StaticPluginSlot } from '../plugin/StaticPluginSlot'
import { webPluginRegistry } from '../plugin/registry'
import { ScrollableDialogBody, ScrollableModalDialog } from './ScrollableDialog'
import { useTr } from '../localization/i18n'

export function SupportAccessPermissionsDialog({
  open,
  supportAccessEnabled,
  permissionSections,
  selectedPermissions,
  changed,
  canManageSupportAccess,
  saving,
  error,
  onClose,
  onTogglePermission,
  onSave
}: {
  open: boolean
  supportAccessEnabled: boolean
  permissionSections: PermissionSection[]
  selectedPermissions: Permission[]
  changed: boolean
  canManageSupportAccess: boolean
  saving: boolean
  error: string | null
  onClose: () => void
  onTogglePermission: (permission: Permission, checked: boolean) => void
  onSave: () => void
}) {
  const { tr } = useTr()
  const selectedCount = selectedPermissions.length
  const [prerequisitePrompt, setPrerequisitePrompt] = useState<PermissionPrerequisitePrompt | null>(null)

  const allDefinitions = useMemo(
    () => permissionSections.flatMap((s) => s.permissions),
    [permissionSections]
  )
  const permissionLabelMap = useMemo(
    () => new Map(allDefinitions.map((d) => [d.key, d.label])),
    [allDefinitions]
  )
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set())

  function handleToggle(permission: Permission, checked: boolean, sectionKeys: Permission[], anchorEl: PermissionPromptAnchor | null) {
    if (checked) {
      const missing = resolveMissingPrerequisites(permission, selectedPermissions)
      const crossSectionMissing = missing.filter((entry) => !sectionKeys.includes(entry))
      if (crossSectionMissing.length > 0) {
        setPrerequisitePrompt({ action: 'add', anchorEl, permission, affectedPermissions: missing })
        return
      }
      if (missing.length > 0) {
        for (const entry of [permission, ...missing]) {
          onTogglePermission(entry, true)
        }
        return
      }
    } else {
      const dependentRemovals = resolveDependentRemovals(permission, selectedPermissions)
      if (dependentRemovals.length > 0) {
        setPrerequisitePrompt({ action: 'remove', anchorEl, permission, affectedPermissions: dependentRemovals })
        return
      }
    }
    onTogglePermission(permission, checked)
  }

  function confirmPrerequisites() {
    if (!prerequisitePrompt) return
    const { action, permission, affectedPermissions } = prerequisitePrompt
    onTogglePermission(permission, action === 'add')
    for (const entry of affectedPermissions) {
      onTogglePermission(entry, action === 'add')
    }
    setPrerequisitePrompt(null)
  }

  return (
    <Modal open={open} onClose={onClose}>
      <>
        <ScrollableModalDialog sx={{ width: 'min(880px, 100%)' }}>
          <ModalClose disabled={saving} />
          <DialogTitle>{tr('access.support.title')}</DialogTitle>
          <DialogContent>
            <Stack spacing={0.75}>
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('access.support.description')}
              </Typography>
              <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Chip size="sm" variant="soft" color={selectedCount > 0 ? 'primary' : 'neutral'}>
                  {tr('access.support.allowed-count', { count: selectedCount })}
                </Chip>
                {!canManageSupportAccess && (
                  <Chip size="sm" variant="soft" color="warning">
                    {tr('access.view-only')}
                  </Chip>
                )}
              </Stack>
            </Stack>
          </DialogContent>

          <ScrollableDialogBody>
            <Stack spacing={1.25}>
              {error && (
                <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
                  {error}
                </Alert>
              )}

              {!supportAccessEnabled && (
                <Alert color="warning" variant="soft" startDecorator={<WarningAmberRoundedIcon />}>
                  {tr('access.support.disabled-notice')}
                </Alert>
              )}

              {permissionSections.length === 0 ? (
                <Alert color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon />}>
                  {tr('access.support.none-available')}
                </Alert>
              ) : permissionSections.map((section) => {
                const isCollapsed = collapsedSections.has(section.id)
                const selectedInSection = section.permissions.filter((permission) => selectedPermissions.includes(permission.key)).length
                const tree = buildPermissionTree(section.permissions)
                const sectionKeys = section.permissions.map((d) => d.key)
                const allAssignable = new Set(section.permissions.map((d) => d.key))

                return (
                  <DialogSection
                    key={section.id}
                    title={permissionSectionLabel(section.id)}
                    description={tr('access.support.section-summary', { selected: selectedInSection, count: section.permissions.length })}
                  >
                    <Stack spacing={1.25}>
                      <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
                        <Button
                          size="sm"
                          variant="plain"
                          color="neutral"
                          onClick={() => setCollapsedSections((current) => toggleCollapsedSection(current, section.id))}
                          aria-label={isCollapsed ? tr('access.support.expand-section', { section: permissionSectionLabel(section.id) }) : tr('access.support.collapse-section', { section: permissionSectionLabel(section.id) })}
                          startDecorator={isCollapsed ? <KeyboardArrowRightRoundedIcon /> : <KeyboardArrowDownRoundedIcon />}
                          sx={{ px: 0, justifyContent: 'flex-start', minWidth: 0 }}
                        >
                          {isCollapsed ? tr('access.support.show-actions') : tr('access.support.hide-actions')}
                        </Button>
                      </Box>

                      {!isCollapsed && (
                        <Stack spacing={0.5}>
                          {tree.map((node) => (
                            <PermissionTreeNode
                              key={node.definition.key}
                              node={node}
                              depth={0}
                              selectedPermissions={selectedPermissions}
                              disabled={!canManageSupportAccess || saving}
                              assignablePermissionSet={allAssignable}
                              permissionLabelMap={permissionLabelMap}
                              sectionKeys={sectionKeys}
                              onToggle={(permission, checked, anchorEl) => handleToggle(permission, checked, sectionKeys, anchorEl)}
                            />
                          ))}
                        </Stack>
                      )}
                    </Stack>
                  </DialogSection>
                )
              })}
            </Stack>
          </ScrollableDialogBody>

          <DialogActions>
            <Button variant="plain" color="neutral" onClick={onClose} disabled={saving}>
              {tr('common.cancel')}
            </Button>
            <Button onClick={onSave} loading={saving} disabled={!canManageSupportAccess || !changed}>
              {tr('access.support.save')}
            </Button>
          </DialogActions>
        </ScrollableModalDialog>

        <PermissionDependencyPopover
          prompt={prerequisitePrompt}
          permissionLabelMap={permissionLabelMap}
          confirmLabel={prerequisitePrompt?.action === 'remove' ? tr('access.permissions.remove-all') : tr('access.permissions.grant-all')}
          onClose={() => setPrerequisitePrompt(null)}
          onConfirm={confirmPrerequisites}
        />
      </>
    </Modal>
  )
}

export function CreateAuthUserDialog({
  groups,
  canAssignUserRoles,
  error,
  saving,
  onClose,
  onCreate
}: {
  groups: AuthGroup[]
  canAssignUserRoles: boolean
  error: string | null
  saving: boolean
  onClose: () => void
  onCreate: (body: CreateManagedAuthUserRequest) => void
}) {
  const { tr } = useTr()
  // Fetched here rather than passed in: this is the only place that needs it,
  // and threading it through every caller of the dialog would make the picker a
  // concern of screens that do not have one.
  const candidatesQuery = useQuery({
    queryKey: ['auth-organisation-candidates'],
    queryFn: ({ signal }) => apiFetch<OrganisationCandidateListResponse>(
      '/api/auth/users/organisation-candidates',
      { signal }
    ),
    meta: { suppressGlobalErrorToast: true }
  })
  const candidates = candidatesQuery.data?.candidates ?? []
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([])

  const normalizedEmail = email.trim()
  const normalizedDisplayName = displayName.trim() ? displayName.trim() : null
  const sortedSelectedGroupIds = useMemo(
    () => [...selectedGroupIds].sort(),
    [selectedGroupIds]
  )
  const orderedGroups = useMemo(() => orderGroupsForDisplay(groups), [groups])

  function toggleGroup(groupId: string, checked: boolean) {
    setSelectedGroupIds((current) => {
      if (checked) {
        return current.includes(groupId) ? current : [...current, groupId]
      }
      return current.filter((entry) => entry !== groupId)
    })
  }

  function handleSubmit() {
    if (normalizedEmail.length === 0) return
    onCreate({
      email: normalizedEmail,
      displayName: normalizedDisplayName,
      groupIds: sortedSelectedGroupIds
    })
  }

  return (
    <Modal open onClose={() => !saving && onClose()}>
      <ScrollableModalDialog sx={{ width: 'min(720px, 100%)' }}>
        <ModalClose disabled={saving} />
        <DialogTitle>{tr('access.users.create-title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={0.75}>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('access.users.create-description')}
            </Typography>
          </Stack>
        </DialogContent>

        <ScrollableDialogBody>
          <Stack spacing={2}>
            <DialogSection title={tr('access.users.details')}>
              <Stack spacing={1.25}>
                {/*
                  People already in this organisation come first, because that
                  is the common case and picking one cannot typo into a stranger
, which is the mistake the email field invites. Absent
                  entirely when there is nobody to offer, so a workspace with no
                  organisation behind it sees exactly the form it always had.
                */}
                {candidates.length > 0 ? (
                  <FormControl>
                    <FormLabel>{tr('access.users.organisation-member')}</FormLabel>
                    <Select
                      value={email}
                      placeholder={tr('access.users.organisation-placeholder')}
                      disabled={saving}
                      onChange={(_event, value) => setEmail(value ?? '')}
                    >
                      {candidates.map((candidate) => (
                        <Option key={candidate.userId} value={candidate.email}>
                          {candidate.displayName ? `${candidate.displayName} (${candidate.email})` : candidate.email}
                        </Option>
                      ))}
                    </Select>
                  </FormControl>
                ) : null}

                <FormControl required>
                  <FormLabel>{candidates.length > 0 ? tr('access.users.or-email') : tr('access.users.email')}</FormLabel>
                  <Input
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={saving}
                    placeholder={tr('access.users.email-placeholder')}
                  />
                </FormControl>

                <FormControl>
                  <FormLabel>{tr('access.users.display-name')}</FormLabel>
                  <Input
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    disabled={saving}
                    placeholder={tr('access.users.optional')}
                  />
                </FormControl>
              </Stack>
            </DialogSection>

            {error && (
              <Alert color="danger" variant="soft">
                {error}
              </Alert>
            )}

            {groups.length === 0 ? (
              <Alert color="warning" variant="soft">
                {tr('access.users.no-roles-yet')}
              </Alert>
            ) : !canAssignUserRoles ? (
              <Alert color="neutral" variant="soft">
                {tr('access.users.assign-needs-permission')}
              </Alert>
            ) : (
              <DialogSection
                title={tr('access.users.initial-roles')}
                description={tr('access.users.initial-roles-description')}
                wrapInSheet={false}
              >
                <Sheet variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
                  <Stack spacing={1}>
                    {orderedGroups.map((group) => (
                      <Checkbox
                        key={group.id}
                        checked={sortedSelectedGroupIds.includes(group.id)}
                        disabled={saving || !group.canManage}
                        onChange={(event) => toggleGroup(group.id, event.target.checked)}
                        label={(
                          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                              <Typography level="title-sm">{group.name}</Typography>
                              {group.isSystem && <Chip size="sm" variant="soft" color="primary">{tr('access.roles.built-in')}</Chip>}
                              {!group.canManage && <Chip size="sm" variant="soft" color="warning">{tr('access.roles.higher-access')}</Chip>}
                            </Stack>
                            <Typography level="body-xs" textColor="text.tertiary">
                              {group.description?.trim() || tr('access.roles.no-description')}
                            </Typography>
                          </Stack>
                        )}
                        sx={{ alignItems: 'flex-start', '--Checkbox-gap': '0.75rem' }}
                      />
                    ))}
                  </Stack>
                </Sheet>
              </DialogSection>
            )}
          </Stack>
        </ScrollableDialogBody>

        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={saving}>
            {tr('common.cancel')}
          </Button>
          <Button onClick={handleSubmit} loading={saving} disabled={normalizedEmail.length === 0}>
            {tr('access.users.create')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function AuthGroupEditorDialog({
  group,
  creating,
  permissionSections,
  assignablePermissionSet,
  canEditRoleDetails,
  canAssignRolePermissions,
  error,
  saving,
  onClose,
  onCreate,
  onUpdate
}: {
  group: AuthGroup | null
  creating: boolean
  permissionSections: PermissionSection[]
  assignablePermissionSet: ReadonlySet<Permission>
  canEditRoleDetails: boolean
  canAssignRolePermissions: boolean
  error: string | null
  saving: boolean
  onClose: () => void
  onCreate: (body: CreateAuthGroupRequest) => void
  onUpdate: (groupId: string, body: UpdateAuthGroupRequest) => void
}) {
  const { tr } = useTr()
  const permissionDefinitions = permissionSections.flatMap((section) => section.permissions)
  const permissionOrder = useMemo(
    () => new Map(permissionDefinitions.map((definition, index) => [definition.key, index] as const)),
    [permissionDefinitions]
  )
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [permissions, setPermissions] = useState<Permission[]>([])
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set())
  const [prerequisitePrompt, setPrerequisitePrompt] = useState<PermissionPrerequisitePrompt | null>(null)
  useEffect(() => {
    if (creating) {
      setName('')
      setDescription('')
      setPermissions([])
      return
    }

    if (!group) return
    setName(group.name)
    setDescription(group.description ?? '')
    setPermissions(group.permissions)
  }, [creating, group])

  const canEditMetadata = creating ? canEditRoleDetails : Boolean(group?.isEditable) && group?.canManage && canEditRoleDetails
  const canEditPermissions = creating
    ? canAssignRolePermissions
    : Boolean(group?.isEditable) && group?.canManage && canAssignRolePermissions
  const isEditable = canEditMetadata || canEditPermissions
  const normalizedName = name.trim()
  const normalizedDescription = description.trim() ? description.trim() : null
  const sortedPermissions = useMemo(
    () => [...permissions].sort((left, right) => (permissionOrder.get(left) ?? 0) - (permissionOrder.get(right) ?? 0)),
    [permissionOrder, permissions]
  )
  const hasChanges = creating
    ? normalizedName.length > 0 || normalizedDescription != null || sortedPermissions.length > 0
    : Boolean(
      group
      && (
        normalizedName !== group.name
        || normalizedDescription !== group.description
        || !samePermissions(sortedPermissions, group.permissions)
      )
    )

  const permissionLabelMap = useMemo(
    () => new Map(permissionDefinitions.map((definition) => [definition.key, definition.label])),
    [permissionDefinitions]
  )

  function togglePermission(permission: Permission, checked: boolean, sectionKeys: Permission[], anchorEl: PermissionPromptAnchor | null) {
    if (checked) {
      const missing = resolveMissingPrerequisites(permission, permissions)
      const crossSectionMissing = missing.filter((entry) => !sectionKeys.includes(entry))
      if (crossSectionMissing.length > 0) {
        setPrerequisitePrompt({ action: 'add', anchorEl, permission, affectedPermissions: missing })
        return
      }
      setPermissions((current) => addPermissions(current, [permission, ...missing]))
    } else {
      const dependentRemovals = resolveDependentRemovals(permission, permissions)
      if (dependentRemovals.length > 0) {
        setPrerequisitePrompt({ action: 'remove', anchorEl, permission, affectedPermissions: dependentRemovals })
        return
      }
      setPermissions((current) => current.filter((entry) => entry !== permission))
    }
  }

  function confirmPrerequisites() {
    if (!prerequisitePrompt) return
    const { action, permission, affectedPermissions } = prerequisitePrompt
    setPermissions((current) => {
      if (action === 'add') {
        return addPermissions(current, [permission, ...affectedPermissions])
      }
      const removals = new Set<Permission>([permission, ...affectedPermissions])
      return current.filter((entry) => !removals.has(entry))
    })
    setPrerequisitePrompt(null)
  }

  function handleSubmit() {
    if (!isEditable || normalizedName.length === 0) return
    if (creating) {
      onCreate({
        name: normalizedName,
        description: normalizedDescription,
        permissions: sortedPermissions
      })
      return
    }
    if (!group) return
    const body: UpdateAuthGroupRequest = {}
    if (canEditMetadata) {
      body.name = normalizedName
      body.description = normalizedDescription
    }
    if (canEditPermissions) {
      body.permissions = sortedPermissions
    }
    onUpdate(group.id, body)
  }

  return (
    <Modal open onClose={() => !saving && onClose()}>
      <>
        <ScrollableModalDialog sx={{ width: 'min(880px, 100%)' }}>
          <ModalClose disabled={saving} />
          <DialogTitle>
            {creating
              ? tr('access.roles.create-title')
              : isEditable
                ? tr('access.roles.edit-title', { name: group?.name ?? tr('access.roles.fallback-name') })
                : tr('access.roles.view-title', { name: group?.name ?? tr('access.roles.fallback-name') })}
          </DialogTitle>
          <DialogContent>
            <Stack spacing={1}>
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('access.roles.editor-description')}
              </Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Chip size="sm" variant="soft" color="primary">
                  {tr('access.roles.selected-count', { selected: sortedPermissions.length, total: permissionDefinitions.length })}
                </Chip>
                {group?.isSystem && <Chip size="sm" variant="soft" color="primary">{tr('access.roles.built-in')}</Chip>}
                {!isEditable && <Chip size="sm" variant="soft" color="warning">{tr('access.roles.read-only')}</Chip>}
              </Stack>
              {!isEditable && (
                <Alert color="warning" variant="soft">
                  {group?.canManage === false
                    ? tr('access.roles.higher-than-yours')
                    : tr('access.roles.built-in-fixed')}
                </Alert>
              )}
            </Stack>
          </DialogContent>

          <ScrollableDialogBody>
            <Stack spacing={2}>
              <DialogSection title={tr('access.roles.details')}>
                <Stack spacing={1.25}>
                  <FormControl required>
                    <FormLabel>{tr('access.roles.name')}</FormLabel>
                    <Input value={name} onChange={(event) => setName(event.target.value)} disabled={!canEditMetadata || saving} />
                  </FormControl>

                  <FormControl>
                    <FormLabel>{tr('access.roles.description')}</FormLabel>
                    <Textarea
                      minRows={3}
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      disabled={!canEditMetadata || saving}
                      placeholder={tr('access.roles.description-placeholder')}
                    />
                  </FormControl>
                </Stack>
              </DialogSection>

              {error && (
                <Alert color="danger" variant="soft">
                  {error}
                </Alert>
              )}

              <DialogSection
                title={tr('access.roles.permissions')}
                description={tr('access.roles.permissions-description')}
                wrapInSheet={false}
              >
                <Stack spacing={1.5}>
                  {permissionSections.map((section) => {
                                      const isCollapsed = collapsedSections.has(section.id)
                    const selectedCount = section.permissions.filter((definition) => sortedPermissions.includes(definition.key)).length
                    const tree = buildPermissionTree(section.permissions)
                    const sectionKeys = section.permissions.map((definition) => definition.key)
                    return (
                      <Sheet key={section.id} variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
                        <Stack spacing={1.25}>
                          <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center" useFlexGap>
                            <Button
                              size="sm"
                              variant="plain"
                              color="neutral"
                              onClick={() => setCollapsedSections((current) => toggleCollapsedSection(current, section.id))}
                              aria-label={isCollapsed ? tr('access.roles.expand-section', { section: permissionSectionLabel(section.id) }) : tr('access.roles.collapse-section', { section: permissionSectionLabel(section.id) })}
                              startDecorator={isCollapsed ? <KeyboardArrowRightRoundedIcon /> : <KeyboardArrowDownRoundedIcon />}
                              sx={{ px: 0, justifyContent: 'flex-start', minWidth: 0 }}
                            >
                              <Box sx={{ minWidth: 0, textAlign: 'left' }}>
                                <Typography level="title-sm">{permissionSectionLabel(section.id)}</Typography>
                                <Typography level="body-xs" textColor="text.tertiary">
                                  {tr('access.roles.granted-count', { selected: selectedCount, total: section.permissions.length })}
                                </Typography>
                              </Box>
                            </Button>
                            <Chip size="sm" variant="outlined" color="neutral">
                              {selectedCount}/{section.permissions.length}
                            </Chip>
                          </Stack>

                          {!isCollapsed && (
                            <Stack spacing={0.5}>
                              {tree.map((node) => (
                                <PermissionTreeNode
                                  key={node.definition.key}
                                  node={node}
                                  depth={0}
                                  selectedPermissions={sortedPermissions}
                                  disabled={!canEditPermissions || saving}
                                  assignablePermissionSet={assignablePermissionSet}
                                  permissionLabelMap={permissionLabelMap}
                                  sectionKeys={sectionKeys}
                                  onToggle={(permission, checked, anchorEl) => togglePermission(permission, checked, sectionKeys, anchorEl)}
                                />
                              ))}
                            </Stack>
                          )}
                        </Stack>
                      </Sheet>
                    )
                  })}
                </Stack>
              </DialogSection>
            </Stack>
          </ScrollableDialogBody>

          <DialogActions>
            <Button variant="plain" color="neutral" onClick={onClose} disabled={saving}>
              {isEditable ? tr('common.cancel') : tr('common.close')}
            </Button>
            {isEditable && (
              <Button onClick={handleSubmit} loading={saving} disabled={normalizedName.length === 0 || !hasChanges}>
                {creating ? tr('access.roles.create') : tr('common.save-changes')}
              </Button>
            )}
          </DialogActions>
        </ScrollableModalDialog>

        <PermissionDependencyPopover
          prompt={prerequisitePrompt}
          permissionLabelMap={permissionLabelMap}
          confirmLabel={prerequisitePrompt?.action === 'remove' ? tr('access.permissions.remove-all') : tr('access.permissions.grant-all')}
          onClose={() => setPrerequisitePrompt(null)}
          onConfirm={confirmPrerequisites}
        />
      </>
    </Modal>
  )
}

export function DeleteAuthGroupDialog({
  group,
  error,
  deleting,
  onClose,
  onConfirm
}: {
  group: AuthGroup
  error: string | null
  deleting: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const { tr } = useTr()
  return (
    <Modal open onClose={() => !deleting && onClose()}>
      <ScrollableModalDialog sx={{ width: 'min(520px, 100%)' }}>
        <ModalClose disabled={deleting} />
        <DialogTitle>{tr('access.roles.delete-title', { name: group.name })}</DialogTitle>
        <DialogContent>
          <Stack spacing={1}>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('access.roles.delete-description')}
            </Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Chip size="sm" variant="soft" color="neutral">{tr('access.count.users', { count: group.userCount })}</Chip>
              <Chip size="sm" variant="soft" color="neutral">{tr('access.count.service-accounts', { count: group.serviceAccountCount })}</Chip>
            </Stack>
            {error && (
              <Alert color="danger" variant="soft">
                {error}
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={deleting}>
            {tr('common.cancel')}
          </Button>
          <Button color="danger" onClick={onConfirm} loading={deleting}>
            {tr('access.roles.delete')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function AuthUserManagementDialog({
  user,
  authProviders,
  groups,
  canDisableUserSignIn,
  canDeleteUsers,
  canAssignUserRoles,
  canViewRoles,
  canViewUserSessions,
  canRevokeUserSessions,
  canSendUserInvites,
  canViewUserPasskeys,
  canEditUserPasskeys,
  canRevokeUserPasskeys,
  canEditUsers = false,
  isOnlyEnabledAdmin,
  sessions,
  sessionsLoading,
  sessionsError,
  accessError,
  lifecycleError,
  deleteError,
  savingAccess,
  mutatingLifecycle,
  revokingSessionId,
  onClose,
  onSubmit,
  onToggleLoginDisabled,
  onRevokeSession,
  onDeleteRequest
}: {
  user: AuthUser
  authProviders: AuthBootstrap['providers']
  groups: AuthGroup[]
  canDisableUserSignIn: boolean
  canDeleteUsers: boolean
  canAssignUserRoles: boolean
  canViewRoles: boolean
  canViewUserSessions: boolean
  canRevokeUserSessions: boolean
  canSendUserInvites: boolean
  canViewUserPasskeys: boolean
  canEditUserPasskeys: boolean
  canRevokeUserPasskeys: boolean
  canEditUsers?: boolean
  isOnlyEnabledAdmin: boolean
  sessions: AuthSessionListResponse['sessions']
  sessionsLoading: boolean
  sessionsError: string | null
  accessError: string | null
  lifecycleError: string | null
  deleteError: string | null
  savingAccess: boolean
  mutatingLifecycle: boolean
  revokingSessionId: string | null
  onClose: () => void
  onSubmit: (groupIds: string[]) => void
  onToggleLoginDisabled: (loginDisabled: boolean) => void
  onRevokeSession: (sessionId: string) => void
  onDeleteRequest: () => void
}) {
  const { tr } = useTr()
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([])

  useEffect(() => {
    setSelectedGroupIds(user.groups.map((group) => group.id))
  }, [user])

  const sortedSelectedGroupIds = useMemo(
    () => [...selectedGroupIds].sort(),
    [selectedGroupIds]
  )
  const originalGroupIds = useMemo(
    () => [...user.groups.map((group) => group.id)].sort(),
    [user.groups]
  )
  const hasAccessChanges = !sameIds(sortedSelectedGroupIds, originalGroupIds)
  const localAuthManaged = authProviders.some(
    (provider) => provider.id === 'auth-local' && provider.enabled && provider.capabilities.adminUserCredentials
  )
  const orderedGroups = useMemo(() => orderGroupsForDisplay(groups), [groups])
  const hasLifecyclePlugin = webPluginRegistry.slots('auth.userManagement.lifecycle').length > 0
  const canManageLifecycle = canDisableUserSignIn || canDeleteUsers || canSendUserInvites
  const canReviewOrAssignRoles = canViewRoles || canAssignUserRoles
  const canReviewSessions = canViewUserSessions
  const canManagePasskeys = canViewUserPasskeys || canEditUserPasskeys || canRevokeUserPasskeys
  // Provider credential slots also cover non-passkey credentials (e.g. the
  // password provider's set/reset), which are gated on user-edit rather than
  // passkey permissions.
  const canManageCredentials = canManagePasskeys || canEditUsers

  const disableSignInAction = canDisableUserSignIn
    ? (
      <Button
        size="sm"
        variant="soft"
        color={user.loginDisabled ? 'success' : 'warning'}
        disabled={mutatingLifecycle || (isOnlyEnabledAdmin && !user.loginDisabled)}
        onClick={() => onToggleLoginDisabled(!user.loginDisabled)}
      >
        {user.loginDisabled ? tr('access.users.reenable-sign-in') : tr('access.users.disable-sign-in')}
      </Button>
    )
    : null

  function toggleGroup(groupId: string, checked: boolean) {
    setSelectedGroupIds((current) => {
      if (checked) {
        return current.includes(groupId) ? current : [...current, groupId]
      }
      return current.filter((entry) => entry !== groupId)
    })
  }

  return (
    <Modal open onClose={() => !savingAccess && !mutatingLifecycle && onClose()}>
      <ScrollableModalDialog sx={{ width: 'min(720px, 100%)' }}>
        <ModalClose disabled={savingAccess || mutatingLifecycle} />
        <DialogTitle>{tr('access.users.manage-title', { name: user.displayName?.trim() || user.email })}</DialogTitle>
        <DialogContent>
          <Stack spacing={0.75}>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('access.users.manage-description')}
            </Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Chip size="sm" variant="soft" color={user.loginDisabled ? 'warning' : 'success'}>
                {user.loginDisabled ? tr('access.users.sign-in-disabled') : tr('access.users.sign-in-enabled')}
              </Chip>
              <Chip size="sm" variant="soft" color="neutral">
                {tr('access.users.roles-selected', { count: sortedSelectedGroupIds.length })}
              </Chip>
              {localAuthManaged && (
                <Chip size="sm" variant="soft" color="neutral">
                  {tr('access.users.passkey-count', { count: user.passkeyCount })}
                </Chip>
              )}
            </Stack>
          </Stack>
        </DialogContent>

        <ScrollableDialogBody>
          <Stack spacing={2}>
            {accessError && (
              <Alert color="danger" variant="soft">
                {accessError}
              </Alert>
            )}

            {lifecycleError && (
              <Alert color="danger" variant="soft">
                {lifecycleError}
              </Alert>
            )}

            {deleteError && (
              <Alert color="danger" variant="soft">
                {deleteError}
              </Alert>
            )}

            {canManageLifecycle && (
              <DialogSection
                title={tr('access.users.lifecycle')}
                description={tr('access.users.lifecycle-description')}
                wrapInSheet={false}
              >
                <Sheet variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
                  <Stack spacing={1.25}>
                    {isOnlyEnabledAdmin && (
                      <Alert color="warning" variant="soft">
                        {tr('access.users.only-admin')}
                      </Alert>
                    )}
                    <StaticPluginSlot
                      name="auth.userManagement.lifecycle"
                      context={{
                        user,
                        authProviders,
                        mutatingLifecycle,
                        canSendUserInvites,
                        extraActions: disableSignInAction
                      }}
                    />
                    {!hasLifecyclePlugin && (
                      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                        {disableSignInAction}
                      </Stack>
                    )}
                  </Stack>
                </Sheet>
              </DialogSection>
            )}

            {canReviewOrAssignRoles && (groups.length === 0 ? (
              <Alert color="warning" variant="soft">
                {tr('access.users.create-role-first')}
              </Alert>
            ) : (
              <DialogSection
                title={tr('access.users.role-assignments')}
                description={tr('access.users.role-assignments-description')}
                wrapInSheet={false}
              >
                <Sheet variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
                  <Stack spacing={1}>
                    {orderedGroups.map((group) => (
                      <Checkbox
                        key={group.id}
                        checked={sortedSelectedGroupIds.includes(group.id)}
                        disabled={!canAssignUserRoles || savingAccess || !group.canManage || (isOnlyEnabledAdmin && group.key === 'admin' && sortedSelectedGroupIds.includes(group.id))}
                        onChange={(event) => toggleGroup(group.id, event.target.checked)}
                        label={(
                          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                              <Typography level="title-sm">{group.name}</Typography>
                              {group.isSystem && <Chip size="sm" variant="soft" color="primary">{tr('access.roles.built-in')}</Chip>}
                              {!group.canManage && <Chip size="sm" variant="soft" color="warning">{tr('access.roles.higher-access')}</Chip>}
                            </Stack>
                            <Typography level="body-xs" textColor="text.tertiary">
                              {group.description?.trim() || tr('access.roles.no-description')}
                            </Typography>
                          </Stack>
                        )}
                        sx={{ alignItems: 'flex-start', '--Checkbox-gap': '0.75rem' }}
                      />
                    ))}
                  </Stack>
                </Sheet>
              </DialogSection>
            ))}

            {canManageCredentials && (
              <StaticPluginSlot
                name="auth.userManagement.credentials"
                context={{
                  user,
                  authProviders,
                  mutatingLifecycle,
                  canViewUserPasskeys,
                  canEditUserPasskeys,
                  canRevokeUserPasskeys,
                  canEditUser: canEditUsers
                }}
              />
            )}

            {canReviewSessions && (
              <DialogSection
                title={tr('access.users.sessions')}
                description={tr('access.users.sessions-description')}
                wrapInSheet={false}
              >
                <Sheet variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
                  <Stack spacing={1}>
                    {sessionsError && (
                      <Alert color="danger" variant="soft">
                        {sessionsError}
                      </Alert>
                    )}

                    {sessionsLoading ? (
                      <Typography level="body-sm" textColor="text.tertiary">
                        {tr('access.users.loading-sessions')}
                      </Typography>
                    ) : (
                      <AuthSessionList
                        sessions={sessions}
                        emptyMessage={tr('access.users.no-sessions')}
                        revokingSessionId={revokingSessionId}
                        onRevoke={canRevokeUserSessions ? onRevokeSession : undefined}
                        actionsDisabled={mutatingLifecycle || !canRevokeUserSessions}
                        cardVariant="outlined"
                      />
                    )}
                  </Stack>
                </Sheet>
              </DialogSection>
            )}
          </Stack>
        </ScrollableDialogBody>

        <DialogActions sx={{ justifyContent: 'space-between' }}>
          {canDeleteUsers ? (
            <Button
              variant="plain"
              color="danger"
              onClick={onDeleteRequest}
              disabled={mutatingLifecycle || savingAccess || isOnlyEnabledAdmin}
            >
              {tr('access.users.delete')}
            </Button>
          ) : <span />}
          <Stack direction="row" spacing={1}>
            <Button variant="plain" color="neutral" onClick={onClose} disabled={savingAccess || mutatingLifecycle}>
              {tr('common.cancel')}
            </Button>
            {canAssignUserRoles && (
              <Button onClick={() => onSubmit(sortedSelectedGroupIds)} loading={savingAccess} disabled={!hasAccessChanges || mutatingLifecycle}>
                {tr('access.users.save-access')}
              </Button>
            )}
          </Stack>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function DeleteAuthUserDialog({
  user,
  keepsAccount,
  error,
  deleting,
  onClose,
  onConfirm
}: {
  user: AuthUser
  /** On the hosted service the account is shared, so only its access here is removed. */
  keepsAccount: boolean
  error: string | null
  deleting: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const { tr } = useTr()
  return (
    <Modal open onClose={() => !deleting && onClose()}>
      <ScrollableModalDialog sx={{ width: 'min(520px, 100%)' }}>
        <ModalClose disabled={deleting} />
        <DialogTitle>{tr('access.users.delete-title', { name: user.displayName?.trim() || user.email })}</DialogTitle>
        <DialogContent>
          <Stack spacing={1}>
            <Typography level="body-sm" textColor="text.tertiary">
              {keepsAccount ? tr('access.users.remove-description') : tr('access.users.delete-description')}
            </Typography>
            {error && (
              <Alert color="danger" variant="soft">
                {error}
              </Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={deleting}>
            {tr('common.cancel')}
          </Button>
          <Button color="danger" onClick={onConfirm} loading={deleting}>
            {tr('access.users.delete')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function AuthServiceAccountEditorDialog({
  serviceAccount,
  groups,
  creating,
  canEditServiceAccountName,
  canAssignServiceAccountRoles,
  error,
  saving,
  onClose,
  onCreate,
  onUpdate
}: {
  serviceAccount: AuthServiceAccount | null
  groups: AuthGroup[]
  creating: boolean
  canEditServiceAccountName: boolean
  canAssignServiceAccountRoles: boolean
  error: string | null
  saving: boolean
  onClose: () => void
  onCreate: (body: CreateAuthServiceAccountRequest) => void
  onUpdate: (serviceAccountId: string, body: UpdateAuthServiceAccountRequest) => void
}) {
  const { tr } = useTr()
  const [name, setName] = useState('')
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([])

  useEffect(() => {
    if (creating) {
      setName('')
      setSelectedGroupIds([])
      return
    }

    if (!serviceAccount) return
    setName(serviceAccount.name)
    setSelectedGroupIds(serviceAccount.groups.map((group) => group.id))
  }, [creating, serviceAccount])

  const normalizedName = name.trim()
  const sortedSelectedGroupIds = useMemo(
    () => [...selectedGroupIds].sort(),
    [selectedGroupIds]
  )
  const orderedGroups = useMemo(() => orderGroupsForDisplay(groups), [groups])
  const originalGroupIds = useMemo(
    () => [...(serviceAccount?.groups.map((group) => group.id) ?? [])].sort(),
    [serviceAccount?.groups]
  )
  const canEditName = creating ? canEditServiceAccountName : canEditServiceAccountName && Boolean(serviceAccount?.canManage)
  const canAssignRoles = creating ? canAssignServiceAccountRoles : canAssignServiceAccountRoles && Boolean(serviceAccount?.canManage)
  const isEditable = canEditName || canAssignRoles
  const hasChanges = creating
    ? normalizedName.length > 0 || sortedSelectedGroupIds.length > 0
    : Boolean(
      serviceAccount
      && (
        normalizedName !== serviceAccount.name
        || !sameIds(sortedSelectedGroupIds, originalGroupIds)
      )
    )

  function toggleGroup(groupId: string, checked: boolean) {
    setSelectedGroupIds((current) => {
      if (checked) {
        return current.includes(groupId) ? current : [...current, groupId]
      }
      return current.filter((entry) => entry !== groupId)
    })
  }

  function handleSubmit() {
    if (!isEditable || normalizedName.length === 0) return
    if (creating) {
      onCreate({
        name: normalizedName,
        groupIds: sortedSelectedGroupIds
      })
      return
    }
    if (!serviceAccount) return
    onUpdate(serviceAccount.id, {
      ...(canEditName ? { name: normalizedName } : {}),
      ...(canAssignRoles ? { groupIds: sortedSelectedGroupIds } : {})
    })
  }

  return (
    <Modal open onClose={() => !saving && onClose()}>
      <ScrollableModalDialog sx={{ width: 'min(720px, 100%)' }}>
        <ModalClose disabled={saving} />
        <DialogTitle>
          {creating
            ? tr('access.service-accounts.create-title')
            : tr('access.service-accounts.edit-title', { name: serviceAccount?.name ?? tr('access.service-accounts.fallback-name') })}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={0.75}>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('access.service-accounts.description')}
            </Typography>
            {!creating && serviceAccount?.canManage === false && (
              <Alert color="warning" variant="soft">
                {tr('access.service-accounts.higher-than-yours')}
              </Alert>
            )}
            {serviceAccount?.revokedAt && (
              <Alert color="warning" variant="soft">
                {tr('access.service-accounts.revoked-notice')}
              </Alert>
            )}
          </Stack>
        </DialogContent>

        <ScrollableDialogBody>
          <Stack spacing={2}>
            <DialogSection title={tr('access.service-accounts.details')}>
              <FormControl required>
                <FormLabel>{tr('access.service-accounts.name')}</FormLabel>
                <Input value={name} onChange={(event) => setName(event.target.value)} disabled={!canEditName || saving} placeholder={tr('access.service-accounts.name-placeholder')} />
              </FormControl>
            </DialogSection>

            {error && (
              <Alert color="danger" variant="soft">
                {error}
              </Alert>
            )}

            {groups.length === 0 ? (
              <Alert color="warning" variant="soft">
                {tr('access.service-accounts.create-role-first')}
              </Alert>
            ) : (
              <DialogSection
                title={tr('access.users.role-assignments')}
                description={tr('access.service-accounts.role-assignments-description')}
                wrapInSheet={false}
              >
                <Sheet variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
                  <Stack spacing={1}>
                    {orderedGroups.map((group) => (
                      <Checkbox
                        key={group.id}
                        checked={sortedSelectedGroupIds.includes(group.id)}
                        disabled={!canAssignRoles || saving || !group.canManage}
                        onChange={(event) => toggleGroup(group.id, event.target.checked)}
                        label={(
                          <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                              <Typography level="title-sm">{group.name}</Typography>
                              {group.isSystem && <Chip size="sm" variant="soft" color="primary">{tr('access.roles.built-in')}</Chip>}
                              {!group.canManage && <Chip size="sm" variant="soft" color="warning">{tr('access.roles.higher-access')}</Chip>}
                            </Stack>
                            <Typography level="body-xs" textColor="text.tertiary">
                              {group.description?.trim() || tr('access.roles.no-description')}
                            </Typography>
                          </Stack>
                        )}
                        sx={{ alignItems: 'flex-start', '--Checkbox-gap': '0.75rem' }}
                      />
                    ))}
                  </Stack>
                </Sheet>
              </DialogSection>
            )}
          </Stack>
        </ScrollableDialogBody>

        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={saving}>
            {isEditable ? tr('common.cancel') : tr('common.close')}
          </Button>
          {isEditable && (
            <Button onClick={handleSubmit} loading={saving} disabled={normalizedName.length === 0 || !hasChanges}>
              {creating ? tr('access.service-accounts.create') : tr('common.save-changes')}
            </Button>
          )}
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function CreatedServiceAccountTokenDialog({
  revealedToken,
  onClose
}: {
  revealedToken: RevealedServiceAccountToken
  onClose: () => void
}) {
  const { tr } = useTr()
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(revealedToken.token)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Modal open onClose={onClose}>
      <ScrollableModalDialog sx={{ width: 'min(680px, 100%)' }}>
        <ModalClose />
        <DialogTitle>{tr('access.service-accounts.token-title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={1}>
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('access.service-accounts.token-description')}
            </Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Chip size="sm" variant="soft" color="primary">{revealedToken.name}</Chip>
              <Chip size="sm" variant="soft" color="neutral">{revealedToken.tokenPrefix}</Chip>
            </Stack>
          </Stack>
        </DialogContent>

        <ScrollableDialogBody>
          <Stack spacing={1.5}>
            <FormControl>
              <FormLabel>{tr('access.service-accounts.token')}</FormLabel>
              <Textarea minRows={3} value={revealedToken.token} readOnly />
            </FormControl>
            {copied && (
              <Alert color="success" variant="soft">
                {tr('access.service-accounts.token-copied')}
              </Alert>
            )}
          </Stack>
        </ScrollableDialogBody>

        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose}>
            {tr('common.close')}
          </Button>
          <Button onClick={() => void handleCopy()}>
            {tr('access.service-accounts.copy-token')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </Modal>
  )
}

export function AuthManagementOverviewCards({
  userCount,
  roleCount,
  permissionCount,
  onOpenUsers,
  onOpenRoles
}: {
  userCount: number
  roleCount: number
  permissionCount: number
  onOpenUsers?: () => void
  onOpenRoles?: () => void
}) {
  const { tr } = useTr()
  return (
    <Stack spacing={1.25}>
      <Box>
        <Typography level="title-md">{tr('access.overview.title')}</Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {tr('access.overview.description')}
        </Typography>
      </Box>

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.25}>
        <Card variant="outlined" sx={{ flex: 1 }}>
          <CardContent>
            <Stack spacing={1.25}>
              <Box>
                <Typography level="title-sm">{tr('access.overview.users')}</Typography>
              </Box>
              <Chip size="sm" variant="soft" color="neutral" sx={{ alignSelf: 'flex-start' }}>
                {tr('access.count.users', { count: userCount })}
              </Chip>
              <Button size="sm" variant="soft" color="primary" onClick={onOpenUsers} disabled={!onOpenUsers}>
                {tr('access.overview.open-users')}
              </Button>
            </Stack>
          </CardContent>
        </Card>

        <Card variant="outlined" sx={{ flex: 1 }}>
          <CardContent>
            <Stack spacing={1.25}>
              <Box>
                <Typography level="title-sm">{tr('access.overview.roles')}</Typography>
              </Box>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Chip size="sm" variant="soft" color="primary">
                  {tr('access.count.roles', { count: roleCount })}
                </Chip>
                <Chip size="sm" variant="soft" color="neutral">
                  {tr('access.count.permissions', { count: permissionCount })}
                </Chip>
              </Stack>
              <Button size="sm" variant="soft" color="primary" onClick={onOpenRoles} disabled={!onOpenRoles}>
                {tr('access.overview.open-roles')}
              </Button>
            </Stack>
          </CardContent>
        </Card>
      </Stack>
    </Stack>
  )
}
