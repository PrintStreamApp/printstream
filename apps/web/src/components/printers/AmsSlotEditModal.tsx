/**
 * AMS slot edit modal extracted from `pages/PrintersView.tsx`. Edits a single
 * AMS slot: Bambu preset/color/type for non-RFID spools (read-only for
 * detected Bambu spools), pressure-advance profile selection/create/edit, and
 * load/unload/rescan/reset filament actions, persisting via the printer
 * command + pressure-advance-profile endpoints.
 */
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AutocompleteOption,
  Button,
  ButtonGroup,
  Divider,
  FormControl,
  FormHelperText,
  FormLabel,
  Input,
  ListItemContent,
  ModalClose,
  ModalDialog,
  Option,
  Select,
  Sheet,
  Stack,
  Typography
} from '@mui/joy'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import SaveRoundedIcon from '@mui/icons-material/SaveRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  amsTrayIndex,
  checkFilamentBlacklistForAssignment,
  hasBambuRfidTag,
  MAX_PA_K_VALUE,
  PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH,
  slotHasPressureAdvanceNozzle,
  supportsFilamentWeightEdit,
  getAmsLoadFilamentAvailability,
  getAmsRescanAvailability,
  getAmsUnloadFilamentAvailability,
  printerPressureAdvanceProfilesResponseSchema,
  type AmsSlot,
  type AmsUnit,
  type PrinterCommand,
  type PrinterPressureAdvanceProfile,
  slotMaterialAllowsPreset,
  slotMaterialCompatibilityError,
  type SlotMaterialIdentity,
  type PrinterStatus
} from '@printstream/shared'
import { ScrollableModalDialog, ScrollableDialogBody } from '../ScrollableDialog'
import { PrinterMaterialSettings } from '../PrinterMaterialSettings'
import { SlotMaterialFields } from '../SlotMaterialFields'
import { amsSlotQuickActionCommand } from '../../lib/amsSlotCommands'
import { slotMaterialDraft, automaticSlotMaterial, genericSlotMaterial, inventorySlotMaterial, slotMaterialFormChanged } from '../../lib/slotMaterialDraft'
import { useDiscardChangesPrompt } from '../../hooks/useDiscardChangesPrompt'
import { useMirroredRef } from '../../hooks/useMirroredRef'
import { apiFetch } from '../../lib/apiClient'
import { toast } from '../../lib/toast'
import { DialogSection } from '../DialogSection'
import { DeferredKeyboardAutocomplete } from '../DeferredKeyboardAutocomplete'
import { BackAwareModal as Modal } from '../BackAwareModal'
import { ColorSwatchPicker } from '../ColorSwatchPicker'
import { AmsSlotBlacklistNotice } from './AmsSlotBlacklistNotice'
import { FilamentChangeProgressPanel } from './FilamentChangeProgressPanel'
import { useFilamentChangeControls } from './useFilamentChangeControls'
import { SpoolWeightSection } from './SpoolWeightSection'
import { bambuColorName, bambuMaterialFromPresetName, bambuMaterialFromType } from '../../data/bambuColors'
import { BAMBU_FILAMENT_PRESETS, BAMBU_FILAMENT_PRESET_GROUPS, filamentTypeDefaults } from '../../data/filamentSetupCatalog'
import { PluginSlot } from '../../plugin/PluginSlot'
import { printerMaterialType } from '../../data/printerMaterialType'
import {
  COMMON_FILAMENT_COLOR_SWATCHES,
  commonFilamentColorName,
  filamentBackground,
  filamentColorDisplayName,
  filamentTextColor,
  hasLoadedFilament,
  isRawTrayCode,
  resolveFilamentColorSwatches,
  resolveFilamentDisplay,
  filamentColorSwatchesForDisplay,
  trayColorToSend
} from '../../lib/filamentColor'
import { amsCalibrationSlotLabel, amsSlotTitle } from '../../lib/printerTrayMapping'
import { filamentPresetLabel, normalizeHex } from '../../lib/printersViewHelpers'
import { findSavedPressureAdvanceProfile, pressureAdvanceDraftProblems, profileWithSameName } from '../../lib/pressureAdvanceProfileDraft'
import { usePromptDialog } from '../PromptDialogProvider'
import { usePendingFilamentActionLabel, withDisabledActionReason } from './printerActionHelpers'
import { trText, useTr } from '../../localization/i18n'

/** A printer files a new profile a moment after it accepts it, so the list is asked for this often, this far apart. */
const SAVED_PROFILE_LOOKUPS = 3
const SAVED_PROFILE_LOOKUP_DELAY_MS = 1000

/** Everything the pressure advance window can change, so leaving it can put back what it opened with. */
interface PressureAdvanceChoice {
  /** The chosen profile's index, or `default`. */
  profile: string
  /** The profile being typed, if one is. */
  editor: 'idle' | 'create' | 'edit'
  name: string
  kValue: string
}

export function AmsSlotEditModal({
  printerId,
  printerModel,
  status,
  unit,
  slot,
  defaultNozzleTemp,
  rescanActive,
  onClose
}: {
  printerId: string
  /** Stored model string; the blacklist rules key on it. */
  printerModel: string
  status: PrinterStatus | undefined
  unit: AmsUnit
  slot: AmsSlot
  defaultNozzleTemp: number
  rescanActive: boolean
  onClose: () => void
}) {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const normalizeSelectedPressureAdvanceProfile = (caliIdx: number | null | undefined): string => (
    caliIdx == null || caliIdx < 0 ? 'default' : String(caliIdx)
  )

  const queryClient = useQueryClient()
  const isBambuSpool = hasBambuRfidTag(slot.trayUuid)
  const lookupIdentity = useSlotFilamentIdentityLookup()
  const trackedIdentity = lookupIdentity(printerId, unit.unitId, slot.slot)
  const initialBambuPreset = BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === slot.trayInfoIdx)
  const [type, setType] = useState<string>(slot.filamentType ?? initialBambuPreset?.type ?? 'PLA')
  const [materialDraft, setMaterialIdentity] = useState<SlotMaterialIdentity | null>(null)
  const materialIdentity = materialDraft ?? slotMaterialDraft({ ...slot, spool: trackedIdentity })
  const [manualIdentity, setManualIdentity] = useState<boolean | null>(null)
  const [color, setColorValue] = useState<string>(slot.color ?? '#000000')
  /** Colour and its optional display name are independent; picker edits preserve the entered name. */
  const setColor = (next: string) => {
    setColorValue(next)
    setMaterialIdentity(materialIdentity)
    setManualIdentity(true)
  }
  const [trayInfoIdx, setTrayInfoIdx] = useState<string>(slot.trayInfoIdx ?? '')
  const [libraryMaterialType, setLibraryMaterialType] = useState<string | null>(null)
  const [librarySpoolLabel, setLibrarySpoolLabel] = useState<string | null>(null)
  const [selectedPaProfile, setSelectedPaProfile] = useState<string>(normalizeSelectedPressureAdvanceProfile(slot.caliIdx))
  const paEditorModeRef = useRef<PressureAdvanceChoice['editor']>('idle')
  const [paEditorMode, setPaEditorMode] = useMirroredRef<PressureAdvanceChoice['editor']>(paEditorModeRef, 'idle')
  const [newPaProfileKValue, setNewPaProfileKValue] = useState<string>('')
  const [newPaProfileName, setNewPaProfileName] = useState<string>('')
  /** What the open profile editor started with; typing back to it is no change. */
  const [paDraftStart, setPaDraftStart] = useState({ name: '', kValue: '' })
  const compatibilityProblem = slotMaterialCompatibilityError(materialIdentity.filamentType, type, trayInfoIdx)
  const compatibilityError = compatibilityProblem ? trText(compatibilityProblem) : null
  const [original] = useState({ type, trayInfoIdx, color })
  const [weightUnsent, setWeightUnsent] = useState(false)
  const confirmDiscard = useDiscardChangesPrompt()
  const [error, setError] = useState<string | null>(null)
  const [pendingFilamentActionLabel, setPendingFilamentActionLabel] = usePendingFilamentActionLabel(status)
  const filamentChangeControls = useFilamentChangeControls(printerId)
  // The pressure-advance + calibration surface lives behind a button in its own dialog to keep the
  // main slot dialog uncluttered for people who never touch it.
  const [tuningOpen, setTuningOpen] = useState(false)
  /** The choice as the window opened: what Cancel goes back to. */
  const [tuningStart, setTuningStart] = useState<PressureAdvanceChoice | null>(null)

  /** Derive nozzle temp range from the selected filament type / preset. */
  const tempsForCurrentType = () => {
    const fromBambu = BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === trayInfoIdx)
    const preset = (fromBambu?.tempMin != null && fromBambu?.tempMax != null)
      ? { tempMin: fromBambu.tempMin, tempMax: fromBambu.tempMax }
      : filamentTypeDefaults(type)
    if (!preset) throw new Error(tr('printer.material.choose-supported-before-saving'))
    return { tempMin: preset.tempMin, tempMax: preset.tempMax }
  }

  const fetchPressureAdvanceProfiles = async () => {
    const params = new URLSearchParams({
      amsId: String(unit.unitId),
      slotId: String(slot.slot),
      filamentId: trayInfoIdx
    })
    const response = await apiFetch(`/api/printers/${printerId}/pressure-advance-profiles?${params.toString()}`)
    return printerPressureAdvanceProfilesResponseSchema.parse(response)
  }

  /** The profile that was just saved, once the printer lists it, or null when it never does. */
  const awaitSavedPressureAdvanceProfile = async (saved: Parameters<typeof findSavedPressureAdvanceProfile>[1]) => {
    for (let attempt = 1; attempt <= SAVED_PROFILE_LOOKUPS; attempt += 1) {
      const { profiles } = await fetchPressureAdvanceProfiles()
      const found = findSavedPressureAdvanceProfile(profiles, saved)
      if (found) return found
      if (attempt < SAVED_PROFILE_LOOKUPS) {
        await new Promise((resolve) => setTimeout(resolve, SAVED_PROFILE_LOOKUP_DELAY_MS))
      }
    }
    return null
  }

  const applySelectedPressureAdvanceProfile = async (profileId: string) => {
    await apiFetch(`/api/printers/${printerId}/command`, {
      method: 'POST',
      body: {
        type: 'selectAmsPressureAdvanceProfile',
        amsId: unit.unitId,
        slotId: slot.slot,
        caliIdx: profileId === 'default' ? -1 : Number(profileId),
        filamentId: trayInfoIdx
      }
    })
  }

  const resetPressureAdvanceEditor = useCallback(() => {
    setPaEditorMode('idle')
    setNewPaProfileName('')
    setNewPaProfileKValue('')
  }, [setPaEditorMode])

  const send = useMutation({
    mutationFn: async () => {
      // A Bambu RFID spool reports its own filament/color/temps, so the slot
      // fields are read-only, only the pressure advance selection is editable.
      // Skip setAmsSlot in that case so we never overwrite the detected spool.
      if (!isBambuSpool) {
        if (compatibilityError) throw new Error(compatibilityError)
        const trayColor = trayColorToSend(color, slot)
        const { tempMin, tempMax } = tempsForCurrentType()
        await apiFetch(`/api/printers/${printerId}/command`, {
          method: 'POST',
          body: {
            type: 'setAmsSlot',
            amsId: unit.unitId,
            slotId: slot.slot,
            trayInfoIdx,
            trayColor,
            trayType: type,
            materialIdentity: (manualIdentity ?? Boolean(slot.materialIdentity || !trackedIdentity?.spoolId)) ? materialIdentity : null,
            nozzleTempMin: tempMin,
            nozzleTempMax: tempMax
          }
        })
      }
      let profileToApply = selectedPaProfile
      if (canManagePressureAdvanceProfiles) {
        if (paEditorMode !== 'idle') {
          const profileName = newPaProfileName.trim()
          const kValue = Number(newPaProfileKValue)
          // Saved over the edited profile, or over the one whose name a new profile takes.
          const replaced = isEditingPressureAdvanceProfile
            ? selectedSavedPaProfile
            : profileWithSameName(profileName, pressureAdvanceProfiles, null)

          await apiFetch(`/api/printers/${printerId}/command`, {
            method: 'POST',
            body: {
              type: 'createAmsPressureAdvanceProfile',
              amsId: unit.unitId,
              slotId: slot.slot,
              kValue,
              filamentId: trayInfoIdx,
              settingId: (replaced ?? selectedSavedPaProfile)?.settingId ?? '',
              profileName,
              nozzleDiameter: (replaced ?? selectedSavedPaProfile)?.nozzleDiameter ?? '0.4',
              extruderId: 0,
              ...(replaced ? { replaces: { caliIdx: replaced.caliIdx, nozzleId: replaced.nozzleId, nCoef: replaced.nCoef } } : {})
            } satisfies Extract<PrinterCommand, { type: 'createAmsPressureAdvanceProfile' }>
          })

          const createdProfile = await awaitSavedPressureAdvanceProfile({
            filamentId: trayInfoIdx,
            name: profileName,
            kValue,
            replacedCaliIdx: replaced?.caliIdx ?? null
          })

          if (!createdProfile) {
            throw new Error(tr('ams.pressure-advance.saved-not-found'))
          }

          profileToApply = String(createdProfile.caliIdx)
        }

        if (profileToApply === 'default' || selectedPaProfileExists || paEditorMode !== 'idle') {
          await applySelectedPressureAdvanceProfile(profileToApply)
        }
      }

      return { profileToApply }
    },
    onSuccess: async ({ profileToApply }) => {
      setError(null)
      setSelectedPaProfile(profileToApply)
      resetPressureAdvanceEditor()
      await queryClient.invalidateQueries({ queryKey: pressureAdvanceProfilesQueryKey })
      // The slot's new state arrives as a live update. Never refresh the printer-status cache here:
      // most of its subscribers have no request behind them, so a refresh empties it and every
      // printer reads offline until its next report.
      onClose()
    },
    onError: async (err: Error) => {
      setError(err.message)
      // The printer may have stored the profile all the same, so show what it has now.
      if (paEditorMode !== 'idle') await queryClient.invalidateQueries({ queryKey: pressureAdvanceProfilesQueryKey })
    }
  })

  const resetSlot = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: { type: 'resetAmsSlot', amsId: unit.unitId, slotId: slot.slot }
      }),
    onSuccess: () => {
      toast.success(tr('ams.slot.reset-done'))
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const loadFilament = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: amsSlotQuickActionCommand('load', unit, slot, status)
      }),
    onSuccess: () => {
      setError(null)
      setPendingFilamentActionLabel(tr('filament.action.loading'))
      toast.success(tr('ams.slot.load-requested', { slot: amsSlotTitle(unit.unitId, slot.slot) }))
    },
    onError: (err: Error) => setError(err.message)
  })

  const unloadFilament = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: amsSlotQuickActionCommand('unload', unit, slot, status)
      }),
    onSuccess: () => {
      setError(null)
      setPendingFilamentActionLabel(tr('filament.action.unloading'))
      toast.success(tr('ams.slot.unload-requested', { slot: amsSlotTitle(unit.unitId, slot.slot) }))
    },
    onError: (err: Error) => setError(err.message)
  })

  // On a nozzle rack a profile belongs to the slot's own hotend. When the printer has not said
  // which one that is, the profile controls are left out instead of showing the API's refusal.
  const pressureAdvanceNozzleKnown = slotHasPressureAdvanceNozzle(status, amsTrayIndex(unit.type, unit.unitId, slot.slot))
  const pressureAdvanceProfilesQueryKey = ['printer-pressure-advance-profiles', printerId, unit.unitId, slot.slot, trayInfoIdx] as const
  const pressureAdvanceProfilesQuery = useQuery({
    queryKey: pressureAdvanceProfilesQueryKey,
    // Pressure advance (flow dynamics / K-value) calibration applies to Bambu
    // RFID spools too, not just custom filament: the only requirement is a
    // known filament id to scope the profiles to.
    enabled: trayInfoIdx !== '' && pressureAdvanceNozzleKnown,
    queryFn: fetchPressureAdvanceProfiles
  })
  const pressureAdvanceProfiles: PrinterPressureAdvanceProfile[] = pressureAdvanceProfilesQuery.data?.profiles ?? []
  const canManagePressureAdvanceProfiles = trayInfoIdx !== '' && pressureAdvanceNozzleKnown
  const selectedSavedPaProfile = selectedPaProfile === 'default'
    ? null
    : pressureAdvanceProfiles.find((profile) => String(profile.caliIdx) === selectedPaProfile) ?? null
  const isEditingPressureAdvanceProfile = paEditorMode === 'edit'
  const selectedPaProfileExists = selectedPaProfile === 'default'
    || pressureAdvanceProfiles.some((profile) => String(profile.caliIdx) === selectedPaProfile)
  // The slot can use a profile the list leaves out: the printer did not answer, or it filed the profile
  // under another nozzle. Saving then leaves that choice alone, so it must not block the other fields.
  const keepsUnlistedPaProfile = !selectedPaProfileExists
    && trayInfoIdx === (slot.trayInfoIdx ?? '')
    && selectedPaProfile === normalizeSelectedPressureAdvanceProfile(slot.caliIdx)
  // A detected spool has no other field to save.
  const isPaSelectionSavable = selectedPaProfileExists || paEditorMode !== 'idle' || (keepsUnlistedPaProfile && !isBambuSpool)
  const paDraftProblems = pressureAdvanceDraftProblems(
    { name: newPaProfileName, kValue: newPaProfileKValue },
    pressureAdvanceProfiles,
    isEditingPressureAdvanceProfile ? selectedSavedPaProfile?.caliIdx ?? null : null
  )
  const isPressureAdvanceDraftValid = paDraftProblems.name === null && paDraftProblems.kValue === null
  const isPaDraftUsable = paEditorMode === 'idle' || isPressureAdvanceDraftValid

  const pressureAdvanceProfileLabel = (profile: Pick<PrinterPressureAdvanceProfile, 'caliIdx' | 'kValue' | 'name'>) => {
    const profileName = profile.name && profile.name.trim() !== '' ? profile.name : tr('ams.pressure-advance.unnamed-profile', { index: profile.caliIdx })
    return tr('ams.pressure-advance.profile-option', { name: profileName, k: profile.kValue.toFixed(3) })
  }

  /** The name and K value a draft still needs, in words. An empty field only says so through its hint. */
  const paNameProblemText = paDraftProblems.name === 'too-long'
    ? tr('ams.pressure-advance.name-too-long', { max: PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH })
    : paDraftProblems.name === 'taken' ? tr('ams.pressure-advance.name-taken') : null
  const paKValueProblemText = paDraftProblems.kValue === 'out-of-range'
    ? tr('ams.pressure-advance.k-value-range', { max: MAX_PA_K_VALUE })
    : null

  /** What Save is going to do with the choice made in the profile dialog, which has no Save of its own. */
  const pendingPaChangeText = (() => {
    if (paEditorMode !== 'idle') {
      return isPressureAdvanceDraftValid
        ? tr('ams.pressure-advance.pending-draft', { name: newPaProfileName.trim() })
        : tr('ams.pressure-advance.pending-incomplete')
    }
    if (!selectedPaProfileExists || trayInfoIdx !== (slot.trayInfoIdx ?? '')) return null
    if (selectedPaProfile === normalizeSelectedPressureAdvanceProfile(slot.caliIdx)) return null
    return tr('ams.pressure-advance.pending-selection', {
      name: selectedSavedPaProfile ? pressureAdvanceProfileLabel(selectedSavedPaProfile) : tr('ams.pressure-advance.default')
    })
  })()

  const autoSelectedPaTarget = useRef<string | null>(null)
  const paFilament = useRef(trayInfoIdx)
  useEffect(() => {
    const filamentChanged = paFilament.current !== trayInfoIdx
    paFilament.current = trayInfoIdx
    // A live update must not take a half-typed profile away, or move it onto another one.
    if (!filamentChanged && paEditorModeRef.current !== 'idle') return
    autoSelectedPaTarget.current = null
    resetPressureAdvanceEditor()
    setSelectedPaProfile(
      trayInfoIdx === (slot.trayInfoIdx ?? '')
        ? normalizeSelectedPressureAdvanceProfile(slot.caliIdx)
        : 'default'
    )
  }, [slot.caliIdx, slot.trayInfoIdx, trayInfoIdx, resetPressureAdvanceEditor])

  const deletePressureAdvanceProfile = useMutation({
    mutationFn: () => {
      if (!selectedSavedPaProfile) {
        return Promise.reject(new Error(tr('ams.pressure-advance.select-to-delete')))
      }
      return apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: {
          type: 'deleteAmsPressureAdvanceProfile',
          amsId: unit.unitId,
          slotId: slot.slot,
          caliIdx: selectedSavedPaProfile.caliIdx,
          filamentId: selectedSavedPaProfile.filamentId,
          nozzleDiameter: selectedSavedPaProfile.nozzleDiameter ?? '0.4',
          extruderId: 0,
          nozzleId: selectedSavedPaProfile.nozzleId
        } satisfies Extract<PrinterCommand, { type: 'deleteAmsPressureAdvanceProfile' }>
      })
    },
    onSuccess: async () => {
      setError(null)
      setSelectedPaProfile('default')
      resetPressureAdvanceEditor()
      // The deleted profile is nothing Cancel could go back to.
      setTuningStart({ profile: 'default', editor: 'idle', name: '', kValue: '' })
      // Live updates deliver the slot's state; see the save above for why it is not refreshed.
      await queryClient.invalidateQueries({ queryKey: pressureAdvanceProfilesQueryKey })
    },
    onError: (err: Error) => setError(err.message)
  })

  /** A deleted profile is gone from the printer for good, for every slot that uses it. */
  const requestDeletePressureAdvanceProfile = async () => {
    if (!selectedSavedPaProfile) return
    const confirmed = await confirm({
      title: tr('ams.pressure-advance.delete-title'),
      description: tr('ams.pressure-advance.delete-description', { name: pressureAdvanceProfileLabel(selectedSavedPaProfile) }),
      confirmLabel: tr('ams.pressure-advance.delete-confirm'),
      color: 'danger'
    })
    if (confirmed) deletePressureAdvanceProfile.mutate()
  }

  /** Save, after asking when a new profile would replace a stored one of the same name. */
  const requestSave = async () => {
    // Saving closes the dialog, and does not include the weight, which has its own button.
    if (weightUnsent && !await confirmDiscard(tr('ams.slot.weight.unsent'))) return
    const replaced = paEditorMode === 'create'
      ? profileWithSameName(newPaProfileName, pressureAdvanceProfiles, null)
      : null
    if (replaced) {
      const confirmed = await confirm({
        title: tr('ams.pressure-advance.replace-title'),
        description: tr('ams.pressure-advance.replace-description', { name: pressureAdvanceProfileLabel(replaced) }),
        confirmLabel: tr('ams.pressure-advance.replace-confirm'),
        color: 'warning'
      })
      if (!confirmed) return
    }
    send.mutate()
  }

  const openPressureAdvanceEditor = (mode: 'create' | 'edit', draft: { name: string; kValue: string }) => {
    setPaEditorMode(mode)
    setPaDraftStart(draft)
    setNewPaProfileName(draft.name)
    setNewPaProfileKValue(draft.kValue)
  }

  const startCreatingPressureAdvanceProfile = () => {
    openPressureAdvanceEditor('create', { name: '', kValue: slot.k != null ? slot.k.toFixed(3) : '' })
  }

  const startEditingPressureAdvanceProfile = () => {
    if (!selectedSavedPaProfile) return
    openPressureAdvanceEditor('edit', {
      name: selectedSavedPaProfile.name?.trim() || tr('ams.pressure-advance.unnamed-profile', { index: selectedSavedPaProfile.caliIdx }),
      kValue: selectedSavedPaProfile.kValue.toFixed(3)
    })
  }

  const cancelEditingPressureAdvanceProfile = () => {
    resetPressureAdvanceEditor()
  }

  const openTuning = () => {
    setTuningStart({ profile: selectedPaProfile, editor: paEditorMode, name: newPaProfileName, kValue: newPaProfileKValue })
    setTuningOpen(true)
  }

  const paEditorChanged = (() => {
    if (!tuningStart) return false
    // An editor opened in this visit counts once something is typed in it.
    const start = tuningStart.editor === 'idle' && paEditorMode !== 'idle'
      ? { ...paDraftStart, editor: paEditorMode }
      : tuningStart
    return paEditorMode !== start.editor || newPaProfileName !== start.name || newPaProfileKValue !== start.kValue
  })()
  /** Whether this visit to the pressure advance window changed anything that Done would keep. */
  const tuningChanged = tuningStart !== null && (selectedPaProfile !== tuningStart.profile || paEditorChanged)

  /** Leave the pressure advance window without keeping what was changed in it, after asking. */
  const requestCancelTuning = async () => {
    if (tuningChanged && !await confirmDiscard()) return
    if (tuningStart) {
      setSelectedPaProfile(tuningStart.profile)
      setPaEditorMode(tuningStart.editor)
      setNewPaProfileName(tuningStart.name)
      setNewPaProfileKValue(tuningStart.kValue)
    }
    setTuningOpen(false)
  }

  // A detected spool reports its own material. A picked library spool counts even when it looks the
  // same: saving is what files it with the slot.
  const materialChanged = !isBambuSpool && (manualIdentity === false || slotMaterialFormChanged(
    { ...original, identity: slotMaterialDraft({ ...slot, spool: trackedIdentity }) },
    { type, trayInfoIdx, color, identity: materialIdentity }
  ))

  /** True when nothing would be lost, or the user agrees to lose it. */
  const mayDiscard = async () => {
    if (materialChanged || pendingPaChangeText !== null) return confirmDiscard()
    return !weightUnsent || confirmDiscard(tr('ams.slot.weight.unsent'))
  }

  /** Every way out of the dialog. It stays open while a save is on its way to the printer. */
  const requestClose = async () => {
    if (!send.isPending && await mayDiscard()) onClose()
  }

  const rescan = useMutation({
    mutationFn: () =>
      apiFetch(`/api/printers/${printerId}/command`, {
        method: 'POST',
        body: {
          type: 'rescanAmsSlot',
          amsId: unit.unitId,
          slotId: slot.slot
        }
      }),
    onSuccess: () => {
      toast.success(tr('ams.slot.rescan-requested'))
    },
    onError: (err: Error) => toast.error(err.message)
  })

  const requestRescan = async () => {
    if (!await mayDiscard()) return
    rescan.mutate()
    onClose()
  }

  const requestResetSlot = async () => {
    if (!await mayDiscard()) return
    resetSlot.mutate()
    onClose()
  }


  const applyBambuPreset = (next: string) => {
    setTrayInfoIdx(next)
    const preset = BAMBU_FILAMENT_PRESETS.find((entry) => entry.id === next)
    if (!preset) return
    setType(preset.type)
  }

  // Lets the filament-manager plugin's "Pick from library" populate the form.
  const applyFilamentFromLibrary = useCallback((values: { brand?: string | null; colorName?: string | null; filamentType?: string | null; materialSubtype?: string | null; colorHex?: string | null; trayInfoIdx?: string | null; spoolLabel?: string }) => {
    setManualIdentity(false)
    setMaterialIdentity({ brand: values.brand ?? null, filamentType: values.filamentType ?? 'PLA', materialSubtype: values.materialSubtype ?? null, colorName: values.colorName ?? null })
    const printerType = printerMaterialType(values.filamentType, values.materialSubtype)
    const hardware = values.trayInfoIdx ? inventorySlotMaterial(printerType, values.trayInfoIdx) : automaticSlotMaterial({ brand: values.brand ?? null, filamentType: printerType, materialSubtype: values.materialSubtype ?? null })
    setLibraryMaterialType(genericSlotMaterial(printerType)?.type ?? null)
    // Null when the library names neither; the notice then says "Unknown material".
    setLibrarySpoolLabel(values.spoolLabel ?? values.filamentType ?? null)
    setTrayInfoIdx(hardware?.presetId ?? '')
    setType(hardware?.type ?? '')
    if (values.colorHex) setColorValue(values.colorHex)
  }, [])

  const currentCustomPresetId = trayInfoIdx && !BAMBU_FILAMENT_PRESETS.some((preset) => preset.id === trayInfoIdx)
    ? trayInfoIdx
    : null
  const loadFilamentAvailability = getAmsLoadFilamentAvailability(status, unit.unitId, slot.slot)
  const unloadFilamentAvailability = getAmsUnloadFilamentAvailability(status, unit.unitId, slot.slot)
  const rescanAvailability = getAmsRescanAvailability(status, unit.unitId, slot.slot)

  type PresetOption = { id: string; label: string; brand: string }
  const presetOptions = useMemo<PresetOption[]>(() => [
    { id: '', label: tr('filament.preset.custom-none'), brand: tr('filament.preset.custom-group') },
    ...(currentCustomPresetId
      ? [{ id: currentCustomPresetId, label: tr('filament.preset.current-custom'), brand: tr('filament.preset.custom-group') } as PresetOption]
      : []),
    ...BAMBU_FILAMENT_PRESET_GROUPS.flatMap((group) =>
      group.presets
        .filter((preset) => slotMaterialAllowsPreset(materialIdentity.filamentType, preset.type))
        .map((preset) => ({ id: preset.id, label: preset.name, brand: group.brand }))
    )
  ], [currentCustomPresetId, materialIdentity.filamentType, tr])
  const selectedPresetOption = useMemo(
    () => presetOptions.find((option) => option.id === trayInfoIdx) ?? presetOptions[0],
    [presetOptions, trayInfoIdx]
  )

  const selectedBambuPreset = BAMBU_FILAMENT_PRESETS.find((preset) => preset.id === trayInfoIdx)
  useEffect(() => {
    if (trayInfoIdx === (slot.trayInfoIdx ?? '') || !pressureAdvanceProfilesQuery.isSuccess) return
    if (autoSelectedPaTarget.current === trayInfoIdx) return
    // Studio matches the selected filament's display name against existing printer
    // profiles. This is only a draft selection; Save sends it, never creates a profile.
    const matchingProfile = pressureAdvanceProfilesQuery.data.profiles.find(
      (profile) => profile.name === selectedPresetOption?.label
    )
    setSelectedPaProfile(matchingProfile ? String(matchingProfile.caliIdx) : 'default')
    autoSelectedPaTarget.current = trayInfoIdx
  }, [trayInfoIdx, slot.trayInfoIdx, slot.caliIdx, pressureAdvanceProfilesQuery.isSuccess, pressureAdvanceProfilesQuery.data, selectedPresetOption?.label])

  const selectedPresetBrand = selectedBambuPreset?.brand ?? null
  /**
   * What Bambu says about the material being assigned, for THIS slot's hardware. Graded against the
   * pending selection rather than the loaded spool, so the warning appears while the choice is
   * still being made. It never blocks Save; see `AmsSlotBlacklistNotice` for why.
   */
  const blacklistFindings = useMemo(
    () => checkFilamentBlacklistForAssignment({
      printerModel,
      status,
      amsId: unit.unitId,
      slotId: slot.slot,
      materialIdentity,
      filamentType: type,
      filamentId: trayInfoIdx,
      filamentName: selectedBambuPreset?.name ?? null,
      filamentVendor: selectedBambuPreset?.brand ?? null
    }),
    [printerModel, selectedBambuPreset, slot.slot, status, trayInfoIdx, type, unit.unitId, materialIdentity]
  )
  const swatchMaterial = selectedBambuPreset
    ? bambuMaterialFromPresetName(selectedBambuPreset.name)
    : bambuMaterialFromType(type)
  const { swatches: suggestedColorSwatches, usesCommonFallback } = resolveFilamentColorSwatches(swatchMaterial, { presetBrand: selectedPresetBrand })
  const colorSwatches = selectedBambuPreset
    ? suggestedColorSwatches
    : COMMON_FILAMENT_COLOR_SWATCHES
  const colorSwatchTitle = selectedBambuPreset && selectedPresetBrand === 'Bambu' && !usesCommonFallback
    ? tr('filament.swatches.bambu-material', { material: swatchMaterial ?? selectedBambuPreset.type })
    : tr('filament.swatches.common')
  const normalizedColor = normalizeHex(color).toUpperCase()
  const detectedFilament = resolveFilamentDisplay(slot)
  const detectedPresetLabel = filamentPresetLabel(slot.trayInfoIdx, detectedFilament.material, slot.filamentType, { trayUuid: slot.trayUuid })
  const detectedColorName = detectedFilament.name
  const detectedHeaderBg = filamentBackground(detectedFilament.colors, slot.color, 'var(--joy-palette-neutral-700)', slot.opacity)
  const detectedHeaderFg = filamentTextColor(detectedFilament.colors, slot.color, 'var(--joy-palette-text-primary)', slot.opacity)
  const showDetectedTrayName = Boolean(
    slot.trayName
    && slot.trayName !== slot.filamentType
    && slot.trayName !== detectedPresetLabel
    && slot.trayName !== detectedColorName
    && !isRawTrayCode(slot.trayName)
  )
  const showDetectedTrayCode = Boolean(slot.trayName && isRawTrayCode(slot.trayName))
  const hasFilament = hasLoadedFilament(slot.filamentType, slot.color, slot.colors, {
    trayInfoIdx: slot.trayInfoIdx,
    trayName: slot.trayName,
    trayUuid: slot.trayUuid,
    remainPercent: slot.remainPercent
  })
  const remainGrams = hasFilament && slot.remainPercent != null ? Math.round(slot.remainPercent * 10) : null
  const selectedColorName = selectedPresetBrand === 'Bambu'
    ? bambuColorName(normalizedColor, swatchMaterial) ?? commonFilamentColorName(normalizedColor)
    : commonFilamentColorName(normalizedColor) ?? (!selectedBambuPreset ? bambuColorName(normalizedColor, swatchMaterial) : null)

  return (
    <Modal open onClose={() => void requestClose()}>
      <ScrollableModalDialog sx={{ maxWidth: 420, width: '100%', gap: 0 }}>
        <ModalClose disabled={send.isPending} />
        <Typography level="h4">{amsSlotTitle(unit.unitId, slot.slot)}</Typography>
        <ScrollableDialogBody>
        <Typography level="body-sm" textColor="text.tertiary">
          {isBambuSpool ? tr('ams.slot.bambu-detected') : tr('ams.slot.edit-details')}
        </Typography>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {isBambuSpool ? (
            <DialogSection title={tr('ams.slot.detected-filament')} wrapInSheet={false}>
              <Sheet variant="soft" sx={{ borderRadius: 'sm', overflow: 'hidden' }}>
                <Stack
                  direction="row"
                  alignItems="center"
                  spacing={1}
                  sx={{
                    px: 1.25,
                    py: 1,
                    background: detectedHeaderBg,
                    color: detectedHeaderFg,
                    borderBottom: '1px solid rgba(0, 0, 0, 0.25)'
                  }}
                >
                  <Typography level="title-sm" sx={{ color: 'inherit', fontWeight: 'lg', flex: 1, minWidth: 0 }} noWrap>
                    {filamentColorDisplayName(detectedColorName) ?? (hasFilament ? tr('filament.tooltip.custom-colour') : tr('filament.tooltip.empty'))}
                  </Typography>
                </Stack>
                <Stack spacing={0.75} sx={{ px: 1.25, py: 1 }}>
                  <Typography level="body-sm">
                    {detectedPresetLabel ?? detectedFilament.material ?? slot.filamentType ?? tr('ams.slot.bambu-filament')}
                  </Typography>
                  {showDetectedTrayName && (
                    <Typography level="body-xs" textColor="text.tertiary">
                      {slot.trayName}
                    </Typography>
                  )}
                  {showDetectedTrayCode && (
                    <Typography level="body-xs" textColor="text.tertiary">
                      {tr('ams.slot.bambu-code', { code: slot.trayName ?? '' })}
                    </Typography>
                  )}
                  {(detectedFilament.colors.length > 1 || (!detectedColorName && slot.color)) && (
                    <Typography level="body-xs" textColor="text.tertiary">
                      {tr('ams.slot.colors', {
                        // "Color" for none or one (the slot's own colour stands in), "Colors" for more.
                        count: Math.max(1, detectedFilament.colors.length),
                        colors: detectedFilament.colors.length > 0 ? detectedFilament.colors.join(' · ') : slot.color ?? '–'
                      })}
                    </Typography>
                  )}
                  {hasFilament && slot.remainPercent != null && remainGrams != null && (
                    <Typography level="body-xs" textColor="text.tertiary">
                      {tr('ams.slot.remaining', { percent: Math.round(slot.remainPercent), grams: remainGrams })}
                    </Typography>
                  )}
                </Stack>
              </Sheet>
            </DialogSection>
          ) : (
            <>
                <PluginSlot
                  name="ams.slotEditor"
                  context={{
                    action: 'pick',
                    kind: 'ams',
                    printerId,
                    amsId: unit.unitId,
                    slotId: slot.slot,
                    currentValues: { ...materialIdentity, colorHex: color, trayInfoIdx },
                    onApplyFilament: applyFilamentFromLibrary
                  }}
                />
            <DialogSection title={tr('ams.slot.material-details')}>
              <Stack spacing={1.25}>
                {libraryMaterialType != null && (
                  <Typography level="body-sm" color={trayInfoIdx ? 'neutral' : 'warning'}>
                    {tr('ams.slot.library-spool', { label: librarySpoolLabel ?? tr('ams.slot.unknown-material') })}
                    {selectedPresetBrand === 'Generic'
                      ? ` ${tr('ams.slot.generic-printer-only')}`
                      : ''}
                    {!BAMBU_FILAMENT_PRESETS.some((preset) => preset.type === libraryMaterialType)
                      ? ` ${tr('ams.slot.choose-compatible-preset')}`
                      : ''}
                  </Typography>
                )}
                <AmsSlotBlacklistNotice findings={blacklistFindings} />
                <SlotMaterialFields value={materialIdentity} onChange={(next) => {
                  setMaterialIdentity(next)
                  setManualIdentity(true)
                  setLibraryMaterialType(null)
                  setLibrarySpoolLabel(null)
                  if (next.filamentType !== materialIdentity.filamentType || next.brand !== materialIdentity.brand || next.materialSubtype !== materialIdentity.materialSubtype) {
                    const hardware = automaticSlotMaterial(next)
                    setType(hardware?.type ?? '')
                    setTrayInfoIdx(hardware?.presetId ?? '')
                  }
                }} />
                <Stack spacing={0.5}>
                  <FormLabel>{tr('filament.colour')}</FormLabel>
                  <Stack direction="row" spacing={1} alignItems="center">
                    <Input
                      type="color"
                      value={normalizeHex(color)}
                      onChange={(event) => setColor(event.target.value)}
                      slotProps={{ input: { 'aria-label': tr('filament.colour') } }}
                      sx={{ width: 56, p: 0.5 }}
                    />
                    <Input
                      value={color}
                      onChange={(event) => setColor(event.target.value)}
                      placeholder="#RRGGBB"
                      slotProps={{ input: { 'aria-label': tr('filament.colour-hex') } }}
                      sx={{ flex: 1 }}
                    />
                  </Stack>
                  {selectedColorName && (
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('ams.slot.known-color', { name: filamentColorDisplayName(selectedColorName) })}
                    </Typography>
                  )}
                </Stack>
                {colorSwatches.length > 0 && (
                  <ColorSwatchPicker
                    title={colorSwatchTitle}
                    swatches={filamentColorSwatchesForDisplay(colorSwatches)}
                    selectedHex={normalizedColor}
                    onPick={(hex) => setColor(hex)}
                  />
                )}
                <PrinterMaterialSettings error={compatibilityError} libraryAction={
                  <PluginSlot
                  name="ams.slotEditor"
                  context={{
                    action: 'save',
                    kind: 'ams',
                    printerId,
                    amsId: unit.unitId,
                    slotId: slot.slot,
                    currentValues: { ...materialIdentity, colorHex: color, trayInfoIdx },
                    onApplyFilament: applyFilamentFromLibrary
                  }}
                />
                }>
                  <FormControl>
                    <FormLabel>{tr('printer.material.preset')}</FormLabel>

                    <DeferredKeyboardAutocomplete
                      options={presetOptions}
                      value={selectedPresetOption}
                      onChange={(_event, value) => {
                        if (value) applyBambuPreset(value.id)
                      }}
                      getOptionLabel={(option) => option.label}
                      isOptionEqualToValue={(option, value) => option.id === value.id}
                      groupBy={(option) => option.brand}
                      disableClearable
                      selectOnFocus
                      handleHomeEndKeys
                      openOnFocus
                      slotProps={{ listbox: { sx: { maxHeight: 360 } } }}
                      renderOption={(props, option) => (
                        <AutocompleteOption {...props} key={option.id}>
                          <ListItemContent>{option.label}</ListItemContent>
                        </AutocompleteOption>
                      )}
                    />
                    {compatibilityError && <Typography level="body-xs" color="danger">{compatibilityError}</Typography>}
                  </FormControl>
                </PrinterMaterialSettings>

              </Stack>
            </DialogSection>
            </>
          )}

          <Button
            size="sm"
            variant="soft"
            color="neutral"
            fullWidth
            onClick={openTuning}
          >
            {tr('ams.pressure-advance.open')}
          </Button>
          {pendingPaChangeText && (
            <Typography level="body-xs" color={isPaDraftUsable ? undefined : 'warning'}>
              {pendingPaChangeText}
            </Typography>
          )}

          <Modal open={tuningOpen} onClose={() => void requestCancelTuning()}>
            <ModalDialog sx={{ maxWidth: 480, width: '100%', maxHeight: '90dvh', overflow: 'auto' }}>
              <ModalClose />
              <Typography level="h4">{tr('ams.pressure-advance.title')}</Typography>
              <Typography level="body-sm" textColor="text.tertiary">
                {slot.filamentType
                  ? tr('ams.slot.title-with-type', { slot: amsSlotTitle(unit.unitId, slot.slot), type: slot.filamentType })
                  : amsSlotTitle(unit.unitId, slot.slot)}
              </Typography>
              <Stack spacing={2} sx={{ mt: 1 }}>
                <PluginSlot
                  name="printer.amsSlot.calibration"
                  context={{
                    printerId,
                    amsId: unit.unitId,
                    slotId: slot.slot,
                    filamentType: slot.filamentType,
                    trayInfoIdx: slot.trayInfoIdx,
                    label: amsCalibrationSlotLabel(unit.unitId, slot.slot, slot.filamentType)
                  }}
                />
          {pressureAdvanceNozzleKnown && <DialogSection
            title={tr('ams.pressure-advance.studio-profile-title')}
            description={tr('ams.pressure-advance.studio-profile-description')}
          >
              <Stack spacing={1.25}>
                <Typography level="body-xs" textColor="text.tertiary">
                  {trayInfoIdx !== ''
                    ? tr('ams.pressure-advance.preset', { preset: selectedPresetOption?.label ?? tr('ams.pressure-advance.selected-preset') })
                    : tr('ams.pressure-advance.preset', { preset: tr('ams.pressure-advance.select-preset-first') })}
                </Typography>
                <FormControl>
                  <FormLabel>{tr('ams.pressure-advance.selected-profile')}</FormLabel>
                  <Select
                    value={selectedPaProfile}
                    placeholder={keepsUnlistedPaProfile && !pressureAdvanceProfilesQuery.isLoading
                      ? tr('ams.pressure-advance.unlisted-profile', { index: selectedPaProfile })
                      : undefined}
                    onChange={(_event, value) => value && setSelectedPaProfile(value)}
                    // An open editor belongs to the selected profile, so the selection stays put until it closes.
                    disabled={!canManagePressureAdvanceProfiles || paEditorMode !== 'idle' || pressureAdvanceProfilesQuery.isLoading || deletePressureAdvanceProfile.isPending}
                    renderValue={(option) => (
                      <Typography level="body-sm" noWrap title={typeof option?.label === 'string' ? option.label : undefined}>
                        {option?.label ?? tr('ams.pressure-advance.default')}
                      </Typography>
                    )}
                    slotProps={{
                      button: {
                        sx: {
                          minWidth: 0,
                          overflow: 'hidden'
                        }
                      }
                    }}
                    sx={{ minWidth: 0 }}
                  >
                    <Option value="default">{tr('ams.pressure-advance.default')}</Option>
                    {pressureAdvanceProfiles.map((profile) => (
                      <Option key={profile.caliIdx} value={String(profile.caliIdx)}>
                        <Typography level="body-sm" noWrap title={pressureAdvanceProfileLabel(profile)}>
                          {pressureAdvanceProfileLabel(profile)}
                        </Typography>
                      </Option>
                    ))}
                  </Select>
                  {!canManagePressureAdvanceProfiles && (
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('ams.pressure-advance.select-bambu-preset')}
                    </Typography>
                  )}
                  {canManagePressureAdvanceProfiles && (
                    <ButtonGroup size="sm" variant="soft" color="neutral" sx={{ alignSelf: 'flex-start', mt: 1 }}>
                      <Button disabled={paEditorMode !== 'idle' || deletePressureAdvanceProfile.isPending || send.isPending} onClick={startCreatingPressureAdvanceProfile}>
                        {tr('ams.pressure-advance.new')}
                      </Button>
                      <Button
                        disabled={!selectedSavedPaProfile || paEditorMode !== 'idle' || deletePressureAdvanceProfile.isPending || send.isPending}
                        onClick={startEditingPressureAdvanceProfile}
                      >
                        {tr('common.edit')}
                      </Button>
                      <Button
                        color="danger"
                        disabled={!selectedSavedPaProfile || paEditorMode !== 'idle' || send.isPending}
                        loading={deletePressureAdvanceProfile.isPending}
                        onClick={() => void requestDeletePressureAdvanceProfile()}
                      >
                        {tr('common.delete')}
                      </Button>
                    </ButtonGroup>
                  )}
                  {paEditorMode === 'idle' && pendingPaChangeText && (
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('ams.pressure-advance.save-applies')}
                    </Typography>
                  )}
                  {/* The delete runs from this dialog, which covers the slot dialog's own error line. */}
                  {error && <Typography level="body-xs" color="danger" sx={{ mt: 0.5 }}>{error}</Typography>}
                  {pressureAdvanceProfilesQuery.isLoading && (
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('ams.pressure-advance.loading')}
                    </Typography>
                  )}
                  {pressureAdvanceProfilesQuery.isError && (
                    <Typography level="body-xs" color="danger" sx={{ mt: 0.5 }}>
                      {(pressureAdvanceProfilesQuery.error as Error).message}
                    </Typography>
                  )}
                  {!pressureAdvanceProfilesQuery.isLoading && !pressureAdvanceProfilesQuery.isError && pressureAdvanceProfiles.length === 0 && (
                    <Typography level="body-xs" textColor="text.tertiary" sx={{ mt: 0.5 }}>
                      {tr('ams.pressure-advance.none-saved')}
                    </Typography>
                  )}
                </FormControl>
                {paEditorMode !== 'idle' && (
                  <>
                    <Divider />
                    <Typography level="title-sm">
                      {isEditingPressureAdvanceProfile ? tr('ams.pressure-advance.edit-profile') : tr('ams.pressure-advance.new-profile')}
                    </Typography>
                    <FormControl error={paNameProblemText !== null}>
                      <FormLabel>{tr('ams.pressure-advance.name')}</FormLabel>
                      <Input
                        value={newPaProfileName}
                        onChange={(event) => setNewPaProfileName(event.target.value)}
                        placeholder={tr('ams.pressure-advance.name-placeholder')}
                        disabled={!canManagePressureAdvanceProfiles || deletePressureAdvanceProfile.isPending || send.isPending}
                      />
                      {paNameProblemText && <FormHelperText>{paNameProblemText}</FormHelperText>}
                    </FormControl>
                    <FormControl error={paKValueProblemText !== null}>
                      <FormLabel>{tr('ams.pressure-advance.k-value')}</FormLabel>
                      <Input
                        type="number"
                        value={newPaProfileKValue}
                        onChange={(event) => setNewPaProfileKValue(event.target.value)}
                        placeholder={slot.k != null ? slot.k.toFixed(3) : '0.020'}
                        slotProps={{ input: { step: 0.001, min: 0, max: MAX_PA_K_VALUE } }}
                        disabled={!canManagePressureAdvanceProfiles || deletePressureAdvanceProfile.isPending || send.isPending}
                      />
                      {paKValueProblemText && <FormHelperText>{paKValueProblemText}</FormHelperText>}
                    </FormControl>
                    <Typography level="body-xs" textColor="text.tertiary">
                      {isEditingPressureAdvanceProfile
                        ? tr('ams.pressure-advance.save-replaces')
                        : tr('ams.pressure-advance.save-creates')}
                    </Typography>
                    <Button
                      size="sm"
                      variant="plain"
                      sx={{ alignSelf: 'flex-end' }}
                      disabled={send.isPending || deletePressureAdvanceProfile.isPending}
                      onClick={cancelEditingPressureAdvanceProfile}
                    >
                      {isEditingPressureAdvanceProfile ? tr('ams.pressure-advance.cancel-edit') : tr('ams.pressure-advance.cancel-new')}
                    </Button>
                  </>
                )}
              </Stack>
            </DialogSection>}
                <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 0.5 }}>
                  <Button variant="plain" color="neutral" onClick={() => void requestCancelTuning()}>
                    {tuningChanged ? tr('common.cancel') : tr('common.close')}
                  </Button>
                  {/* Done keeps the choice for the slot dialog's Save, the only one that writes to the printer. */}
                  {tuningChanged && withDisabledActionReason(
                    <Button disabled={!isPaDraftUsable} onClick={() => setTuningOpen(false)}>{tr('common.done')}</Button>,
                    isPaDraftUsable ? null : tr('ams.pressure-advance.pending-incomplete')
                  )}
                </Stack>
              </Stack>
            </ModalDialog>
          </Modal>

          {hasFilament && supportsFilamentWeightEdit(printerModel) && (
            <SpoolWeightSection
              printerId={printerId}
              printerModel={printerModel}
              status={status}
              amsId={unit.unitId}
              slotId={slot.slot}
              remainPercent={slot.remainPercent}
              totalWeightGrams={slot.totalWeightGrams}
              onUnsentChange={setWeightUnsent}
            />
          )}

          <DialogSection
            title={tr('filament.section.actions')}
            description={tr('ams.slot.heater-target', { temperature: defaultNozzleTemp })}
          >
            <Stack spacing={1.25}>
              <ButtonGroup
                size="sm"
                variant="soft"
                color="neutral"
                sx={{
                  width: '100%',
                  '& > *': {
                    flex: 1,
                    minWidth: 0
                  }
                }}
              >
                {withDisabledActionReason(
                  <Button
                    loading={loadFilament.isPending}
                    disabled={unloadFilament.isPending || !loadFilamentAvailability.allowed}
                    onClick={() => loadFilament.mutate()}
                  >
                    {tr('filament.action.load')}
                  </Button>,
                  unloadFilament.isPending || loadFilament.isPending ? null : loadFilamentAvailability.reason,
                  { fill: true }
                )}
                {withDisabledActionReason(
                  <Button
                    loading={unloadFilament.isPending}
                    disabled={loadFilament.isPending || !unloadFilamentAvailability.allowed}
                    onClick={() => unloadFilament.mutate()}
                  >
                    {tr('filament.action.unload')}
                  </Button>,
                  loadFilament.isPending || unloadFilament.isPending ? null : unloadFilamentAvailability.reason,
                  { fill: true }
                )}
              </ButtonGroup>
              <FilamentChangeProgressPanel status={status} printerModel={printerModel} pendingActionLabel={pendingFilamentActionLabel} {...filamentChangeControls} />
            </Stack>
          </DialogSection>

          {error && <Typography color="danger" level="body-sm">{error}</Typography>}
          <DialogSection title={tr('ams.slot.actions')}>
          <Stack direction="row" spacing={1}>
            {withDisabledActionReason(
              <Button
                variant="soft"
                color="neutral"
                startDecorator={<RefreshRoundedIcon />}
                fullWidth
                loading={rescan.isPending || rescanActive}
                disabled={send.isPending || !rescanAvailability.allowed}
                onClick={() => void requestRescan()}
              >
                {tr('ams.slot.rescan')}
              </Button>,
              rescan.isPending || rescanActive ? null : rescanAvailability.reason,
              { fill: true }
            )}
            {!isBambuSpool && (
              <Button
                variant="soft"
                color="danger"
                startDecorator={<RestartAltRoundedIcon />}
                fullWidth
                loading={resetSlot.isPending}
                disabled={send.isPending}
                onClick={() => void requestResetSlot()}
              >
                {tr('filament.action.reset-slot')}
              </Button>
            )}
          </Stack>
          </DialogSection>
          <Stack direction="row" spacing={1} justifyContent="flex-end" sx={{ pt: 1 }}>
            <Stack direction="row" spacing={1}>
              <Button variant="plain" disabled={send.isPending} onClick={() => void requestClose()}>
                {isBambuSpool ? tr('common.close') : tr('common.cancel')}
              </Button>
              <Button
                loading={send.isPending}
                disabled={(!isBambuSpool && Boolean(compatibilityError)) || deletePressureAdvanceProfile.isPending || !isPaDraftUsable || (canManagePressureAdvanceProfiles && !isPaSelectionSavable)}
                startDecorator={<SaveRoundedIcon />}
                onClick={() => void requestSave()}
              >
                {isBambuSpool ? tr('ams.slot.save-profile') : tr('common.save')}
              </Button>
            </Stack>
          </Stack>
        </Stack>
        </ScrollableDialogBody>
      </ScrollableModalDialog>
    </Modal>
  )
}
