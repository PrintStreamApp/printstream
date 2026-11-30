/**
 * How a slicer engine install reads in the shown language, shared by the install toast and the
 * slicer engines settings section so the two never word the same step differently.
 */
import type { LocalizedText, SlicerEngineInstallStatus } from '@printstream/shared'
import { currentDisplayLocale, tr, trTextOr } from '../localization/i18n'
import { formatGigabytes } from './units'

/**
 * The install's current step, with its percentage while a download has a known size. Uses the
 * slicer's catalog text when it sent some, and its English otherwise (an older slicer service).
 */
export function engineInstallProgressLabel(status: Pick<SlicerEngineInstallStatus, 'label' | 'labelText' | 'fraction'>): string {
  const label = trTextOr(status.labelText, status.label)
  if (status.fraction == null) return label
  return tr('slicer.engine-install.progress-percent', { label, percent: Math.round(status.fraction * 100) })
}

/** Why the install failed, in the shown language when the slicer worded it, or null when it gave no reason. */
export function engineInstallFailureReason(status: Pick<SlicerEngineInstallStatus, 'error' | 'errorText'>): string | null {
  return trTextOr(status.errorText ? withLocalSizes(status.errorText) : status.errorText, status.error ?? null)
}

/**
 * The not-enough-space refusal with its sizes rewritten in the reader's number format, from the
 * byte counts the slicer sends beside its English-formatted values. Other text, and a refusal from
 * an older slicer without byte counts, is returned as it came.
 */
function withLocalSizes(value: LocalizedText): LocalizedText {
  if (value.key !== 'slicer.engine-install.not-enough-space') return value
  const requiredBytes = value.params?.requiredBytes
  const availableBytes = value.params?.availableBytes
  if (typeof requiredBytes !== 'number' || typeof availableBytes !== 'number') return value
  const locale = currentDisplayLocale()
  return {
    ...value,
    params: { ...value.params, required: formatGigabytes(requiredBytes, locale), available: formatGigabytes(availableBytes, locale) }
  }
}
