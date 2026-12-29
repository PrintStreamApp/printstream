/**
 * Settings panel for the print-queue plugin, shown in the plugin manager.
 * Controls how the matcher and "Start all idle" behave: whether a required filament
 * may match on type alone (ignoring color), and the load-balancing strategy.
 */
import { useEffect, useState } from 'react'
import { Button, FormControl, FormLabel, Option, Select, Stack, Switch, Typography } from '@mui/joy'
import type { QueueSettings } from '@printstream/shared'
import { FieldHelperText } from '../../components/HelperText'
import { toast } from '../../lib/toast'
import { useTr } from '../../localization/i18n'
import { useQueueSettingsQuery, useSaveQueueSettings } from './api'

export function SettingsPanel() {
  const { tr } = useTr()
  const settingsQuery = useQueueSettingsQuery(true)
  const saveSettings = useSaveQueueSettings()
  const [draft, setDraft] = useState<QueueSettings | null>(null)

  useEffect(() => {
    if (settingsQuery.data) setDraft(settingsQuery.data.settings)
  }, [settingsQuery.data])

  if (!draft) {
    return <Typography level="body-sm">{tr('queue.settings.loading')}</Typography>
  }

  const save = async () => {
    try {
      await saveSettings.mutateAsync(draft)
      toast.success(tr('queue.settings.saved'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr('queue.settings.save-failed'))
    }
  }

  return (
    <Stack spacing={2}>
      <FormControl orientation="horizontal" sx={{ justifyContent: 'space-between' }}>
        <Stack>
          <FormLabel>{tr('queue.settings.type-only-match')}</FormLabel>
          <FieldHelperText>{tr('queue.settings.type-only-match-help')}</FieldHelperText>
        </Stack>
        <Switch
          checked={draft.allowTypeOnlyMatch}
          onChange={(event) => setDraft({ ...draft, allowTypeOnlyMatch: event.target.checked })}
        />
      </FormControl>

      <FormControl>
        <FormLabel>{tr('queue.settings.load-balancing')}</FormLabel>
        <Select
          value={draft.loadBalance}
          onChange={(_event, value) => value && setDraft({ ...draft, loadBalance: value })}
        >
          <Option value="idle-lru">{tr('queue.settings.load-balance-idle-lru')}</Option>
          <Option value="sort-order">{tr('queue.settings.load-balance-sort-order')}</Option>
        </Select>
        <FieldHelperText>{tr('queue.settings.load-balancing-help')}</FieldHelperText>
      </FormControl>

      <Stack direction="row" justifyContent="flex-end">
        <Button loading={saveSettings.isPending} onClick={save}>{tr('common.save')}</Button>
      </Stack>
    </Stack>
  )
}
