import { tr } from '../../localization/i18n'

export interface RemoteImportErrorGuidance {
  title: string
  steps: string[]
  note: string
  requiresManualIntervention: boolean
}

export function getRemoteImportErrorGuidance(message: string | null | undefined): RemoteImportErrorGuidance | null {
  const normalized = String(message ?? '').trim()
  const isMakerWorldSecurityChallenge = /makerworld/i.test(normalized)
    && /(security challenge|anti-bot|captcha|robot|418)/i.test(normalized)
  if (!isMakerWorldSecurityChallenge) {
    return null
  }

  return {
    title: tr('remote-imports.guidance.title'),
    steps: [
      tr('remote-imports.guidance.step-download'),
      tr('remote-imports.guidance.step-upload')
    ],
    note: tr('remote-imports.guidance.note'),
    requiresManualIntervention: true
  }
}
