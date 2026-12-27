/**
 * BambuStudio's support-material prompts for the process settings dialog: the "Suggestion" raised
 * when a support interface or support base filament is chosen, the offer to put those settings
 * back when the interface stops needing them, and the warning against a base filament that does
 * not suit the model.
 *
 * Only asks and applies. Every decision, including "the config already matches, say nothing",
 * lives in `support-recommendations.ts` in `@printstream/shared`; read its header for what Studio
 * does that this does not.
 *
 * Whatever the user accepts goes through the caller's `commit`, the same path a manual edit
 * takes, so the values land in the dialog's draft and ride its modified markers, reset and Apply
 * diff. Nothing is written anywhere until the user applies the dialog.
 */
import { Stack, Typography } from '@mui/joy'
import {
  FILAMENT_INDEX_PROCESS_KEYS,
  applySupportRecommendationChanges,
  decideSupportBaseChange,
  decideSupportInterfaceChange,
  type ProcessConfig,
  type ProcessConfigValue,
  type SupportRecommendation,
  type SupportRecommendationContext
} from '@printstream/shared'
import type { ReactNode } from 'react'
import { usePromptDialog } from '../PromptDialogProvider'
import { tr, trText } from '../../localization/i18n'
import type { SettingFilamentChoice } from './SettingValueField'
import { SettingChangeList } from './SettingChangeList'

const SUPPORT_INTERFACE_FILAMENT_KEY = 'support_interface_filament'
const SUPPORT_FILAMENT_KEY = 'support_filament'

/**
 * The settings whose change can raise a prompt, for the project or for one object. A part has no
 * support settings of its own.
 */
export const SUPPORT_MATERIAL_PROMPT_KEYS: readonly string[] = [SUPPORT_INTERFACE_FILAMENT_KEY, SUPPORT_FILAMENT_KEY]

/** One edit of a support filament setting, as the dialog saw it. */
export interface SupportMaterialChange {
  /** The setting that changed: one of {@link SUPPORT_MATERIAL_PROMPT_KEYS}. */
  key: string
  /** The dialog's config before the edit. */
  previousConfig: ProcessConfig
  /** The config with the edit applied. Captured, not re-read: the prompt is a blocking modal. */
  config: ProcessConfig
  /** What "back to default" means: the resolved preset values, or null while they load. */
  defaults: ProcessConfig | null
  /** Lands an accepted answer in the dialog, exactly as a manual edit would. */
  commit: (next: ProcessConfig) => void
  /** Whether the dialog can store a setting; an object only holds some of them. */
  isKeyAllowed: (key: string) => boolean
  /** Puts settings back to what they inherit, where that differs from writing the values down. */
  reset?: (keys: string[]) => void
}

/** The table lookup's view of the dialog's materials. */
function recommendationContext(
  filamentChoices: readonly SettingFilamentChoice[],
  printerModel: string | null
): SupportRecommendationContext {
  // Only hosts with plate context declare `usedByPlateModels`. When none do the model materials
  // are unknown, which is passed on as such and means no prompt.
  const declaresPlateModels = filamentChoices.some((choice) => choice.usedByPlateModels != null)
  return {
    filaments: filamentChoices.map((choice) => ({
      id: choice.id,
      filamentType: choice.filamentType ?? null,
      filamentName: choice.materialName ?? choice.label,
      isSupport: choice.isSupport ?? null,
      isSoluble: choice.isSoluble ?? null
    })),
    modelFilamentIds: declaresPlateModels
      ? filamentChoices.filter((choice) => choice.usedByPlateModels).map((choice) => choice.id)
      : undefined,
    printerModel
  }
}

/** A filament slot the way the dialog's own picker names it: "2: PLA Basic", or Default. */
function filamentSlotLabel(value: string, filamentChoices: readonly SettingFilamentChoice[]): string {
  const id = Number.parseInt(value, 10)
  if (!Number.isFinite(id) || id <= 0) return tr('settings.value.default')
  const choice = filamentChoices.find((entry) => entry.id === id)
  return choice ? `${choice.id}: ${choice.label}` : String(id)
}

/** The shared change list, naming a material slot the way the picker does. */
function settingList(
  values: Readonly<Record<string, ProcessConfigValue>>,
  filamentChoices: readonly SettingFilamentChoice[]
): ReactNode {
  return (
    <SettingChangeList
      changes={values}
      formatValue={(key, value) => FILAMENT_INDEX_PROCESS_KEYS.includes(key) ? filamentSlotLabel(value, filamentChoices) : null}
    />
  )
}

/**
 * The prompts, bound to the dialog's materials and printer.
 *
 * @param filamentChoices the project's materials, as the dialog's filament pickers list them;
 *   absent or empty means the host has none, and nothing is ever asked
 * @param printerModel the printer being sliced for, which selects its own table entries
 * @returns a function to call after a support filament setting changed
 */
export function useSupportMaterialPrompts(
  filamentChoices: readonly SettingFilamentChoice[] | undefined,
  printerModel: string | null
): (change: SupportMaterialChange) => Promise<void> {
  const { confirm } = usePromptDialog()
  const choices = filamentChoices ?? []

  /** Studio's "Suggestion": offer a combination's settings. */
  const offerRecommendation = async (recommendation: SupportRecommendation, change: SupportMaterialChange) => {
    const changes = Object.fromEntries(Object.entries(recommendation.changes).filter(([key]) => change.isKeyAllowed(key)))
    if (Object.keys(changes).length === 0) return
    const accepted = await confirm({
      title: tr('slicing.process-settings.suggestion-title'),
      description: (
        <Stack spacing={1}>
          <Typography level="body-sm">{tr('slicing.process-settings.suggestion-reason', { reason: trText(recommendation.reason) })}</Typography>
          {settingList(changes, choices)}
        </Stack>
      ),
      confirmLabel: tr('slicing.process-settings.suggestion-accept'),
      cancelLabel: tr('slicing.process-settings.suggestion-decline')
    })
    if (accepted) change.commit(applySupportRecommendationChanges(change.config, changes))
  }

  /** Studio's "are you exiting support material usage?": offer the defaults back. */
  const offerRestore = async (restore: ProcessConfig, change: SupportMaterialChange) => {
    const accepted = await confirm({
      title: tr('slicing.process-settings.suggestion-title'),
      description: (
        <Stack spacing={1}>
          <Typography level="body-sm">{tr('slicing.process-settings.support-restore-reason')}</Typography>
          {settingList(restore, choices)}
        </Stack>
      ),
      confirmLabel: tr('slicing.process-settings.support-restore-accept'),
      cancelLabel: tr('slicing.process-settings.suggestion-decline')
    })
    if (!accepted) return
    if (change.reset) change.reset(Object.keys(restore))
    else change.commit({ ...change.config, ...restore })
  }

  /**
   * Studio's "not recommended for support base". Going back to Default is the confirming answer,
   * so dismissing the prompt leaves the material the user just chose in place.
   */
  const warnAgainstBase = async (change: SupportMaterialChange) => {
    const chosen = change.config[SUPPORT_FILAMENT_KEY]
    const material = filamentSlotLabel((Array.isArray(chosen) ? chosen[0] : chosen) ?? '', choices)
    const reset = await confirm({
      title: tr('slicing.process-settings.support-base-warning-title'),
      description: tr('slicing.process-settings.support-base-warning', { material }),
      confirmLabel: tr('slicing.process-settings.support-base-reset'),
      cancelLabel: tr('slicing.process-settings.support-base-keep')
    })
    if (reset) change.commit({ ...change.config, [SUPPORT_FILAMENT_KEY]: '0' })
  }

  return async (change: SupportMaterialChange) => {
    if (choices.length === 0) return
    const context = recommendationContext(choices, printerModel)

    if (change.key === SUPPORT_INTERFACE_FILAMENT_KEY) {
      const decision = decideSupportInterfaceChange({
        ...context,
        previousConfig: change.previousConfig,
        config: change.config,
        // Without the preset's values there is nothing to restore to, so only a recommendation can come back.
        defaults: change.defaults ?? {}
      })
      if (decision?.kind === 'recommend') await offerRecommendation(decision.recommendation, change)
      if (decision?.kind === 'restore') await offerRestore(decision.restore, change)
      return
    }

    if (change.key === SUPPORT_FILAMENT_KEY) {
      const decision = decideSupportBaseChange({ ...context, config: change.config })
      if (decision?.kind === 'recommend') await offerRecommendation(decision.recommendation, change)
      if (decision?.kind === 'notRecommended') await warnAgainstBase(change)
    }
  }
}
