import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { Alert, Button, FormControl, FormHelperText, FormLabel, Input, Sheet, Stack } from '@mui/joy'
import {
  type AuthBootstrap,
  type AuthUser,
  extractErrorMessage,
  PASSWORD_MIN_LENGTH
} from '@printstream/shared'
import { useMutation } from '@tanstack/react-query'
import React, { useState } from 'react'
import { FieldHelperText } from '../../components/HelperText'
import { apiFetch } from '../../lib/apiClient'
import { DialogSection } from '../../components/DialogSection'
import { useTr } from '../../localization/i18n'

/** Admin set/reset/remove of a managed user's password (the OSS provider). */
export function AuthPasswordUserCredentialsSection({
  user,
  authProviders = [],
  mutatingLifecycle = false,
  canEditUser = false
}: {
  user?: AuthUser
  authProviders?: AuthBootstrap['providers']
  mutatingLifecycle?: boolean
  canEditUser?: boolean
}) {
  const { tr } = useTr()
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')

  const passwordManaged = authProviders.some(
    (provider) => provider.id === 'auth-password' && provider.enabled && provider.capabilities.adminUserCredentials
  )

  const setPasswordMutation = useMutation({
    mutationFn: (input: { userId: string; password: string }) =>
      apiFetch<void>(`/api/plugins/auth-password/users/${input.userId}/password`, {
        method: 'POST',
        body: { password: input.password }
      }),
    onSuccess: () => {
      setPassword('')
      setConfirmPassword('')
    }
  })
  const removePasswordMutation = useMutation({
    mutationFn: (userId: string) =>
      apiFetch<void>(`/api/plugins/auth-password/users/${userId}/password`, {
        method: 'DELETE'
      })
  })

  if (!user || !passwordManaged || !canEditUser) {
    return null
  }

  const passwordsMatch = password === confirmPassword
  const passwordLongEnough = password.length >= PASSWORD_MIN_LENGTH
  const canSubmit = passwordLongEnough && passwordsMatch && !setPasswordMutation.isPending && !mutatingLifecycle
  const error = setPasswordMutation.error
    ? extractErrorMessage(setPasswordMutation.error)
    : removePasswordMutation.error
      ? extractErrorMessage(removePasswordMutation.error)
      : null

  return (
    <DialogSection
      title={tr('auth.password')}
      description={tr('auth-password.user.description')}
      wrapInSheet={false}
    >
      <Sheet variant="soft" sx={{ p: 1.5, borderRadius: 'lg' }}>
        <Stack
          component="form"
          spacing={1.25}
          onSubmit={(event) => {
            event.preventDefault()
            if (canSubmit) setPasswordMutation.mutate({ userId: user.id, password })
          }}
        >
          {error && (
            <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />}>
              {error}
            </Alert>
          )}

          {setPasswordMutation.isSuccess && (
            <Alert color="success" variant="soft" startDecorator={<CheckCircleOutlineRoundedIcon />}>
              {tr('auth-password.user.set-done')}
            </Alert>
          )}

          {removePasswordMutation.isSuccess && (
            <Alert color="success" variant="soft" startDecorator={<CheckCircleOutlineRoundedIcon />}>
              {tr('auth-password.user.removed')}
            </Alert>
          )}

          <FormControl required error={password.length > 0 && !passwordLongEnough}>
            <FormLabel>{tr('auth.new-password')}</FormLabel>
            <Input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <FieldHelperText>{tr('auth.password-min-length', { count: PASSWORD_MIN_LENGTH })}</FieldHelperText>
          </FormControl>

          <FormControl required error={confirmPassword.length > 0 && !passwordsMatch}>
            <FormLabel>{tr('auth.confirm-password')}</FormLabel>
            <Input
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
            {confirmPassword.length > 0 && !passwordsMatch && (
              <FormHelperText>{tr('auth.passwords-do-not-match')}</FormHelperText>
            )}
          </FormControl>

          <Stack direction="row" justifyContent="space-between" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Button
              type="button"
              variant="plain"
              color="danger"
              loading={removePasswordMutation.isPending}
              disabled={setPasswordMutation.isPending || mutatingLifecycle}
              onClick={() => removePasswordMutation.mutate(user.id)}
            >
              {tr('auth-password.user.remove')}
            </Button>
            <Button type="submit" loading={setPasswordMutation.isPending} disabled={!canSubmit}>
              {tr('auth-password.user.set')}
            </Button>
          </Stack>
        </Stack>
      </Sheet>
    </DialogSection>
  )
}
