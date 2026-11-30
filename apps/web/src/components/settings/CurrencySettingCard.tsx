/**
 * The workspace's currency: the ISO 4217 code every spool price and cost estimate is shown in,
 * for everyone in the workspace. PrintStream never converts, so a change relabels every existing
 * spool price (the server does it in the same save, amounts unchanged); when any spool has a
 * price, the card asks first.
 *
 * Follows the general-settings card shape of its sibling `LanguageSettingCard`: self-contained,
 * saving through `useGeneralSettingsEditor`, reset back to the default. Unlike the language, a
 * change needs no reload: money reads the currency from the settings cache the save updates.
 * About 160 codes, so a searchable picker rather than a plain select. Each option is named by the
 * browser (`Intl.DisplayNames`) in the shown language, so no catalog entry per currency.
 */
import { useMemo, useState } from 'react'
import { Alert } from '@mui/joy'
import { DEFAULT_CURRENCY, extractErrorMessage, listSupportedCurrencyCodes, type CurrencyUsage } from '@printstream/shared'
import { DeferredKeyboardAutocomplete } from '../DeferredKeyboardAutocomplete'
import { usePromptDialog } from '../PromptDialogProvider'
import { apiFetch } from '../../lib/apiClient'
import { currentDisplayLocale, useTr } from '../../localization/i18n'
import { GeneralSettingCard, GeneralSettingSelectRow } from './GeneralSettingControls'
import { useGeneralSettingsEditor } from './useGeneralSettingsEditor'

/**
 * The codes the picker offers: everything the browser can list, plus the current code and the
 * default in case this browser's list lacks them (or it cannot list currencies at all).
 */
function currencyOptions(current: string): string[] {
  const codes = new Set(listSupportedCurrencyCodes())
  codes.add(current)
  codes.add(DEFAULT_CURRENCY)
  return [...codes].sort()
}

/**
 * Names currencies in the shown language ("Canadian dollar"), falling back to the code when the
 * browser has no name for it or no `Intl.DisplayNames`.
 */
function useCurrencyNamer(): (code: string) => string {
  const locale = currentDisplayLocale()
  return useMemo(() => {
    let names: Intl.DisplayNames | null = null
    try {
      names = new Intl.DisplayNames([locale], { type: 'currency' })
    } catch {
      names = null
    }
    return (code: string) => names?.of(code) ?? code
  }, [locale])
}

export function CurrencySettingCard() {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const { canManageSettings, settings, save, saveError } = useGeneralSettingsEditor()
  const currency = settings?.currency ?? DEFAULT_CURRENCY
  const options = useMemo(() => currencyOptions(currency), [currency])
  const currencyName = useCurrencyNamer()
  const optionLabel = (code: string) => tr('settings.currency.option', { name: currencyName(code), code })
  // A failed check of how many prices a change affects; shown like a failed save.
  const [usageError, setUsageError] = useState<string | null>(null)
  // True from a pick until it is saved or abandoned, so a second pick (or Reset) cannot start a
  // parallel change while the first is still asking.
  const [changing, setChanging] = useState(false)

  /**
   * Save a new currency, asking first when existing spool prices would be relabelled. The count
   * is fetched at the moment of the change, not cached, so a price added since the page opened
   * still gets the question. The server relabels either way; the question is only for the person.
   */
  const changeCurrency = async (next: string) => {
    if (next === currency || changing) return
    setUsageError(null)
    setChanging(true)
    try {
      const usage = await apiFetch<CurrencyUsage>('/api/settings/currency-usage')
      if (usage.pricedRecordCount > 0) {
        const accepted = await confirm({
          title: tr('settings.currency.change-title'),
          description: tr('settings.currency.change-description', { currency: next }),
          confirmLabel: tr('settings.currency.change-confirm')
        })
        if (!accepted) return
      }
      save.mutate({ currency: next })
    } catch (error) {
      // Never save without the answer: the change could relabel prices nobody was asked about.
      setUsageError(extractErrorMessage(error))
    } finally {
      setChanging(false)
    }
  }

  return (
    <GeneralSettingCard
      title={tr('settings.currency.title')}
      description={tr('settings.currency.description')}
      resetDisabled={!canManageSettings || currency === DEFAULT_CURRENCY || save.isPending || changing}
      onReset={() => void changeCurrency(DEFAULT_CURRENCY)}
    >
      <GeneralSettingSelectRow label={tr('settings.currency.workspace-label')}>
        <DeferredKeyboardAutocomplete<string, false, true>
          options={options}
          value={currency}
          // A currency is always set, so there is nothing to clear.
          disableClearable
          disabled={!canManageSettings || !settings || save.isPending || changing}
          getOptionLabel={optionLabel}
          onChange={(_event, next) => { void changeCurrency(next) }}
          slotProps={{ input: { 'aria-label': tr('settings.currency.workspace-label') } }}
        />
      </GeneralSettingSelectRow>
      {(usageError ?? saveError) && <Alert color="danger" variant="soft">{usageError ?? saveError}</Alert>}
    </GeneralSettingCard>
  )
}
