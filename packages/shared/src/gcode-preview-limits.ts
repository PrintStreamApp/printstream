/**
 * The most G-code of one plate the toolpath preview accepts on any device, in megabytes of plain
 * text.
 *
 * The preview holds every move in memory: a 255 MB plate took about 4.6 GB, so about 18 times its
 * text. A browser tab that runs out of memory dies without an error, so a plate over the limit is
 * refused with a message instead. Shared because the API refuses the same size before sending it;
 * the lower limits for smaller devices are the web app's (`lib/gcodePreviewLimit.ts`).
 */
export const GCODE_PREVIEW_MAX_MEGABYTES = 120
