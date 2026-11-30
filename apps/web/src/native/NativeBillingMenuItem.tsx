/** Self-hosted billing menu entry using the native cloud handshake when available. */
import CreditCardRoundedIcon from '@mui/icons-material/CreditCardRounded'
import React from 'react'
import { ListItemDecorator, MenuItem } from '@mui/joy'
import { billingScopeLabel } from '../lib/billingScope'
import { CLOUD_BILLING_ENTRY_URL } from '../lib/licenseUrls'
import { toast } from '../lib/toast'
import { tr } from '../localization/i18n'
import { isNativeApp, PrintStreamInstance } from './bridge'

export function NativeBillingMenuItem() {
  async function openNativeBilling(): Promise<void> {
    try {
      await PrintStreamInstance.menu({ view: 'billing' })
    } catch {
      console.warn('Could not open native billing.')
      toast.error(tr('native.billing.open-failed'))
    }
  }

  return isNativeApp() ? (
    <MenuItem onClick={() => { void openNativeBilling() }}>
      <ListItemDecorator><CreditCardRoundedIcon fontSize="small" /></ListItemDecorator>
      {billingScopeLabel()}
    </MenuItem>
  ) : (
    <MenuItem component="a" href={CLOUD_BILLING_ENTRY_URL} target="_blank" rel="noopener noreferrer">
      <ListItemDecorator><CreditCardRoundedIcon fontSize="small" /></ListItemDecorator>
      {billingScopeLabel()}
    </MenuItem>
  )
}
