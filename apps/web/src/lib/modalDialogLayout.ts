/** Shared viewport guardrails for app dialogs. */
export const MODAL_DIALOG_VIEWPORT_MAX_WIDTH = 'calc(100vw - 1.5rem)'
export const MODAL_DIALOG_VIEWPORT_MAX_HEIGHT = 'calc(100dvh - var(--app-top-inset, 0px) - var(--app-safe-bottom, 0px) - 1.5rem)'
export const MODAL_DIALOG_VIEWPORT_MAX_HEIGHT_FALLBACK = 'calc(100vh - var(--app-top-inset, 0px) - var(--app-safe-bottom, 0px) - 1.5rem)'

export const modalDialogViewportClampStyles = {
  boxSizing: 'border-box',
  minWidth: 0,
  maxWidth: MODAL_DIALOG_VIEWPORT_MAX_WIDTH,
  maxHeight: MODAL_DIALOG_VIEWPORT_MAX_HEIGHT_FALLBACK,
  overflowX: 'hidden',
  '@supports (height: 100dvh)': {
    maxHeight: MODAL_DIALOG_VIEWPORT_MAX_HEIGHT
  }
} as const

export const modalDialogAutoScrollStyles = {
  ...modalDialogViewportClampStyles,
  overflowY: 'auto'
} as const

export const modalDialogStructuredLayoutStyles = {
  ...modalDialogViewportClampStyles,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  overflowY: 'hidden'
} as const

/**
 * End padding that keeps content clear of a dialog's close button: the part of the button that
 * reaches into the content box, its inset plus its width (2rem, the `md` size every dialog uses),
 * minus the dialog's own padding, plus a small gap. Both variables are set on the dialog and
 * inherited. The theme applies it to a title that follows the close button
 * ({@link modalDialogCloseClearanceStyles}); a header laid out as a row, or a title that has to stay
 * inside a live region, sets it as its own `paddingInlineEnd`.
 */
export const MODAL_CLOSE_CLEARANCE = 'max(0px, calc(var(--ModalClose-inset, 0.625rem) + 2rem + 0.25rem - var(--Card-padding, 1rem)))'

/**
 * Keeps a dialog's title clear of its close button.
 *
 * Joy positions `ModalClose` absolutely in the dialog's top-right corner, so a title that runs
 * long (a printer name, a German or Spanish heading) would otherwise run underneath it. This pads
 * the title that directly follows the close button, the shape every dialog uses
 * (`<ModalClose />` then a `Typography` or `DialogTitle`; a form dialog makes the dialog itself the
 * form), by {@link MODAL_CLOSE_CLEARANCE}. Applied to every `ModalDialog` from the theme
 * (`buildTheme.ts`). The `:where()` keeps the rule at the dialog's own specificity, so a title that
 * sets its own end padding (`ImageLightbox`, whose dialog padding differs) still wins. Headers laid
 * out differently (a row with its own actions, `DialogFileTitle`) reserve their own room.
 * `modalDialogLayout.test.ts` fails on a dialog that has neither shape.
 */
export const modalDialogCloseClearanceStyles = {
  '& > :where(.MuiModalClose-root) + :where(.MuiTypography-root, .MuiDialogTitle-root)': {
    paddingInlineEnd: MODAL_CLOSE_CLEARANCE
  }
} as const
