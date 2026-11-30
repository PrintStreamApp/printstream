import type { PrinterConnectionValidation } from '@printstream/shared'
import { tr } from '../localization/i18n'

export function buildPrinterConnectionValidationFeedback(validation: PrinterConnectionValidation | null): {
  color: 'warning' | 'danger'
  messages: string[]
} | null {
  if (!validation || validation.ok) {
    return null
  }

  const messages = validation.warnings.map((warning) => warning.message)
  return {
    color: validation.warnings.some((warning) => warning.code === 'localConnectionFailed') ? 'danger' : 'warning',
    messages: messages.length > 0 ? messages : [tr('printer.connection.unverified')]
  }
}
