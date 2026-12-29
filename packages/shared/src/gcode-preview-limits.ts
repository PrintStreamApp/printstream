/**
 * The most G-code of one plate the toolpath preview accepts on any device, in megabytes of plain
 * text.
 *
 * The preview holds every move in memory: measured on a computer, the whole browser peaked at about
 * 2.8 GB while it opened a 200 MB plate, and at 2 GB for a 120 MB one. A browser tab that runs out of
 * memory dies without an error, so a plate over the limit is refused with a message instead. Shared
 * because the API refuses the same size before sending it, and holds the whole plate in memory while
 * it sends it; the lower limits for smaller devices are the web app's (`lib/gcodePreviewLimit.ts`).
 */
export const GCODE_PREVIEW_MAX_MEGABYTES = 200
