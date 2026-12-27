/**
 * Owns the standalone Text tool's staged object create and replacement. Opening Text already
 * recorded the step that takes a new text away, so creating it records none; each later form change
 * is a step of its own. The selected object remains the editing target while each one replaces its
 * staged geometry, on every linked copy, as in BambuStudio, where copies are one object.
 */
import type { StagedImport } from '@printstream/shared'
import type { TextInfo } from '@printstream/shared/three-mf'
import type { Font } from 'opentype.js'
import type { TextFontFace } from './textFonts'
import type { TextToolValue } from './textToolValue'
import type { EditorImportStore } from './editorImportStore'
import {
  addedPartHostId,
  instanceFromStagedImport,
  replaceInstanceGeometry,
  stagedFootprint,
  type EditorInstance,
  type EditorPlate,
  type ReplacedFootprint
} from './editorModel'
import { triangleSoupToBinaryStl } from './meshCut'
import { standaloneTextInfo } from './standaloneText'
import { standaloneTextSoup, textInfoForTool, textPartName } from './textAuthoring'

type TextImportStore = Pick<EditorImportStore, 'stageFile' | 'meshUrl'>

export interface StandaloneTextCommitOptions {
  /** Every plate: a linked copy may stand on another one. */
  plates: readonly EditorPlate[]
  activePlateIndex: number
  editingObjectKey: string | null
  value: TextToolValue
  resolveFace: () => Promise<{ face: TextFontFace; font: Font } | null>
  importStore: TextImportStore
  footprintCenterFor: (key: string) => ReplacedFootprint | null
  setEditingObject: (key: string | null) => void
  selectObject: (key: string) => void
  previousSelectedKeyRef: { current: string | null }
  /** Has an undo or redo replaced the scene since this rebuild started? */
  isSuperseded?: () => boolean
  updatePlates: (
    updater: (plates: EditorPlate[]) => EditorPlate[],
    kind: 'structure',
    options: { recordHistory: boolean }
  ) => void
  /** Forget the painting of a text whose triangles are gone. */
  clearPaint: (hostId: number) => void
  addInstance: (
    instance: EditorInstance,
    footprint: ReturnType<typeof stagedFootprint>,
    options: { recordHistory: false }
  ) => boolean
}

/** Stage text once, then create or replace its selected standalone object in the same session. */
export async function commitStandaloneText(options: StandaloneTextCommitOptions): Promise<void> {
  const resolved = await options.resolveFace()
  if (!resolved) return
  const standing = standaloneTextSoup(resolved.font, options.value)
  if (standing.length === 0) return

  const textInfo = textInfoForTool(options.value, resolved.face, { standalone: true })
  const name = textPartName(options.value.text) || 'Text'
  const staged = await options.importStore.stageFile(
    new File([triangleSoupToBinaryStl(standing)], `${name}.stl`, { type: 'application/octet-stream' }),
    'object'
  )
  if (options.isSuperseded?.()) return
  const existing = options.editingObjectKey
    ? options.plates.flatMap((plate) => plate.instances).find((entry) => entry.key === options.editingObjectKey)
    : null
  if (existing) {
    const replacements = replaceTextCopies(options, existing, staged, textInfo, name)
    const editedKey = replacements.get(existing.key)!.key

    options.setEditingObject(editedKey)
    // Keeping the replacement selected prevents an edit from looking like a deselection and
    // closing the text tool between keystrokes.
    options.selectObject(editedKey)
    options.previousSelectedKeyRef.current = editedKey
    options.updatePlates((plates) => plates.map((plate) => (
      { ...plate, instances: plate.instances.map((item) => replacements.get(item.key) ?? item) }
    )), 'structure', { recordHistory: true })
    // After the step is taken, so that undo brings the painting back.
    const hostId = addedPartHostId(existing)
    if (hostId != null) options.clearPaint(hostId)
    return
  }

  const created = instanceFromStagedImport(staged, options.importStore.meshUrl)
  created.textInfo = textInfo
  options.setEditingObject(created.key)
  // The Text mode opened the only history frame; the shared add path defaults to another.
  if (!options.addInstance(created, stagedFootprint(staged), { recordHistory: false })) {
    options.setEditingObject(null)
  }
}

/**
 * The edited text for each copy of `existing`, by the key of the copy it replaces.
 *
 * Built here rather than in the plate updater, because each replacement mints a key. The object keeps
 * its identity, and with it its own settings and the parts added to it.
 */
function replaceTextCopies(
  options: StandaloneTextCommitOptions,
  existing: EditorInstance,
  staged: StagedImport,
  textInfo: TextInfo,
  name: string
): Map<string, EditorInstance> {
  const hostId = addedPartHostId(existing)
  const isCopy = (entry: EditorInstance): boolean =>
    entry.key === existing.key || (hostId != null && addedPartHostId(entry) === hostId)
  // An object is named after its text until it is given another name, which a file does not mark.
  const typedName = textPartName(standaloneTextInfo(existing)?.text ?? '') || 'Text'
  const isRenamed = existing.nameOverridden || existing.name !== typedName

  const copies = options.plates.flatMap((plate) => plate.instances).filter(isCopy)
  return new Map(copies.map((copy): [string, EditorInstance] => {
    const replacement = replaceInstanceGeometry(
      copy, staged, hostId ?? undefined, options.importStore.meshUrl, options.footprintCenterFor(copy.key)
    )
    replacement.textInfo = textInfo
    if (!isRenamed) replacement.name = name
    replacement.nameOverridden = isRenamed
    return [copy.key, replacement]
  }))
}
