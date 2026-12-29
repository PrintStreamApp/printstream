/** Optional native onboarding, using the same dialog shell as other account setup. */
import { Button, Checkbox, Stack, Typography } from '@mui/joy'
import { HelperText } from '../../components/HelperText'
import { FormDialog } from '../../components/FormDialog'
import { useAuthBootstrapQuery } from '../../lib/authQuery'
import { useMobileNotificationOffer } from './useMobileNotificationOffer'
import { openAndroidNotificationSettings } from '../../native/notifications'
import { ProgressSpinner } from '../../components/ProgressSpinner'
import { useTr } from '../../localization/i18n'

export function MobileNotificationSetupOffer() {
  const { tr } = useTr()
  const bootstrap = useAuthBootstrapQuery().data
  const offer = useMobileNotificationOffer(bootstrap)

  // Keep the dialog mounted while closing on a scope change so its Back entry
  // is released by the normal closed-state lifecycle.
  return <FormDialog
    open={offer.open}
    title={offer.manual ? tr('notifications.mobile.manual-title') : tr('notifications.mobile.offer-title')}
    description={tr('notifications.mobile.offer-description')}
    submitLabel={tr('common.save')}
    cancelLabel={offer.manual ? tr('common.cancel') : tr('notifications.mobile.not-now')}
    busy={offer.busy}
    submitDisabled={offer.loading || offer.choices.length === 0}
    error={offer.error}
    onClose={offer.dismiss}
    onSubmit={() => void offer.enable()}
  >
    {offer.loading && <ProgressSpinner size="sm" aria-label={tr('notifications.mobile.loading')} />}
    <Stack spacing={2}>
      {offer.choices.map((choice) => <Stack key={choice.id} spacing={0.5}>
        <Checkbox label={choice.name} checked={choice.selected}
          disabled={offer.busy || (!choice.available && !choice.enabled)}
          onChange={(event) => offer.select(choice.id, event.target.checked)} />
        {!choice.available && <Typography level="body-sm">{tr('notifications.mobile.scope-unavailable')}</Typography>}
      </Stack>)}
    </Stack>
    {offer.choices.some((choice) => !choice.permission) && <Button size="sm" variant="plain"
      onClick={() => void openAndroidNotificationSettings().catch(() => console.warn('Could not open Android notification settings.'))}>
      {tr('notifications.mobile.android-settings')}
    </Button>}
    <HelperText>{tr('notifications.mobile.only-this-phone')}</HelperText>
    {bootstrap?.runtimePolicy.selfHosted
      ? <HelperText>{tr('notifications.mobile.delivery-self-hosted')}</HelperText>
      : <HelperText>{tr('notifications.mobile.delivery-cloud')}</HelperText>}
  </FormDialog>
}
