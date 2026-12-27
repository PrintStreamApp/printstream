/**
 * Owns the SVG tool's file, parsed artwork, and re-edit session. Its archive source is the same
 * pinned EditorProjectSource that EditorView uses for the open project. Closing the tool clears
 * the pending artwork so a later Add cannot silently reuse an earlier file.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { extractErrorMessage, MAX_SVG_SOURCE_BYTES, type SceneEditPartSubtype } from '@printstream/shared'
import type { SvgPartRecord } from '@printstream/shared/three-mf'
import { SVG_WIDTH_LIMITS, type SvgToolValue } from './lib/svgToolValue'
import { svgMillimetresPerUnit } from './lib/svgNaturalSize'
import { svgArtworkParts, type EditorState } from './lib/editorModel'
import { readEditorSvgSource } from './lib/editorSvgSourceRead'
import type { EditorProjectSource } from './lib/editorProjectSource'
import { svgColorLoopSize } from './lib/svgColorRegions'
import { parseSvgShapes, type ParsedSvg } from './lib/svgGeometry'
import { tr } from '../../localization/i18n'

interface EditorSvgArtworkOptions {
  active: boolean
  projectSourceRef: { current: EditorProjectSource }
  stateRef: { current: EditorState | null }
  setImporting: Dispatch<SetStateAction<boolean>>
  /** Moves with every undo and redo (`useEditorHistory`). */
  restoreToken?: number
}

/** What to say about artwork that loaded but will not match the file, or null. */
function clipNotice(artwork: ParsedSvg): string | null {
  return artwork.clipsLeftWhole > 0 ? tr('editor.svg.clip-left-whole', { count: artwork.clipsLeftWhole }) : null
}

/** Keep one panel session over file selection, reopen, commit preparation, and mode exit. */
export function useEditorSvgArtwork({
  active, projectSourceRef, stateRef, setImporting, restoreToken = 0
}: EditorSvgArtworkOptions) {
  const [svgTool, setSvgTool] = useState<SvgToolValue>({
    widthMm: 40, thickness: 2, operation: 'normal_part', includeBackground: false, colorRegions: false
  })
  const [svgArtwork, setSvgArtwork] = useState<ParsedSvg | null>(null)
  const [svgFileName, setSvgFileName] = useState<string | null>(null)
  const [svgMarkup, setSvgMarkup] = useState<string | null>(null)
  const [svgEmptyReason, setSvgEmptyReason] = useState<string | null>(null)
  const [reeditSvgCount, setReeditSvgCount] = useState(0)
  const reeditSvgRef = useRef<{
    entryPath: string
    hostId: number
    fileName: string
    loadedMarkup: string
  } | null>(null)
  const archiveEntriesRef = useRef<readonly string[]>([])
  const svgInputRef = useRef<HTMLInputElement | null>(null)

  /** Open the hidden picker without coupling its DOM ref to the editor shell. */
  const chooseFile = useCallback(() => svgInputRef.current?.click(), [])

  /** Read and validate local artwork before the editor can stage any geometry. */
  const fileChosen = useCallback(async (file: File) => {
    setImporting(true)
    try {
      archiveEntriesRef.current = await projectSourceRef.current.listEntries?.() ?? []
      const markup = await file.text()
      // Markup rides every later save, so refuse a file that cannot fit in the save request here.
      if (markup.length > MAX_SVG_SOURCE_BYTES) {
        setSvgArtwork(null)
        setSvgMarkup(null)
        setSvgFileName(file.name)
        setSvgEmptyReason(
          tr('editor.svg.too-large', { size: Math.round(markup.length / 1024), limit: Math.round(MAX_SVG_SOURCE_BYTES / 1024) })
        )
        return
      }

      const parsed = parseSvgShapes(markup)
      setSvgFileName(file.name)
      // Neither PrintStream nor Studio stores parsed shapes, so retain the original source bytes.
      setSvgMarkup(markup)
      if (parsed.pieces.length === 0) {
        setSvgArtwork(null)
        setSvgEmptyReason(tr('editor.svg.nothing-painted'))
        return
      }
      setSvgArtwork(parsed)
      // A new import starts at the size the file states, as in BambuStudio. Replacing artwork that is
      // already on a model keeps the size it has there.
      if (!reeditSvgRef.current) {
        const natural = Math.round(parsed.width * svgMillimetresPerUnit(markup) * 100) / 100
        setSvgTool((current) => ({
          ...current, widthMm: Math.min(Math.max(natural, SVG_WIDTH_LIMITS.min), SVG_WIDTH_LIMITS.max)
        }))
      }
      // Also the place for a notice about artwork that DID load: a clip path that could not be
      // applied leaves the import looking different from the file, which has to be said.
      setSvgEmptyReason(clipNotice(parsed))
    } catch (error) {
      setSvgArtwork(null)
      setSvgEmptyReason(extractErrorMessage(error) || tr('editor.svg.unreadable'))
    } finally {
      setImporting(false)
    }
  }, [projectSourceRef, setImporting])

  /** Reopen saved or session artwork from its own host, preferring unsaved source bytes. */
  const reopenArtwork = useCallback(async (
    record: SvgPartRecord,
    hostId: number,
    operation: SceneEditPartSubtype,
    /** The width of the part's own mesh, mm, for a record that does not say it. */
    measuredWidthMm: number | null = null
  ) => {
    setImporting(true)
    try {
      archiveEntriesRef.current = await projectSourceRef.current.listEntries?.() ?? []
      const markup = await readEditorSvgSource(
        record.entryPath,
        stateRef.current,
        (entryPath) => projectSourceRef.current.loadEntry(entryPath)
      )
      // Read the way the saved parts were, so an update that changes nothing changes nothing.
      const parsed = parseSvgShapes(markup, { ignoreClips: !record.clipsApplied })
      if (parsed.pieces.length === 0) throw new Error(tr('editor.svg.stored-nothing-paintable'))
      setSvgArtwork(parsed)
      setSvgMarkup(markup)
      setSvgFileName(record.fileName || record.entryPath)
      setSvgEmptyReason(clipNotice(parsed))
      setSvgTool((current) => ({
        ...current,
        // BambuStudio's record leaves the width out, so the part itself says how wide it is.
        widthMm: record.widthMm > 0
          ? record.widthMm
          : measuredWidthMm ?? parsed.width * svgMillimetresPerUnit(markup),
        thickness: record.thickness > 0 ? record.thickness : current.thickness,
        includeBackground: record.includeBackground,
        // A stored part is ordinary artwork; regions carry no record and cannot be reopened.
        colorRegions: false,
        operation
      }))
      // Reusing identical markup keeps the saved entry instead of minting a duplicate on edit.
      reeditSvgRef.current = { entryPath: record.entryPath, hostId, fileName: record.fileName, loadedMarkup: markup }
      setReeditSvgCount(svgArtworkParts(stateRef.current, hostId, record.entryPath).length)
    } catch (error) {
      // A part whose named source cannot be read is a project inconsistency as well as a panel error.
      console.warn('[editor] could not read stored SVG artwork', record.entryPath, extractErrorMessage(error))
      reeditSvgRef.current = null
      setReeditSvgCount(0)
      setSvgArtwork(null)
      setSvgMarkup(null)
      setSvgFileName(record.fileName || null)
      setSvgEmptyReason(
        tr('editor.svg.stored-unreadable', { reason: extractErrorMessage(error) || tr('editor.svg.stored-unreadable-reason') })
      )
    } finally {
      setImporting(false)
    }
  }, [projectSourceRef, setImporting, stateRef])

  /** Stay open on artwork that was just added or updated, so the panel and the pointer edit it there. */
  const continueEditing = useCallback((artwork: { entryPath: string; hostId: number }) => {
    reeditSvgRef.current = { ...artwork, fileName: svgFileName ?? '', loadedMarkup: svgMarkup ?? '' }
    setReeditSvgCount(svgArtworkParts(stateRef.current, artwork.hostId, artwork.entryPath).length)
  }, [stateRef, svgFileName, svgMarkup])

  /**
   * Follow an undo or redo: show what the artwork now is, or go back to a file that is not added yet
   * when the step took the artwork off the model.
   */
  const seenRestoreToken = useRef(restoreToken)
  useEffect(() => {
    if (seenRestoreToken.current === restoreToken) return
    seenRestoreToken.current = restoreToken
    const artwork = reeditSvgRef.current
    if (!artwork) return
    const parts = svgArtworkParts(stateRef.current, artwork.hostId, artwork.entryPath)
    setReeditSvgCount(parts.length)
    if (parts.length === 0) {
      reeditSvgRef.current = null
      return
    }
    const { record, operation } = parts[0]!
    setSvgTool((current) => ({
      ...current, operation, includeBackground: record.includeBackground, thickness: record.thickness,
      widthMm: record.widthMm > 0 ? record.widthMm : current.widthMm
    }))
  }, [restoreToken, stateRef])

  /** A fresh SVG import must not retain an older part's entry or replacement count. */
  const clearReedit = useCallback(() => {
    reeditSvgRef.current = null
    setReeditSvgCount(0)
  }, [])

  /** Height over width of the artwork's coloured regions; null when there is nothing to offer. */
  const svgColorRegionAspect = useMemo(() => {
    if (!svgArtwork || svgArtwork.colorLoops.length === 0) return null
    const size = svgColorLoopSize(svgArtwork.colorLoops)
    return size.width > 0 ? size.height / size.width : null
  }, [svgArtwork])

  useEffect(() => {
    if (active || (svgArtwork == null && svgFileName == null && svgEmptyReason == null)) return
    setSvgArtwork(null)
    setSvgFileName(null)
    setSvgMarkup(null)
    setSvgEmptyReason(null)
    clearReedit()
  }, [active, clearReedit, svgArtwork, svgEmptyReason, svgFileName])

  return {
    svgTool, setSvgTool, svgArtwork, svgFileName, svgMarkup, svgEmptyReason, svgColorRegionAspect,
    reeditSvgRef, reeditSvgCount, archiveEntriesRef, svgInputRef,
    chooseFile, fileChosen, reopenArtwork, continueEditing, clearReedit
  }
}
