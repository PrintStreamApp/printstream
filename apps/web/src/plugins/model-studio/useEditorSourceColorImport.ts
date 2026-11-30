/**
 * Owns the ordered queue and commit of staged models with retained source colours. Each model's
 * geometry, colour paint, and appended project filaments form one gesture and one history frame.
 * EditorView supplies the geometry commit functions and renders SourceColorImportDialog.
 */
import { tr } from '../../localization/i18n'
import { useCallback, useState, type MutableRefObject } from 'react'
import type { StagedImport } from '@printstream/shared'
import { buildImportedColorPaint, parseStlMesh } from '@printstream/shared/three-mf'
import type { FilamentOption } from '../../components/library/PlateGcodeSections'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { toast } from '../../lib/toast'
import type { EditorImportStore } from './lib/editorImportStore'
import type { SourceColorPaintCommit } from './lib/editorGeometryReplacement'
import { planSourceColorImport, shouldMapSourceColors,
  type SourceColorImportChoice } from './lib/sourceColorImport'

export interface PendingSourceColorImport {
  staged: StagedImport
  mesh: ReturnType<typeof parseStlMesh>
  sourceColors: Float32Array
  sourceColorMode: NonNullable<StagedImport['sourceColorMode']>
  target: { kind: 'add' } | { kind: 'replace'; key: string }
}

type CommitImport = (
  staged: StagedImport,
  sourceColorPaint?: SourceColorPaintCommit,
  options?: { recordHistory?: boolean }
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
  recordCombinedHistory: () => void
  addStagedImport: CommitImport
  replaceWithStagedRef: MutableRefObject<CommitReplacement>
}

/** Return the pending dialog data and its source-colour staging and commit actions. */
export function useEditorSourceColorImport(options: SourceColorImportOptions) {
  const {
    importStore, filaments, materialOptionIds, onAddFilament,
    recordCombinedHistory, addStagedImport, replaceWithStagedRef
  } = options
  const [queue, setQueue] = useState<PendingSourceColorImport[]>([])
  const pending = queue[0] ?? null
  // A batch may stage another coloured model while the first dialog is open. Preserve each
  // choice and advance only its head; overwriting pending would silently lose earlier models.
  const advance = useCallback(() => setQueue((current) => current.slice(1)), [])
  const canAppend = Boolean(onAddFilament && filaments.some((option) => materialOptionIds?.[option.id] != null))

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
    const entry: PendingSourceColorImport = {
      staged,
      sourceColors,
      sourceColorMode,
      mesh: parseStlMesh(new Uint8Array(meshBytes)),
      target
    }
    setQueue((current) => [...current, entry])
    return true
  }, [importStore])

  /** Commit the mapped geometry and paint before appending predicted filament slots. */
  const applySourceColors = useCallback((choice: SourceColorImportChoice) => {
    if (!pending) return
    const plan = planSourceColorImport(choice, filaments, materialOptionIds)
    if (!plan.ok) {
      toast.error(plan.error)
      return
    }
    const colorPaint = buildImportedColorPaint(
      pending.mesh,
      choice.quantized.labels,
      plan.filamentIds,
      plan.baseFilamentId
    )
    const sourceColorPaint = { filamentId: plan.baseFilamentId, colorPaint }
    if (plan.appended.length > 0) recordCombinedHistory()
    const historyOptions = plan.appended.length > 0 ? { recordHistory: false } : undefined
    const committed = pending.target.kind === 'add'
      ? addStagedImport(pending.staged, sourceColorPaint, historyOptions)
      : replaceWithStagedRef.current(pending.target.key, pending.staged, sourceColorPaint, historyOptions)
    if (!committed) return
    // The controller allocates the predicted ids in order. React batches these filament writes
    // with the geometry and paint, while the combined frame restores both ownership domains.
    for (const filament of plan.appended) onAddFilament?.(filament)
    advance()
    toast.success(pending.target.kind === 'add'
      ? tr('editor.import.imported-with-colors', { name: pending.staged.name, count: choice.quantized.clusters.length })
      : tr('editor.import.replaced-with-colors', { name: pending.staged.name, count: choice.quantized.clusters.length }))
  }, [addStagedImport, advance, filaments, materialOptionIds, onAddFilament, pending,
    recordCombinedHistory, replaceWithStagedRef])

  /** Import the staged geometry while deliberately discarding its source appearance. */
  const skipSourceColors = useCallback(() => {
    if (!pending) return
    const committed = pending.target.kind === 'add'
      ? addStagedImport(pending.staged)
      : replaceWithStagedRef.current(pending.target.key, pending.staged)
    if (!committed) return
    toast.success(pending.target.kind === 'add'
      ? tr('editor.import.imported-without-colors', { name: pending.staged.name })
      : tr('editor.import.replaced-without-colors', { name: pending.staged.name }))
    advance()
  }, [addStagedImport, advance, pending, replaceWithStagedRef])

  const cancelSourceColors = advance

  return { pending, canAppend, queueSourceColorMapping,
    applySourceColors, skipSourceColors, cancelSourceColors }
}
