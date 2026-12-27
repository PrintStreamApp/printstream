/**
 * Pure undo/redo + dirty-tracking state machine for the 3MF project editor.
 *
 * Framework-free so it can be unit-tested in isolation; the React wrapper lives in
 * useEditorHistory.ts. The machine owns the undo/redo stacks and decides whether the
 * project has unsaved changes; it does NOT know how to restore a scene: the caller
 * injects an `applyAndInvert` callback that performs the restore and returns the
 * inverse entry for the opposite stack.
 *
 * Dirtiness has two independent sources:
 * - **Undoable edits** (scene transforms, material add/remove, per-object/part
 *   overrides) advance a monotonic version id. The project is dirty while the
 *   current version differs from the version at the last save. Because version ids
 *   are never reused, undoing every edit back to the saved checkpoint returns the
 *   current version to the saved one and the project reads clean again, and a new
 *   edit after undoing always gets a fresh id, so branching never collides into a
 *   false "clean".
 * - **Non-undoable edits** (material profile/colour/nozzle changes, which are not
 *   snapshotted) stay dirty until a save that began after them, since undo cannot
 *   reverse them.
 *
 * A save takes time, and what it writes is the project as it was when it began. So it asks for a
 * {@link SavePoint} first and hands that back when it succeeds: an edit made in between is still
 * unsaved work.
 *
 * Separate from both is {@link EditorHistoryModel.revision}, which only says "something changed".
 */
import { type EditorHistoryEntry } from './editorGeometry'

/** A stack frame: the captured state to restore, tagged with the version it represents. */
interface HistoryFrame {
  entry: EditorHistoryEntry
  version: number
}

/** The project at one moment, for a save to name what it wrote. */
export interface SavePoint {
  version: number
  revision: number
}

/** Applies a restore for `entry` (side effect) and returns the inverse entry for the opposite stack. */
export type ApplyAndInvert = (entry: EditorHistoryEntry) => EditorHistoryEntry

export class EditorHistoryModel {
  private past: HistoryFrame[] = []
  private future: HistoryFrame[] = []
  /** Monotonic source of version ids; never decreases, so ids are never reused. */
  private versionCounter = 0
  /** Version id of the current document state. */
  private currentVersion = 0
  /** Version id captured at the last save (0 = the freshly loaded/seeded state). */
  private savedVersion = 0
  /** Revision at the last save. */
  private savedRevision = 0
  /** Revision of the latest edit undo cannot reverse; 0 = none yet. Dirty until a later save. */
  private nonUndoableRevision = 0
  private changeCount = 0

  constructor(private readonly limit = 100) {}

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  get isDirty(): boolean {
    return this.nonUndoableRevision > this.savedRevision || this.currentVersion !== this.savedVersion
  }

  /**
   * Counts every change to the project, undo and redo included, and never goes back. Background work
   * compares it to find out whether the project is still the one it started from.
   */
  get revision(): number {
    return this.changeCount
  }

  /** Count a change that is no undo step of its own: one folded into the step before, or a derived one. */
  noteChange(): void {
    this.changeCount += 1
  }

  /** Name the project as it is now, for {@link markSaved} once it has been written. */
  savePoint(): SavePoint {
    return { version: this.currentVersion, revision: this.changeCount }
  }

  /**
   * Record an undoable checkpoint. `entry` captures the state being left (so undo can
   * restore it); recording advances the version and discards the redo stack.
   */
  record(entry: EditorHistoryEntry): void {
    this.past.push({ entry, version: this.currentVersion })
    if (this.past.length > this.limit) this.past.shift()
    this.versionCounter += 1
    this.currentVersion = this.versionCounter
    this.future = []
    this.noteChange()
  }

  /** Flag a non-undoable edit dirty until the next save. */
  markNonUndoableDirty(): void {
    this.noteChange()
    this.nonUndoableRevision = this.changeCount
  }

  /** Undo the last checkpoint via `applyAndInvert`; returns false if there is nothing to undo. */
  undo(applyAndInvert: ApplyAndInvert): boolean {
    const frame = this.past.pop()
    if (!frame) return false
    const leavingVersion = this.currentVersion
    const inverse = applyAndInvert(frame.entry)
    this.future.push({ entry: inverse, version: leavingVersion })
    this.currentVersion = frame.version
    this.noteChange()
    return true
  }

  /** Redo the last undone checkpoint via `applyAndInvert`; returns false if there is nothing to redo. */
  redo(applyAndInvert: ApplyAndInvert): boolean {
    const frame = this.future.pop()
    if (!frame) return false
    const leavingVersion = this.currentVersion
    const inverse = applyAndInvert(frame.entry)
    this.past.push({ entry: inverse, version: leavingVersion })
    this.currentVersion = frame.version
    this.noteChange()
    return true
  }

  /**
   * Adopt a written state as the saved one. Edits made after `point` stay unsaved work.
   *
   * @param point what was written; left out, the project as it is now
   */
  markSaved(point: SavePoint = this.savePoint()): void {
    this.savedVersion = point.version
    this.savedRevision = point.revision
  }

  /**
   * Rewrite every retained frame through `transform`, keeping the stacks and versions intact.
   *
   * For an id-space migration, NOT for editing history. A save that adds/removes materials
   * renumbers the session filament ids, and the frames on these stacks are frozen copies taken
   * BEFORE that happened, so undoing past such a save would restore ids that no longer mean what
   * they say (audit F7's last un-owned crossing). The renumber owns every holder of the space
   * (invariant I4) and the stacks are holders; this is how they move.
   *
   * Version ids are deliberately untouched: the migration is a change of representation, not an
   * edit, so it must not make a clean project read dirty.
   */
  mapFrames(transform: (entry: EditorHistoryEntry) => EditorHistoryEntry): void {
    this.past = this.past.map((frame) => ({ ...frame, entry: transform(frame.entry) }))
    this.future = this.future.map((frame) => ({ ...frame, entry: transform(frame.entry) }))
  }
}
