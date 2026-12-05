/**
 * The preset upload control for the slicing-profile manager.
 *
 * The server reports a same-name collision as a 409 rather than replacing silently, so an
 * overwrite is always the user's explicit second decision: the retry re-posts with
 * `overwrite: true`.
 */
import React from 'react'
import { Alert, Box, Button, Card, CardContent, Stack, Typography } from '@mui/joy'
import { extractErrorMessage, type SlicingPresetResponse } from '@printstream/shared'
import { useMutation } from '@tanstack/react-query'
import { ApiError, apiFetch } from '../../../lib/apiClient'
import { usePromptDialog } from '../../PromptDialogProvider'
import { useTr } from '../../../localization/i18n'
import { buildSlicingPresetUpload } from './slicingPresetUpload'
import { useRefreshSlicingPresets } from '../useRefreshSlicingPresets'
import { fileInputAccept } from '../../../lib/fileInputAccept'

export function SlicingPresetUploadCard(): JSX.Element {
  const { tr } = useTr()
  const refreshPresets = useRefreshSlicingPresets()
  const { confirm } = usePromptDialog()
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const [uploadError, setUploadError] = React.useState<string | null>(null)

  const uploadProfile = useMutation({
    // The 409 conflict is part of the normal flow and handled below, so opt out of the global
    // mutation-error toast.
    meta: { suppressGlobalErrorToast: true },
    mutationFn: async ({ file, overwrite }: { file: File; overwrite?: boolean }) =>
      await apiFetch<SlicingPresetResponse>('/api/slicing/profiles', {
        method: 'POST',
        body: await buildSlicingPresetUpload(file, overwrite)
      }),
    onSuccess: refreshPresets
  })

  async function handleUploadFile(file: File) {
    setUploadError(null)
    try {
      await uploadProfile.mutateAsync({ file })
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) {
        setUploadError(extractErrorMessage(error))
        return
      }
      const conflicts = Array.isArray((error.payload as { conflicts?: unknown })?.conflicts)
        ? (error.payload as { conflicts: string[] }).conflicts
        : []
      const confirmed = await confirm({
        title: tr('settings.presets.replace-title'),
        description: conflicts.length > 0
          ? (
            <Stack spacing={0.75}>
              <Typography level="body-sm">
                {tr('settings.presets.overwrite-list', { count: conflicts.length, file: file.name })}
              </Typography>
              <Stack spacing={0.25}>
                {conflicts.map((name) => (
                  <Typography key={name} level="body-sm" sx={{ fontWeight: 'lg' }}>{name}</Typography>
                ))}
              </Stack>
            </Stack>
          )
          : tr('settings.presets.overwrite-one', { file: file.name }),
        confirmLabel: tr('settings.presets.replace'),
        color: 'warning'
      })
      if (!confirmed) return
      try {
        await uploadProfile.mutateAsync({ file, overwrite: true })
      } catch (retryError) {
        setUploadError(extractErrorMessage(retryError))
      }
    }
  }

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.25}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'flex-end' }}>
            <Stack spacing={0.5}>
              <Typography level="title-sm">{tr('settings.presets.upload-title')}</Typography>
              <Typography level="body-sm" textColor="text.tertiary">
                {tr('settings.presets.upload-description')}
              </Typography>
            </Stack>
            {/* Never wraps: the label is two words and the description beside it already takes the
                slack, so letting the button shrink turned it into a two-line block. */}
            <Button
              loading={uploadProfile.isPending}
              onClick={() => inputRef.current?.click()}
              sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {tr('settings.presets.upload')}
            </Button>
          </Stack>
          <Box
            component="input"
            type="file"
            accept={fileInputAccept(['application/json', '.json', '.bbscfg', '.bbsflmt', '.zip'])}
            ref={inputRef}
            sx={{ display: 'none' }}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (!file) return
              void handleUploadFile(file)
            }}
          />
          {uploadError && <Alert color="danger">{uploadError}</Alert>}
        </Stack>
      </CardContent>
    </Card>
  )
}
