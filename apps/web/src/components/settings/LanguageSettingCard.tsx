/**
 * The workspace's language: one choice for everyone in it, which the interface, email and
 * notifications all follow ("Use system language" lets each viewer's browser decide the
 * interface). Audit entries stay in English, as recorded. There is no per-device override, by
 * design: a workspace reads the same for everyone in it.
 *
 * Follows the general-settings card shape (`DefaultPrinterViewCard`): self-contained, saving
 * through `useGeneralSettingsEditor`. Saving changes the language through
 * `WorkspaceLanguageSync`, which reloads the app (asking first when work would be lost).
 */
import { Alert, Option, Select } from '@mui/joy'
import { localeNames, supportedLocales, type Locale } from '@printstream/shared'
import { useTr } from '../../localization/i18n'
import { GeneralSettingCard, GeneralSettingSelectRow } from './GeneralSettingControls'
import { useGeneralSettingsEditor } from './useGeneralSettingsEditor'

/** Select value for "Use system language" (a Select value must be a string). */
const SYSTEM = 'system'
type LanguageValue = typeof SYSTEM | Locale

export function LanguageSettingCard() {
  const { tr } = useTr()
  const { canManageSettings, settings, save, saveError } = useGeneralSettingsEditor()
  const language = settings?.language ?? null
  const value: LanguageValue = language ?? SYSTEM

  return (
    <GeneralSettingCard
      title={tr('settings.language.title')}
      description={tr('settings.language.description')}
      resetDisabled={!canManageSettings || language === null || save.isPending}
      onReset={() => save.mutate({ language: null })}
    >
      <GeneralSettingSelectRow label={tr('settings.language.workspace-label')}>
        <Select<LanguageValue>
          value={value}
          disabled={!canManageSettings || !settings || save.isPending}
          onChange={(_event, next) => {
            if (!next || next === value) return
            save.mutate({ language: next === SYSTEM ? null : next })
          }}
        >
          <Option value={SYSTEM}>{tr('settings.language.system')}</Option>
          {supportedLocales.map((locale) => (
            // Each language is named in itself, so someone who cannot read the current one finds theirs.
            <Option key={locale} value={locale} lang={locale}>{localeNames[locale]}</Option>
          ))}
        </Select>
      </GeneralSettingSelectRow>
      {saveError && <Alert color="danger" variant="soft">{saveError}</Alert>}
    </GeneralSettingCard>
  )
}
