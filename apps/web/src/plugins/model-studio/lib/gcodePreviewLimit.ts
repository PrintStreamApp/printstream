/**
 * How much G-code of one plate this device previews, from its kind and the memory its browser reports.
 *
 * A preview needs about 18 times its text in memory (see `@printstream/shared`'s
 * `gcode-preview-limits.ts`), and what a browser tells is the device's memory, not what one tab may
 * use of it. So the memory only chooses between a few limits instead of being divided up, and a
 * device that reports none gets the usual limit for its kind. The limits below the shared one are
 * worked out from that figure, not measured on devices.
 */
import { GCODE_PREVIEW_MAX_MEGABYTES } from '@printstream/shared'
import { isPhoneOrTablet, reportedMemoryGigabytes } from './deviceKind'

/** A computer with little memory, or a phone or tablet with plenty: about 1.1 GB for the preview. */
const REDUCED_MAX_MEGABYTES = 60

/**
 * The usual limit on a phone or tablet: about 0.7 GB for the preview. An iPhone may close a tab
 * that uses about 1.5 GB, and neither it nor an iPad reports its memory.
 */
const PHONE_OR_TABLET_MAX_MEGABYTES = 40

/** Browsers round memory to a power of two, so this is "4 GB or less" against "8 GB or more". */
const PLENTY_OF_MEMORY_GIGABYTES = 8

export interface GcodePreviewLimit {
  megabytes: number
  /** Chooses what a refusal suggests: any computer, or one with more memory. */
  isPhoneOrTablet: boolean
}

/** The limit for a device of this kind; `memoryGigabytes` is null when the browser reports none. */
export function gcodePreviewLimitFor(onPhoneOrTablet: boolean, memoryGigabytes: number | null): GcodePreviewLimit {
  if (onPhoneOrTablet) {
    const hasPlenty = memoryGigabytes !== null && memoryGigabytes >= PLENTY_OF_MEMORY_GIGABYTES
    return { megabytes: hasPlenty ? REDUCED_MAX_MEGABYTES : PHONE_OR_TABLET_MAX_MEGABYTES, isPhoneOrTablet: true }
  }

  const hasLittle = memoryGigabytes !== null && memoryGigabytes < PLENTY_OF_MEMORY_GIGABYTES
  return { megabytes: hasLittle ? REDUCED_MAX_MEGABYTES : GCODE_PREVIEW_MAX_MEGABYTES, isPhoneOrTablet: false }
}

/** The limit for the device this runs on. */
export function deviceGcodePreviewLimit(): GcodePreviewLimit {
  return gcodePreviewLimitFor(isPhoneOrTablet(), reportedMemoryGigabytes())
}
