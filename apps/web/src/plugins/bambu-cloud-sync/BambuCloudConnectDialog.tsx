/**
 * Sign-in flow for a Bambu Lab account.
 *
 * Two legs, because Bambu almost always demands a second factor: the account and
 * password, then either a code it emails or one from the user's authenticator app.
 * Which of the two is asked for is decided by Bambu, not by us: the API reports it
 * back from the first leg, so there is no "which kind of 2FA do you have?" question.
 *
 * The password is sent once, used for that call, and never stored (nor is it kept in
 * component state past the step). Only the issued tokens are persisted, by the API
 * (encrypted when the server has a `SECRETS_KEY`); they never come back to the browser.
 *
 * Counterpart: `apps/api/src/plugins/bambu-cloud-sync/index.ts` (`/connect`, `/connect/verify`).
 */
import { useState } from 'react'
import { FormControl, FormLabel, Input, Option, Select, Stack, } from '@mui/joy'
import { useMutation } from '@tanstack/react-query'
import { extractErrorMessage } from '@printstream/shared'
import { HelperText } from '../../components/HelperText'
import { apiFetch } from '../../lib/apiClient'
import { FormDialog } from '../../components/FormDialog'
import { useTr } from '../../localization/i18n'

type ConnectStep =
  | { step: 'credentials' }
  | { step: 'emailCode' }
  | { step: 'totp'; tfaKey: string }

interface ConnectResponse {
  status: 'connected' | 'needsEmailCode' | 'needsTotp'
  tfaKey?: string
}

export function BambuCloudConnectDialog({ onClose, onConnected }: {
  onClose: () => void
  onConnected: () => void
}): JSX.Element {
  const { tr } = useTr()
  const [region, setRegion] = useState<'global' | 'china'>('global')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [stage, setStage] = useState<ConnectStep>({ step: 'credentials' })

  const startMutation = useMutation({
    mutationFn: async () => await apiFetch<ConnectResponse>('/api/plugins/bambu-cloud-sync/connect', {
      method: 'POST',
      body: { region, account, password }
    }),
    onSuccess: (result) => {
      // Drop the password the moment it is no longer needed.
      setPassword('')
      if (result.status === 'connected') {
        onConnected()
        return
      }
      setStage(result.status === 'needsTotp' && result.tfaKey
        ? { step: 'totp', tfaKey: result.tfaKey }
        : { step: 'emailCode' })
    }
  })

  const verifyMutation = useMutation({
    mutationFn: async () => await apiFetch('/api/plugins/bambu-cloud-sync/connect/verify', {
      method: 'POST',
      body: {
        region,
        account,
        code,
        ...(stage.step === 'totp' ? { tfaKey: stage.tfaKey } : {})
      }
    }),
    onSuccess: onConnected
  })

  const busy = startMutation.isPending || verifyMutation.isPending
  const error = startMutation.error ?? verifyMutation.error

  if (stage.step === 'credentials') {
    return (
      <FormDialog
        title={tr('bambu-cloud.connect.title')}
        description={tr('bambu-cloud.connect.description')}
        submitLabel={tr('bambu-cloud.connect.continue')}
        busy={busy}
        submitDisabled={!account.trim() || !password}
        error={error ? extractErrorMessage(error) : undefined}
        onSubmit={() => startMutation.mutate()}
        onClose={onClose}
      >
        <Stack spacing={2}>
          <FormControl>
            <FormLabel>{tr('bambu-cloud.connect.region')}</FormLabel>
            <Select value={region} onChange={(_event, value) => { if (value) setRegion(value) }}>
              <Option value="global">{tr('bambu-cloud.connect.region-global')}</Option>
              <Option value="china">{tr('bambu-cloud.connect.region-china')}</Option>
            </Select>
          </FormControl>
          <FormControl>
            <FormLabel>{tr('bambu-cloud.connect.account')}</FormLabel>
            <Input
              value={account}
              autoComplete="username"
              onChange={(event) => setAccount(event.target.value)}
              placeholder="you@example.com"
            />
          </FormControl>
          <FormControl>
            <FormLabel>{tr('bambu-cloud.connect.password')}</FormLabel>
            <Input
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
            />
          </FormControl>
          <HelperText>
            {tr('bambu-cloud.connect.password-note')}
          </HelperText>
        </Stack>
      </FormDialog>
    )
  }

  return (
    <FormDialog
      title={tr('bambu-cloud.connect.code-title')}
      description={stage.step === 'totp'
        ? tr('bambu-cloud.connect.code-totp')
        : tr('bambu-cloud.connect.code-email', { account })}
      submitLabel={tr('bambu-cloud.connect.connect')}
      busy={busy}
      submitDisabled={!code.trim()}
      error={error ? extractErrorMessage(error) : undefined}
      onSubmit={() => verifyMutation.mutate()}
      onClose={onClose}
    >
      <FormControl>
        <FormLabel>{tr('bambu-cloud.connect.code-label')}</FormLabel>
        <Input
          value={code}
          autoComplete="one-time-code"
          inputMode="numeric"
          onChange={(event) => setCode(event.target.value)}
        />
      </FormControl>
    </FormDialog>
  )
}
