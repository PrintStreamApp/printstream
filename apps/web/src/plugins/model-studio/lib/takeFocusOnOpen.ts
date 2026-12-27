/**
 * Gives the editor's dialog the keyboard as soon as it opens.
 *
 * Dialogs here do not take focus when they open (`BackAwareModal`), which leaves it on whatever
 * opened them: for a file in the library, its menu button behind the editor. Keys then go to the
 * page behind until the first click, and the editor is worked with keys. Once focus has been inside,
 * the dialog's own focus trap keeps it there.
 *
 * Used as the dialog's `ref`: the dialog is drawn through a portal, so it does not exist yet when
 * the editor's own effects run. It must stay one function, or every render would take focus again.
 */
export function takeFocusOnOpen(dialog: HTMLElement | null): void {
  if (!dialog || dialog.contains(dialog.ownerDocument.activeElement)) return
  dialog.focus({ preventScroll: true })
}
