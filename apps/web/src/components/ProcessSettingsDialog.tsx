/**
 * Process (quality) settings editor dialog.
 *
 * Owns the Bambu-faithful process VALUE SPACE: resolving a preset's base config, BambuStudio's
 * conditional visibility/enable rules, its value-coercion clamps, and what counts as changed
 * against a preset, a project's baked overrides, or an object's inherited config. The chrome it
 * renders inside, tabs, search, "Changed only", the footer, belongs to
 * `settings/SettingsCatalogDialog.tsx`, which the filament and machine editors share; this dialog
 * reaches it through a {@link SettingsCatalogAdapter}. The user edits values against the resolved
 * base config; the dialog emits the sparse override map (changed keys) back to the slice dialog and
 * can optionally persist the result as a reusable custom process preset.
 *
 * The catalog's `develop`-tier options are hidden unless developer mode is on
 * (`useEffectiveSlicerDeveloperMode`: the workspace default from the Slicing
 * settings page, optionally overridden per device); the shell applies that gate.
 *
 * Per-object mode (`baseOverlay` present) additionally supports BULK editing, one dialog for a
 * multi-selection of objects or parts (`initialOverridesByMember`): keys the members disagree on
 * render as "Mixed" and, untouched, keep each member's own value on apply. The seed/apply rules
 * live in `lib/processBulkOverrides.ts`.
 */
import { withChosenFeatureMaterials } from '@printstream/shared/three-mf'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FormControl, FormLabel } from '@mui/joy'
import {
  applyProcessConfigDefaults,
  computeProcessFieldStates,
  createProcessConfigAccessor,
  defaultProcessVisibilityContext,
  diffProcessConfig,
  excessPaintDepths,
  getProcessFieldState,
  isNilSettingValue,
  linkedProcessEdits,
  MIXED_NOZZLE_AUTO_PROCESS_KEYS,
  parseStoredProcessSettings,
  processConfigValuesEqual,
  processSettingAdvice,
  processSettingsCatalog,
  PROJECT_ONLY_PROCESS_KEYS,
  resolvedProcessConfigBaselines,
  validateProcessConfig,
  type ProcessSettingOverrides,
  type ProcessVisibilityContext,
  describeSettingsBaseline,
  type ProcessConfig,
  type ResolveProcessConfigResponse,
  type SettingsBaselineOrigin,
  type SlicingPresetSummary
} from '@printstream/shared'
import { useSaveSlicingPreset } from './settings/useSaveSlicingPreset'
import { collectBulkOverridesResult, summarizeBulkOverrides } from '../lib/processBulkOverrides'
import { useEffectiveSlicerDeveloperMode } from '../lib/slicerDeveloperMode'
import { canUpdateProcessPreset } from '../lib/processPresetEditPolicy'
import { useProcessSettingsDraft } from './useProcessSettingsDraft'
import { ProcessPresetPicker } from './library/ProcessPresetPicker'
import { usePromptDialog } from './PromptDialogProvider'
import { SettingsCatalogDialog } from './settings/SettingsCatalogDialog'
import { SettingsBaselineNote } from './settings/SettingsBaselineNote'
import { SUPPORT_MATERIAL_PROMPT_KEYS, useSupportMaterialPrompts } from './settings/useSupportMaterialPrompts'
import { useProcessSettingQuestions } from './settings/useProcessSettingQuestions'
import { resolveWorkspaceProcessConfig } from './workspaceProcessResolver'
import type { SettingsCatalogAdapter } from './settings/settingsCatalogAdapter'
import type { SettingFilamentChoice } from './settings/SettingValueField'
import { tr, trText, useTr } from '../localization/i18n'

export interface ProcessSettingsDialogProps {
  open: boolean
  onClose: () => void
  /** Releases the caller's held catalogue after a successful preset save. */
  onPresetSaved?: () => void | Promise<void>
  slicerTargetId: string
  processProfileId: string
  processProfileName: string
  /** Source library file id; required to resolve project-embedded (`project:`) profiles. */
  sourceFileId?: string | null
  initialOverrides: ProcessSettingOverrides
  /**
   * Per-object BULK editing (a multi-selection): one override map per selected member, in
   * selection order. When present with more than one entry, the dialog seeds from ALL of them:
   * keys the members agree on show their value, keys they disagree on show as "Mixed" and, left
   * untouched, preserve each member's own value on apply (see `lib/processBulkOverrides.ts`).
   * Only meaningful with `baseOverlay` (per-object mode); `initialOverrides` should then be the
   * first member's map for back-compat. Absent, the dialog edits `initialOverrides` exactly.
   */
  initialOverridesByMember?: ReadonlyArray<ProcessSettingOverrides>
  /** Machine context affecting conditional visibility (printer model, flavor). */
  visibilityContext?: Partial<ProcessVisibilityContext>
  /**
   * Selectable process profiles for switching within the dialog (Bambu carry-over). Full
   * summaries so the switcher renders the SAME grouped picker (project/workspace/built-in)
   * as the slice panel's process dropdown.
   */
  profileOptions?: SlicingPresetSummary[]
  /** Commit a draft selection and values on Apply, as one undoable host transition. */
  onProfileChange?: (profileId: string, carryOverrides: ProcessSettingOverrides) => void
  /** Restrict the editable catalog to these keys (per-object overrides expose a subset). */
  allowedKeys?: readonly string[]
  /**
   * Global effective overrides to overlay onto the resolved base. For per-object editing this is
   * the global process overrides, so the object's baseline/reset target is the inherited global
   * config rather than the bare preset.
   */
  baseOverlay?: ProcessSettingOverrides
  /** Title prefix; defaults to "Process settings" (per-object uses "Object settings"). */
  titlePrefix?: string
  /** Search text to open the catalog with, from the cross-catalog settings search. */
  initialQuery?: string
  /**
   * The project's materials for filament-index settings (support/raft base+interface,
   * walls/infill filament): see {@link SettingValueField}. Omitted, those fall back to
   * bare number inputs.
   */
  filamentChoices?: SettingFilamentChoice[]
  /**
   * What the Apply button commits to: a `project` (the 3D editor, where the override is saved
   * with the project) or a one-off `slice` (the print/slice dialog, where it applies to just that
   * slice). Only changes the button wording. Defaults to `slice`.
   */
  /**
   * What the dialog is editing FOR.
   *
   * 'slice' / 'project' edit a slice's config and emit an override map through `onApply`.
   * 'preset' edits the stored preset ITSELF: opened from the slicer-profiles settings, where
   * there is no slice to apply to: the Apply button is hidden and `onApply` is never called, so
   * the only ways out are Save as preset, Update preset (custom presets only, via
   * `canEditOriginal`) and Cancel. That mirrors BambuStudio, where editing a SYSTEM preset can
   * only ever produce a new user preset.
   */
  applyScope?: 'project' | 'slice' | 'preset'
  /**
   * The preset being edited is the user's own, so it can be updated IN PLACE. False/absent for a
   * built-in, which mirrors BambuStudio: a system preset is editable but can only be saved as a
   * new user preset. Matches `FilamentSettingsDialogProps.canEditOriginal`.
   */
  canEditOriginal?: boolean
  /** Host storage/permission policy for any active draft, rather than only the opening preset. */
  canUpdateProfile?: (profileId: string) => boolean
  /**
   * How the dialog resolves a preset's base config. Defaults to the WORKSPACE route
   * (`/api/slicing/profiles/resolve-process`). The public 3MF editor passes an anonymous resolver
   * (built-in presets via `/api/public/slicing/...`; project presets from the in-tab 3MF), so it can
   * run with no workspace. Additive: omitting it preserves the exact library behaviour.
   */
  resolveConfig?: ProcessConfigResolver
  /**
   * Omitted for `applyScope: 'preset'`, which has nothing to apply to.
   *
   * `meta.clearedKeys` names keys the user RESET (relevant to per-object bulk editing, where the
   * caller merges per member: assign `overrides`, delete `clearedKeys`, and leave everything else,
   * the untouched "Mixed" keys: alone). Single-target callers may ignore it: there `overrides`
   * is the complete final map, so replacement is equivalent.
   */
  onApply?: (overrides: ProcessSettingOverrides, meta: { clearedKeys: string[] }) => void
}

/** Resolves a preset's base config for the dialog. See {@link ProcessSettingsDialogProps.resolveConfig}. */
export type ProcessConfigRequest = {
  processProfileId: string
  targetId: string | null
  sourceFileId: string | null
  /** An archived version of that file, by its `uploadedAt`; absent for the current one. */
  sourceFileUploadedAt?: string | null
}

export interface ProcessConfigResolver {
  (request: ProcessConfigRequest): Promise<ResolveProcessConfigResponse>
  /** The source remains loaded across engine switches, like Studio's edited preset collection. */
  resolveSource?: (request: ProcessConfigRequest) => Promise<ResolveProcessConfigResponse>
  /** Synchronous loaded values for material-removal/reorder transactions. Never starts a lookup. */
  peekSource?: (profileId: string) => ResolveProcessConfigResponse | undefined
}

export default function ProcessSettingsDialog(props: ProcessSettingsDialogProps): JSX.Element {
  const { open, onClose, slicerTargetId, processProfileId, processProfileName, sourceFileId, initialOverrides, initialOverridesByMember, profileOptions, onProfileChange, allowedKeys, baseOverlay, titlePrefix, filamentChoices, applyScope = 'slice', canEditOriginal, initialQuery, resolveConfig, onApply } = props
  const draft = useProcessSettingsDraft({ open, profileId: processProfileId, overrides: initialOverrides, onProfileChange, onApply })
  const saveSlicingPreset = useSaveSlicingPreset(props.onPresetSaved)
  const activeProfileId = draft.profileId
  const activeOverrides = draft.overrides
  const activeProfileName = profileOptions?.find((profile) => profile.id === activeProfileId)?.name ?? processProfileName
  const mayUpdatePreset = canUpdateProcessPreset({
    activeProfileId,
    originalProfileId: processProfileId,
    canEditOriginal,
    canUpdateProfile: props.canUpdateProfile
  })
  const allowedKeySet = useMemo(() => (allowedKeys ? new Set(allowedKeys) : null), [allowedKeys])
  const isKeyAllowed = (key: string): boolean => allowedKeySet === null || allowedKeySet.has(key)
  // Reveal BambuStudio's develop-tier options only when developer mode is on (workspace
  // default, optionally overridden per device: see useEffectiveSlicerDeveloperMode). The shell
  // applies the tier gate itself; this only tells it which mode it is in.
  const showDeveloperOptions = useEffectiveSlicerDeveloperMode()
  // `baseConfig` is the preset baseline (reset target); `sliceBase` is the effective config the
  // slicer merges overrides onto (equal to baseConfig for installed presets, but the 3MF's
  // already-overridden config for a project profile). `bakedKeys` marks 3MF overrides whose
  // baseline value could not be resolved, so they still read as modified.
  const [baseConfig, setBaseConfig] = useState<ProcessConfig | null>(null)
  const [sliceBase, setSliceBase] = useState<ProcessConfig>({})
  // The baseline preset's OWN parent, for the emphasis-only third state. Null until resolved.
  const [parentBaseline, setParentBaseline] = useState<ProcessConfig | null>(null)
  const [bakedKeys, setBakedKeys] = useState<Set<string>>(new Set())
  /**
   * False when the response carried no `baseConfig`: the named preset is not installed, so the
   * baseline is a copy of the profile's own values and a value diff can only ever be empty. The
   * declared record is then the only evidence of a change there is.
   */
  const [baselineResolved, setBaselineResolved] = useState(true)
  /**
   * What the change markers ended up being measured against, straight from the resolver. Held here
   * rather than taken as a prop so the caveat can never disagree with the config it describes, a
   * host computing it separately answered per PRESET while the resolver answers per REQUEST.
   */
  const [baselineOrigin, setBaselineOrigin] = useState<SettingsBaselineOrigin | undefined>(undefined)
  const [config, setConfig] = useState<ProcessConfig>({})
  // PER-OBJECT mode (baseOverlay present): the keys EXPLICITLY set as per-object overrides, tracked
  // apart from value equality. BambuStudio lists a per-object setting as "set" whenever it is present
  // in the object's config, even if its value matches the inherited one (it still PINS the value
  // against later global changes). We mirror that: an explicit override is shown (bold), counted, and
  // resettable (reset REMOVES it) regardless of whether its value differs. Unused in global mode
  // (empty), where overrides are the value-diff, so global behaviour is unchanged.
  const perObjectMode = Boolean(baseOverlay)
  const [explicitKeys, setExplicitKeys] = useState<Set<string>>(new Set())
  // BULK per-object mode (several members): keys the members disagree on. Shown as "Mixed";
  // editing one makes it uniform (leaves this set), resetting clears it from every member.
  const [mixedKeys, setMixedKeys] = useState<Set<string>>(new Set())
  // The explicit-key union AT LOAD, so apply can name the keys the user reset (`clearedKeys`).
  const [initialSetKeys, setInitialSetKeys] = useState<Set<string>>(new Set())
  /** Whether this dialog edits several members at once (enables the "Mixed" affordances). */
  const bulkSelection = (initialOverridesByMember?.length ?? 0) > 1
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [corrections, setCorrections] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const { promptText } = usePromptDialog()
  // Re-renders on a language change; the text below calls the module-level `tr`, so the settings
  // load effect does not refetch when the language changes.
  useTr()

  // Callers pass `visibilityContext` as a fresh object literal each render (e.g. the editor:
  // `visibilityContext={{ ...perObject.visibilityContext, isGlobalConfig: false }}`), so identity-
  // keying this memo would recompute it, and the expensive `computeProcessFieldStates` below, on
  // every parent render while the dialog is open. Content-key it instead (mirrors `baseOverlayKey`).
  const visibilityContextKey = JSON.stringify(props.visibilityContext ?? null)
  const context: ProcessVisibilityContext = useMemo(
    () => ({ ...defaultProcessVisibilityContext, ...props.visibilityContext }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- content-keyed; read live value inside.
    [visibilityContextKey]
  )
  // The support-material prompts after a support filament setting changes; see the hook.
  const offerSupportMaterialPrompt = useSupportMaterialPrompts(filamentChoices, context.printerModel || null)

  const askSettingQuestion = useProcessSettingQuestions()

  // Callers pass `baseOverlay`/`initialOverrides` as fresh object literals each render (e.g.
  // the per-part dialog: `baseOverlay={{ ...globalOverrides, ...objectOverrides }}`). Keying
  // the load effect on their identity would re-resolve the process config on every parent
  // re-render: flashing "Loading…" and resetting the form mid-edit. Depend on a stable
  // content hash instead so it reloads only when the values actually change.
  const baseOverlayKey = JSON.stringify(baseOverlay ?? null)
  const initialOverridesKey = JSON.stringify(initialOverridesByMember ?? activeOverrides ?? null)

  useEffect(() => {
    if (!open || !activeProfileId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setBaseConfig(null)
    // Same shape as the filament dialog's default branch, and it is what type-checks that the
    // workspace resolver still satisfies the seam a host may replace.
    const resolve = (resolveConfig ?? resolveWorkspaceProcessConfig)({
      processProfileId: activeProfileId,
      targetId: slicerTargetId || null,
      sourceFileId: sourceFileId || null
    })
    resolve
      .then((response) => {
        if (cancelled) return
        const { effective, baseline, parentBaseline } = resolvedProcessConfigBaselines(response)
        if (baseOverlay) {
          // Per-object: the object inherits the global effective config (profile + global
          // overrides); that is both the slice base and the reset target.
          const globalEffective = applyProcessConfigDefaults({ ...effective, ...baseOverlay })
          setSliceBase(globalEffective)
          setBaseConfig(globalEffective)
          // A per-object override is measured against the OBJECT's inherited config, which has no
          // "parent preset" of its own: the distinction does not apply here.
          setParentBaseline(null)
          setBakedKeys(new Set())
          // Per-object: the inherited config IS the baseline, so it always resolves.
          setBaselineResolved(true)
          // Every key a member explicitly overrides is "set", value-matching or not. With several
          // members the form seeds from ALL of them: agreed keys carry their value, disagreements
          // become "Mixed" (holding the inherited value so field-state computation stays sane).
          const seed = summarizeBulkOverrides(
            (initialOverridesByMember && initialOverridesByMember.length > 0 ? initialOverridesByMember : [initialOverrides])
              .map(parseStoredProcessSettings)
          )
          setExplicitKeys(new Set(seed.explicitKeys))
          setInitialSetKeys(new Set(seed.explicitKeys))
          setMixedKeys(seed.mixedKeys)
          setConfig({ ...globalEffective, ...seed.uniformOverrides })
        } else {
          setSliceBase(effective)
          setBaseConfig(baseline)
          setParentBaseline(parentBaseline)
          setBakedKeys(new Set(response.overriddenKeys))
          setBaselineResolved(response.baselineResolved !== false)
          setBaselineOrigin(response.baselineOrigin)
          setExplicitKeys(new Set())
          setMixedKeys(new Set())
          setInitialSetKeys(new Set())
          setConfig({ ...effective, ...activeOverrides })
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : tr('slicing.process-settings.load-failed'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
    // baseOverlay/initialOverrides are read inside but keyed by their JSON content above so
    // an unstable object identity from the caller doesn't re-fire this on every render.
    // baseOverlay/initialOverrides are read inside but keyed by their JSON content above so an
    // unstable object identity from the caller doesn't re-fire this on every render. `resolveConfig`
    // must be a STABLE reference (the host memoizes it), or this reloads every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeProfileId, slicerTargetId, sourceFileId, initialOverridesKey, baseOverlayKey, resolveConfig])

  const fieldStates = useMemo(() => computeProcessFieldStates(config, context), [config, context])
  const accessor = useMemo(() => createProcessConfigAccessor(config), [config])
  // Announced while editing and applied on the way out: see `excessPaintDepths` for why not per edit.
  // An object has no paint depth of its own, and with mixed nozzle sizes the engine picks it.
  const paintDepthLimits = useMemo(
    () => perObjectMode || context.mixesNozzleSizes ? {} : excessPaintDepths(config),
    [config, context.mixesNozzleSizes, perObjectMode]
  )

  /**
   * True when this project/session changed the key relative to the preset in use.
   *
   * The value must actually DIFFER from the preset, the same test the reset affordance uses, so a
   * key marked modified can always be reset and "Reset all" always clears the marks. BambuStudio
   * agrees: its modified marker is `PresetCollection::dirty_options`, a value diff against the
   * selected preset. The declared record decides which of the file's values SURVIVE loading
   * (`update_non_diff_values_to_base_config`), not what counts as changed.
   *
   * The exception is a preset that did not resolve (`baselineResolved` false): there is nothing to
   * diff against, so the record is the only evidence of a change and is taken at its word.
   * Declared here (before `pageHasContent`) so the tab-visibility and "changed only" filter can use it.
   */
  const isModified = (key: string): boolean => {
    if (baseConfig === null) return false
    // A per-object key that is explicitly set counts as modified even when its value matches the
    // inherited one (see `explicitKeys`), it is still an override.
    if (perObjectMode && explicitKeys.has(key)) return true
    const option = processSettingsCatalog.options[key]
    if (!baselineResolved) return bakedKeys.has(key) || !processConfigValuesEqual(sliceBase[key], config[key], option)
    if (processConfigValuesEqual(baseConfig[key], config[key], option)) return false
    return true
  }

  /** True when a key's VALUE differs from the baseline (the orange "changed" state, vs the plain
   * "explicitly set" bold). Distinct from {@link isModified}, which also flags value-matching
   * per-object overrides. */
  const isValueChanged = (key: string): boolean =>
    baseConfig !== null && !processConfigValuesEqual(baseConfig[key], config[key], processSettingsCatalog.options[key])

  /**
   * An override the PRESET itself carries relative to its parent: emphasis only, never counted and
   * never caught by "changed only". BambuStudio keeps this as a separate question from "modified"
   * (`current_different_from_parent_options` vs `current_dirty_options`), in a single non-virtual
   * `Tab::update_changed_ui` that every preset type shares, so this matches the material dialog's
   * `isPresetOverride` rather than being a process-specific idea.
   */
  const isPresetOverride = (key: string): boolean =>
    parentBaseline !== null && baseConfig !== null
    && !processConfigValuesEqual(parentBaseline[key], baseConfig[key], processSettingsCatalog.options[key])

  /**
   * What a changed value replaced. A project change is measured against the preset; an override the
   * preset carries is measured against its parent, so the hover names which baseline it is showing
   * rather than leaving "original" ambiguous between the two.
   */
  const originalOf = (key: string): { value: string; label: string } | null => {
    const asText = (value: string | string[] | undefined): string | null => {
      if (Array.isArray(value)) {
        const parts = value.map((entry) => String(entry ?? ''))
        const text = parts.every((entry) => entry === parts[0]) ? (parts[0] ?? '') : parts.join(' / ')
        return text === '' ? null : text
      }
      return value === undefined || value === '' ? null : String(value)
    }
    if (isValueChanged(key)) {
      const value = asText(baseConfig?.[key])
      return value === null ? null : { value, label: tr('slicing.process-settings.preset-value') }
    }
    if (isPresetOverride(key)) {
      const value = asText(parentBaseline?.[key])
      return value === null ? null : { value, label: tr('slicing.process-settings.inherited-value') }
    }
    return null
  }

  /**
   * Whether a key renders at all: allowed by the per-object subset, and not hidden by the
   * conditional engine (a setting whose controlling toggle is off). Developer-tier gating and the
   * search/changed filters are the shell's job, this is the part only this dialog can answer.
   */
  const isKeyVisible = (key: string): boolean =>
    isKeyAllowed(key) && getProcessFieldState(fieldStates.states, key).visible

  // The settings as of the last edit, for answers that arrive after others were made.
  const latestConfigRef = useRef(config)
  latestConfigRef.current = config

  const commit = (next: ProcessConfig, editedKey?: string) => {
    // Apply BambuStudio's deterministic value clamps after each edit.
    const issues = validateProcessConfig(next, {
      nozzleDiameter: editedKey === 'layer_height' ? context.nozzleDiameter : null,
      defaults: baseConfig
    })
    if (issues.length > 0) {
      const fixed = { ...next }
      for (const issue of issues) {
        for (const [key, value] of Object.entries(issue.fix)) fixed[key] = value
      }
      latestConfigRef.current = fixed
      setConfig(fixed)
      setCorrections(issues.map((issue) => trText(issue.message)))
    } else {
      latestConfigRef.current = next
      setConfig(next)
      setCorrections([])
    }
  }

  // Editing a per-object value makes that key an explicit override (it stays set until reset, even
  // if edited back to the inherited value): BambuStudio's model. Editing also resolves a "Mixed"
  // key: the typed value now applies uniformly to every member.
  const markExplicit = (key: string) => {
    if (!perObjectMode) return
    setExplicitKeys((prev) => prev.has(key) ? prev : new Set(prev).add(key))
    setMixedKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }

  /**
   * Adds changes to the config with the settings that follow them, pinning each on an object the same
   * way a typed value is. An object only holds a subset, so it only takes what it can keep.
   */
  const commitChanges = (current: ProcessConfig, changes: ProcessConfig, editedKey?: string): ProcessConfig => {
    const changed = { ...current, ...changes }
    const linked = Object.assign({}, ...Object.keys(changes).map((key) => linkedProcessEdits(key, changed))) as ProcessConfig
    const kept = Object.fromEntries(Object.entries({ ...linked, ...changes }).filter(([key]) => isKeyAllowed(key)))
    for (const key of Object.keys(kept)) markExplicit(key)
    const next = { ...current, ...kept }
    commit(next, editedKey)
    return next
  }

  /**
   * The settings as each selected object has them. The form shows an inherited value for a setting they
   * disagree on, which may be none of theirs, so a question about it has to look at each.
   */
  const memberConfigs = (shown: ProcessConfig, editedKey: string): ProcessConfig[] => {
    const stillMixed = [...mixedKeys].filter((key) => key !== editedKey)
    if (!bulkSelection || stillMixed.length === 0) return [shown]
    return (initialOverridesByMember ?? []).map((member) => {
      const stored = parseStoredProcessSettings(member)
      return { ...shown, ...Object.fromEntries(stillMixed.flatMap((key) => stored[key] === undefined ? [] : [[key, stored[key]]])) }
    })
  }

  // Apply waits for an open question, whose answer may still change what would be applied. An edit made
  // meanwhile is judged once that answer is in, since the answer may have settled it.
  const questionOpenRef = useRef(false)
  const waitingQuestionsRef = useRef<Array<{ key: string; previous: ProcessConfig }>>([])
  const askAbout = (key: string, previous: ProcessConfig) => {
    if (questionOpenRef.current) {
      waitingQuestionsRef.current.push({ key, previous })
      return
    }
    for (const member of memberConfigs(latestConfigRef.current, key)) {
      const asked = askSettingQuestion({
        edit: { key, config: member, previous, defaults: baseConfig, printerModel: context.printerModel },
        isKeyAllowed,
        onAnswer: (changes) => commitChanges(latestConfigRef.current, changes)
      })
      if (!asked) continue
      questionOpenRef.current = true
      void asked.finally(() => {
        questionOpenRef.current = false
        // The first of these that still conflicts opens its question, and the rest wait again.
        const waiting = waitingQuestionsRef.current
        waitingQuestionsRef.current = []
        for (const edit of waiting) askAbout(edit.key, edit.previous)
      })
      return
    }
  }

  // A number is typed digit by digit, so it is only judged once the field is left.
  const typedEditRef = useRef<{ key: string; previous: ProcessConfig } | null>(null)
  useEffect(() => {
    typedEditRef.current = null
    waitingQuestionsRef.current = []
  }, [open])
  const finishTypedEdit = (key: string) => {
    const typed = typedEditRef.current
    typedEditRef.current = null
    if (typed?.key !== key) return
    const isSame = processConfigValuesEqual(typed.previous[key], latestConfigRef.current[key], processSettingsCatalog.options[key])
    if (!isSame) askAbout(key, typed.previous)
  }

  /** What the field shows. An object may set only some nozzles, so there it is the first value it has. */
  const shownValue = (key: string): string => {
    const current = config[key]
    if (!perObjectMode || !Array.isArray(current)) return accessor.str(key)
    return current.find((value) => !isNilSettingValue(value)) ?? accessor.str(key)
  }

  /** A setting's value with the field's one number in it. */
  const withScalar = (key: string, scalar: string): string | string[] => {
    const current = config[key]
    if (!Array.isArray(current)) return scalar
    if (!perObjectMode) return [scalar, ...current.slice(1)]
    // One field stands for every nozzle the object sets itself. BambuStudio leaves the others nil, which
    // means they follow the project, and filling them in would pin them.
    const setsNone = current.every((value) => isNilSettingValue(value))
    return current.map((value) => isNilSettingValue(value) && !setsNone ? value : scalar)
  }

  const setScalar = (key: string, scalar: string) => {
    const next = commitChanges(config, { [key]: withScalar(key, scalar) }, key)
    if (SUPPORT_MATERIAL_PROMPT_KEYS.includes(key)) {
      void offerSupportMaterialPrompt({
        key,
        previousConfig: config,
        config: next,
        defaults: baseConfig,
        isKeyAllowed,
        commit: (accepted) => commitChanges(latestConfigRef.current, Object.fromEntries(
          Object.entries(accepted).filter(([changed, entry]) => entry !== next[changed])
        )),
        // On an object, going back means inheriting again, not pinning the inherited values.
        reset: perObjectMode ? (keys) => resetKeys(keys, latestConfigRef.current) : undefined
      })
      return
    }
    const type = processSettingsCatalog.options[key]?.type
    if (type === 'bool' || type === 'enum') askAbout(key, config)
    else if (typedEditRef.current?.key !== key) typedEditRef.current = { key, previous: config }
  }

  /**
   * Reverts settings to their resolved system value (BambuStudio "back to system value"). On an object
   * that REMOVES the override (it goes back to inheriting), even when its value already matched, and on
   * a "Mixed" key it does so for every member.
   */
  const resetKeys = (keys: readonly string[], current: ProcessConfig = config) => {
    if (!baseConfig) return
    const next = { ...current }
    for (const key of keys) {
      if (baseConfig[key] === undefined) delete next[key]
      else next[key] = baseConfig[key]
    }
    // Settings that followed the edit follow it back, unless they are being reset themselves.
    const followers = Object.fromEntries(keys.flatMap((key) => Object.entries(linkedProcessEdits(key, next)))
      .filter(([key]) => !keys.includes(key) && isKeyAllowed(key)))
    for (const [key, value] of Object.entries(followers)) {
      const inherited = perObjectMode ? baseConfig[key] : value
      if (inherited !== undefined) next[key] = inherited
    }
    if (perObjectMode) {
      const reset = new Set([...keys, ...Object.keys(followers)])
      const without = (previous: Set<string>) => new Set([...previous].filter((key) => !reset.has(key)))
      setExplicitKeys(without)
      setMixedKeys(without)
    }
    commit(next)
    // Going back can bring a conflict back, so it is judged like any other edit.
    for (const key of keys) askAbout(key, current)
  }

  /** True when a key can be reset, a value differs from the baseline, OR (per-object) it is an
   * explicit override that reset would remove even though its value matches. */
  const canReset = (key: string): boolean => {
    if (baseConfig === null) return false
    if (perObjectMode && explicitKeys.has(key)) return true
    return isValueChanged(key)
  }

  /**
   * Differs from what is SAVED, an edit made in this session, as opposed to an override the preset
   * already carries relative to its parent. BambuStudio colours only the former (Tab.cpp
   * `update_changed_ui`: a value equal to the last saved one takes the default text colour, a value
   * differing from it takes `m_modified_label_clr`).
   */
  const isUnsaved = (key: string): boolean =>
    !processConfigValuesEqual(sliceBase[key], config[key], processSettingsCatalog.options[key])

  /**
   * The overrides to emit. Per-object mode preserves EVERY explicitly-set key (even one whose value
   * matches the inherited config), so a value-matching pin survives an apply instead of being
   * dropped by the value-diff, while still-mixed keys are emitted in NEITHER set, which is what
   * lets each member keep its own value. Global mode emits the value-diff relative to the slice
   * base so baked-but-untouched keys aren't re-sent.
   */
  const computeAppliedOverrides = (): { overrides: ProcessSettingOverrides; clearedKeys: string[] } => {
    if (perObjectMode) {
      return collectBulkOverridesResult({ config, explicitKeys, mixedKeys, initialSetKeys })
    }
    return { overrides: diffProcessConfig(sliceBase, { ...config, ...paintDepthLimits }), clearedKeys: [] }
  }

  const handleApply = () => {
    if (!baseConfig || questionOpenRef.current) return
    const result = computeAppliedOverrides()
    draft.apply(result.overrides, { clearedKeys: result.clearedKeys })
    onClose()
  }

  /** Reverts every setting to the preset baseline (BambuStudio "reset to default"). In bulk
   * per-object mode that clears every member's overrides, mixed ones included. */
  const handleResetAll = () => {
    if (!baseConfig) return
    setConfig({ ...baseConfig })
    setExplicitKeys(new Set())
    setMixedKeys(new Set())
    setCorrections([])
  }

  /** Save the edited process as a preset. `overwrite` updates the original custom preset in place. */
  const savePreset = async (name: string, overwrite: boolean) => {
    if (questionOpenRef.current) return
    setSaving(true)
    setError(null)
    try {
      const presetConfig: Record<string, string | string[]> = withChosenFeatureMaterials({ ...config, ...paintDepthLimits, name, type: 'process' })
      for (const key of PROJECT_ONLY_PROCESS_KEYS) delete presetConfig[key]
      await saveSlicingPreset({ kind: 'process', name, overwrite, config: presetConfig }, () => {
        const result = computeAppliedOverrides()
        draft.apply(result.overrides, { clearedKeys: result.clearedKeys })
        onClose()
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('slicing.process-settings.save-failed'))
    } finally {
      setSaving(false)
    }
  }

  const handleSaveAsPreset = async () => {
    if (!baseConfig || questionOpenRef.current) return
    const name = await promptText({
      title: tr('slicing.process-settings.save-as-title'),
      label: tr('slicing.process-settings.preset-name'),
      initialValue: tr('slicing.process-settings.custom-name', { name: activeProfileName }),
      confirmLabel: tr('slicing.process-settings.save-preset')
    })
    if (!name || !name.trim()) return
    await savePreset(name.trim(), false)
  }

  const handleUpdateOriginal = async () => {
    if (!baseConfig || !mayUpdatePreset) return
    await savePreset(activeProfileName, true)
  }

  /**
   * Everything the shared shell needs that only this dialog can answer: how to read and write a
   * value (element 0 of a per-variant vector, as BambuStudio's process tab does), and what each of
   * the change states means here.
   */
  const adapter: SettingsCatalogAdapter = {
    columnsFor: (key) => {
      const option = processSettingsCatalog.options[key]
      if (!option) return []
      return [{
        id: key,
        settingKey: key,
        value: shownValue(key),
        enabled: getProcessFieldState(fieldStates.states, key).enabled,
        enumRestriction: fieldStates.enumRestrictions.get(key),
        mixed: mixedKeys.has(key),
        fixedText: context.mixesNozzleSizes && MIXED_NOZZLE_AUTO_PROCESS_KEYS.has(key)
          ? { label: tr('settings.value.auto'), tooltip: tr('settings.value.auto-nozzle-size') }
          : undefined,
        onChange: (value) => setScalar(key, value),
        onEditFinished: () => finishTypedEdit(key)
      }]
    },
    isModified,
    isUnsaved,
    // The FIELD marks any value differing from the preset baseline, while the LINE marks only what
    // this session changed relative to the effective slice base, a 3MF's baked overrides sit
    // between the two, and collapsing them would either hide a real deviation or colour one the
    // user did not make.
    isFieldChanged: isValueChanged,
    isPresetOverride,
    canReset,
    onReset: (key) => resetKeys([key]),
    originalOf,
    // The per-object "set, but matching what it inherits" state: an explicit pin with no value
    // difference to show, which is still resettable. Three flavours behind the one dot, each
    // naming what reset will do.
    lineMarker: (keys) => {
      if (!perObjectMode) return null
      if (!keys.some((key) => isModified(key))) return null
      if (keys.some((key) => isValueChanged(key))) return null
      if (keys.some((key) => mixedKeys.has(key))) {
        return { tooltip: tr('slicing.process-settings.marker-mixed') }
      }
      return {
        tooltip: bulkSelection
          ? tr('slicing.process-settings.marker-bulk')
          : tr('slicing.process-settings.marker-object')
      }
    }
  }

  const header = (
    <>
      {profileOptions && profileOptions.length > 1 && onProfileChange && (
        <FormControl size="sm" sx={{ mt: 1 }}>
          <FormLabel>{tr('slicing.process-settings.preset')}</FormLabel>
          {/* Same grouped/sorted picker as the slice panel's process dropdown, so the two
              surfaces present the catalog identically (groups, ordering, tooltips). */}
          <ProcessPresetPicker
            profiles={profileOptions}
            value={profileOptions.find((profile) => profile.id === activeProfileId) ?? null}
            targetId={slicerTargetId || null}
            sourceFileId={sourceFileId}
            overrides={activeOverrides}
            effectiveConfig={config}
            disabled={loading || baseConfig === null}
            resolveConfig={resolveConfig}
            modified={Object.keys(config).some(isModified)}
            onChange={draft.chooseProfile}
          />
        </FormControl>
      )}
      {(() => {
        // Rendered from the resolver's own report, so the caveat and the config it describes can
        // never disagree.
        const note = loading || error ? null : describeSettingsBaseline(baselineOrigin, 'process')
        return note ? <SettingsBaselineNote note={note} /> : null
      })()}
    </>
  )

  return (
    <SettingsCatalogDialog
      open={open}
      onClose={onClose}
      catalog={processSettingsCatalog}
      initialQuery={initialQuery}
      titlePrefix={titlePrefix ?? tr('slicing.process-settings.title')}
      presetName={activeProfileName}
      header={header}
      loading={loading}
      loadingLabel={tr('slicing.process-settings.loading')}
      error={error}
      ready={baseConfig !== null}
      showDeveloperOptions={showDeveloperOptions}
      isKeyVisible={isKeyVisible}
      adapter={adapter}
      corrections={[
        ...corrections,
        ...Object.entries(paintDepthLimits).map(([key, layers]) => tr('process.advice.paint-depth', {
          setting: processSettingsCatalog.options[key]?.label ?? key,
          layers: String(layers)
        })),
        ...processSettingAdvice(config, context).map((advice) => trText(advice))
      ]}
      filamentChoices={filamentChoices}
      actions={{
        onResetAll: handleResetAll,
        onCancel: onClose,
        saving,
        /*
          PER-OBJECT mode has no preset destination: the edit is a SUBSET of keys layered on the
          project's process (`allowedKeys` + `baseOverlay`), so "save as preset" would mint a full
          process preset silently carrying the whole inherited config. With one destination left,
          naming it ("Apply to this project") implies a choice that does not exist: the title
          already says whose settings these are ("Object settings: <name>").
        */
        onUpdatePreset: !perObjectMode && mayUpdatePreset ? () => void handleUpdateOriginal() : undefined,
        onSaveAsPreset: perObjectMode ? undefined : () => void handleSaveAsPreset(),
        apply: applyScope === 'preset' ? undefined : {
          label: perObjectMode ? tr('common.apply') : applyScope === 'project' ? tr('slicing.process-settings.apply-project') : tr('slicing.process-settings.apply-slice'),
          onApply: handleApply
        }
      }}
    />
  )
}
