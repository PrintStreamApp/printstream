/**
 * Owns the ordered queue and commit of staged models with retained source colours. Each model's
 * geometry, colour paint, and the materials and mixes made for it form one gesture and one history
 * frame. EditorView supplies the geometry commit functions and renders SourceColorImportDialog.
 */
import { tr } from '../../localization/i18n'
import { useCallback, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { StagedImport } from '@printstream/shared'
import { buildImportedColorPaint, parseStlMesh } from '@printstream/shared/three-mf'
import type { FilamentOption } from '../../components/library/PlateGcodeSections'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { toast } from '../../lib/toast'
import type { EditorImportStore } from './lib/editorImportStore'
import type { SourceColorPaintCommit } from './lib/editorGeometryReplacement'
import { buildMixedFilamentComponentOptions } from '../../components/library/mixedMaterialOptions'
import { positionsAfterAdding } from '../../components/library/mixedMaterialSlots'
import type { EditorState } from './lib/editorModel'
import { reorderEditorMaterials } from './lib/materialReplacement'
import { canPreviewSourceColors } from './lib/sourceColorPreview'
import { planSourceColorImport, shouldMapSourceColors, splitSourceColorPaintByPart,
  type SourceColorImportChoice, type SourceColorMaterial } from './lib/sourceColorImport'

export interface PendingSourceColorImport {
  staged: StagedImport
  mesh: ReturnType<typeof parseStlMesh>
  sourceColors: Float32Array
  sourceColorMode: NonNullable<StagedImport['sourceColorMode']>
  /** `scale` turns a model drawn in inches or metres into millimetres. */
  target: { kind: 'add'; scale?: number } | { kind: 'replace'; key: string }
}

type CommitImport = (
  staged: StagedImport,
  sourceColorPaint?: SourceColorPaintCommit,
  options?: { recordHistory?: boolean; scale?: number }
) => boolean

type CommitReplacement = (
  key: string,
  staged: StagedImport,
  sourceColorPaint?: SourceColorPaintCommit,
  options?: { recordHistory?: boolean }
) => boolean

interface SourceColorImportOptions {
  importStore: EditorImportStore
  filaments: readonly FilamentOption[]
  materialOptionIds: Readonly<Record<number, string>> | null
  onAddFilament?: SliceSettingsController['onAddFilament']
  /**
   * The slice settings, for making mixes of the project's materials. Absent on a host without them,
   * where colours can only take existing materials.
   */
  mixSource?: Pick<SliceSettingsController, 'projectFilaments' | 'materialOptions' | 'filamentMaterialOptionIds'
    | 'filamentMaterialTypeFilters' | 'filamentColors' | 'materialNozzleSizes' | 'fileMaterialTypes' | 'fileMaterialOpacities' | 'nextMaterialId'
    | 'onUpsertMixedFilament'>
  recordCombinedHistory: () => void
  setState: Dispatch<SetStateAction<EditorState | null>>
  addStagedImport: CommitImport
  replaceWithStagedRef: MutableRefObject<CommitReplacement>
}

/** Return the pending dialog data and its source-colour staging and commit actions. */
export function useEditorSourceColorImport(options: SourceColorImportOptions) {
  const {
    importStore, filaments, materialOptionIds, onAddFilament, mixSource,
    recordCombinedHistory, setState, addStagedImport, replaceWithStagedRef
  } = options
  const [queue, setQueue] = useState<PendingSourceColorImport[]>([])
  const pending = queue[0] ?? null
  // A batch may stage another coloured model while the first dialog is open. Preserve each
  // choice and advance only its head; overwriting pending would silently lose earlier models.
  const advance = useCallback(() => setQueue((current) => current.slice(1)), [])
  const canAppend = Boolean(onAddFilament && filaments.some((option) => materialOptionIds?.[option.id] != null))

  // The slice settings object, and some of its fields, are rebuilt on every render. The dialog
  // resets its choices when its materials change, so what it is given may only change with the
  // CONTENT of the material list. The comparison is skipped while no dialog is open.
  const mixSourceRef = useRef(mixSource)
  mixSourceRef.current = mixSource
  const mixSignature = pending && mixSource ? JSON.stringify([
    mixSource.projectFilaments,
    mixSource.filamentMaterialOptionIds,
    mixSource.filamentMaterialTypeFilters,
    mixSource.filamentColors,
    mixSource.materialNozzleSizes?.byId ?? null,
    mixSource.fileMaterialTypes ?? null, mixSource.fileMaterialOpacities ?? null,
    mixSource.materialOptions.map((option) => [option.id, option.materialType, option.material])
  ]) : ''

  /** The project's materials, each mix with what it is made of. */
  const materials = useMemo<SourceColorMaterial[]>(() => filaments.map((filament) => ({
    ...filament,
    mix: mixSourceRef.current?.projectFilaments
      .find((entry) => entry.projectFilamentId === filament.id)?.mixedFilament ?? null
    // `mixSignature` stands for the slice settings read through the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [filaments, mixSignature])

  /** The physical materials a new mix can be made of; empty where mixes cannot be added. */
  const mixComponents = useMemo(() => {
    const source = mixSourceRef.current
    if (!source || mixSignature === '') return []
    return buildMixedFilamentComponentOptions({
      projectFilaments: source.projectFilaments,
      materialOptions: source.materialOptions,
      materialOptionIds: source.filamentMaterialOptionIds,
      materialTypeFilters: source.filamentMaterialTypeFilters,
      colors: source.filamentColors,
      nozzleSizes: source.materialNozzleSizes?.byId ?? null,
      fileTypes: source.fileMaterialTypes,
      fileOpacities: source.fileMaterialOpacities
    })
  }, [mixSignature])
  const onUpsertMixedFilament = mixSource?.onUpsertMixedFilament

  /** Pause a staged model for mapping when it carries source appearance. */
  const queueSourceColorMapping = useCallback(async (
    staged: StagedImport,
    target: PendingSourceColorImport['target']
  ): Promise<boolean> => {
    const sourceColorMode = staged.sourceColorMode
    if (!shouldMapSourceColors(sourceColorMode)) return false
    const [sourceColors, meshBytes] = await Promise.all([
      importStore.fetchSourceColors(staged.importId),
      importStore.fetchMesh(staged.importId)
    ])
    if (!sourceColors) return false
    const mesh = parseStlMesh(new Uint8Array(meshBytes))
    // Staging settles a coloured model so that this always holds. Should it ever not, the colours
    // cannot be told apart by triangle any more: the model comes in without them, and says so,
    // rather than the dialog failing on a mesh it does not fit.
    if (!canPreviewSourceColors(mesh, sourceColors)) {
      toast.warn(tr('editor.import.colors-unusable', { name: staged.name }))
      return false
    }
    const entry: PendingSourceColorImport = { staged, sourceColors, sourceColorMode, mesh, target }
    setQueue((current) => [...current, entry])
    return true
  }, [importStore])

  /** Commit the mapped geometry and paint before appending predicted filament slots. */
  const applySourceColors = useCallback((choice: SourceColorImportChoice) => {
    if (!pending) return
    // The controller's own next id, where there is one, so the paint names what will be created.
    const plan = planSourceColorImport(choice, materials, materialOptionIds, mixComponents, mixSourceRef.current?.nextMaterialId)
    if (!plan.ok) {
      toast.error(plan.error)
      return
    }
    const mergedPaint = buildImportedColorPaint(
      pending.mesh,
      choice.quantized.labels,
      plan.filamentIds,
      plan.baseFilamentId
    )
    // A model of several solids keeps its paint per part.
    const { 0: colorPaint = {}, ...otherPartColorPaint } = splitSourceColorPaintByPart(mergedPaint, pending.staged.parts)
    const sourceColorPaint = {
      filamentId: plan.baseFilamentId,
      colorPaint,
      ...(Object.keys(otherPartColorPaint).length > 0 ? { otherPartColorPaint } : {})
    }
    const addsMaterials = plan.appended.length > 0 || plan.mixes.length > 0
    if (addsMaterials) recordCombinedHistory()
    const historyOptions = addsMaterials ? { recordHistory: false } : undefined
    const committed = pending.target.kind === 'add'
      ? addStagedImport(pending.staged, sourceColorPaint, { ...historyOptions, scale: pending.target.scale })
      : replaceWithStagedRef.current(pending.target.key, pending.staged, sourceColorPaint, historyOptions)
    if (!committed) return
    // New physical materials go in front of the mixes, and height ranges and part settings name a
    // material by its place in the list, so the ones that name a mix move on with it. The imported
    // model is untouched by this: its material and its paint go by id.
    const positions = positionsAfterAdding(mixSourceRef.current?.projectFilaments ?? [], plan.appended.length)
    if (positions) setState((current) => current && reorderEditorMaterials(current, positions))
    // The controller allocates the predicted ids in this order: physical materials, then mixes.
    // React batches these writes with the geometry and paint, while the combined frame restores
    // both ownership domains.
    if (plan.appended.length > 0) onAddFilament?.(plan.appended)
    for (const mix of plan.mixes) onUpsertMixedFilament?.(mix)
    advance()
    toast.success(pending.target.kind === 'add'
      ? tr('editor.import.imported-with-colors', { name: pending.staged.name, count: choice.quantized.clusters.length })
      : tr('editor.import.replaced-with-colors', { name: pending.staged.name, count: choice.quantized.clusters.length }))
  }, [addStagedImport, advance, materials, materialOptionIds, mixComponents, onAddFilament, onUpsertMixedFilament,
    pending, recordCombinedHistory, replaceWithStagedRef, setState])

  /** Import the staged geometry while deliberately discarding its source appearance. */
  const skipSourceColors = useCallback(() => {
    if (!pending) return
    const committed = pending.target.kind === 'add'
      ? addStagedImport(pending.staged, undefined, { scale: pending.target.scale })
      : replaceWithStagedRef.current(pending.target.key, pending.staged)
    if (!committed) return
    toast.success(pending.target.kind === 'add'
      ? tr('editor.import.imported-without-colors', { name: pending.staged.name })
      : tr('editor.import.replaced-without-colors', { name: pending.staged.name }))
    advance()
  }, [addStagedImport, advance, pending, replaceWithStagedRef])

  const cancelSourceColors = advance

  return { pending, canAppend, materials, mixComponents, queueSourceColorMapping,
    applySourceColors, skipSourceColors, cancelSourceColors }
}
