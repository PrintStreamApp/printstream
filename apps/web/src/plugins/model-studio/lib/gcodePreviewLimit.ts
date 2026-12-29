/**
 * How much G-code of one plate this device previews, from its kind and the memory its browser reports.
 *
 * What a browser tells is the device's memory, not what one tab may use of it, and the memory a
 * preview needs does not grow evenly with its text. So the memory only chooses between a few limits
 * instead of being divided up, and a device that reports none gets the usual limit for its kind. The
 * peaks given below were measured for the whole browser while it opened a plate of that size.
 */
import { GCODE_PREVIEW_MAX_MEGABYTES } from '@printstream/shared'
import { isPhoneOrTablet, reportedMemoryGigabytes } from './deviceKind'

/** A computer with little memory: a peak of about 2 GB, measured on a computer with more. */
const SMALL_COMPUTER_MAX_MEGABYTES = 100

/** A phone or tablet with plenty of memory: a peak of 1.4 GB on a Pixel 5, which fails at 100 MB. */
const ROOMY_PHONE_OR_TABLET_MAX_MEGABYTES = 80

/**
 * The usual limit on a phone or tablet: a peak of about 0.8 GB on a Pixel 5. An iPhone may close a
 * tab that uses about 1.5 GB, and neither it nor an iPad reports its memory.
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
    return { megabytes: hasPlenty ? ROOMY_PHONE_OR_TABLET_MAX_MEGABYTES : PHONE_OR_TABLET_MAX_MEGABYTES, isPhoneOrTablet: true }
  }

  const hasLittle = memoryGigabytes !== null && memoryGigabytes < PLENTY_OF_MEMORY_GIGABYTES
  return { megabytes: hasLittle ? SMALL_COMPUTER_MAX_MEGABYTES : GCODE_PREVIEW_MAX_MEGABYTES, isPhoneOrTablet: false }
}

/** The limit for the device this runs on. */
export function deviceGcodePreviewLimit(): GcodePreviewLimit {
  return gcodePreviewLimitFor(isPhoneOrTablet(), reportedMemoryGigabytes())
}
