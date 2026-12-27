/**
 * The G-code feature roles' names in the shown language, for the toolpath legend.
 *
 * Kept apart from `gcodeFeatureRoles.ts`, which holds BambuStudio's English role labels as the
 * parser's identifiers (it matches `; FEATURE:` lines against them), so the scanner and the preview
 * stay free of the translation runtime.
 */
import { tr } from '../../../localization/i18n'
import { GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'

type GcodeFeatureRole = keyof typeof GCODE_FEATURE_ROLES

const GCODE_FEATURE_LABELS: Record<GcodeFeatureRole, () => string> = {
  other: () => tr('editor.preview.feature.other-role'),
  innerWall: () => tr('editor.preview.feature.inner-wall'),
  outerWall: () => tr('editor.preview.feature.outer-wall'),
  overhangWall: () => tr('editor.preview.feature.overhang-wall'),
  sparseInfill: () => tr('editor.preview.feature.sparse-infill'),
  internalSolidInfill: () => tr('editor.preview.feature.internal-solid-infill'),
  topSurface: () => tr('editor.preview.feature.top-surface'),
  bottomSurface: () => tr('editor.preview.feature.bottom-surface'),
  ironing: () => tr('editor.preview.feature.ironing'),
  bridge: () => tr('editor.preview.feature.bridge'),
  gapInfill: () => tr('editor.preview.feature.gap-infill'),
  skirt: () => tr('editor.preview.feature.skirt'),
  brim: () => tr('editor.preview.feature.brim'),
  support: () => tr('editor.preview.feature.support'),
  supportInterface: () => tr('editor.preview.feature.support-interface'),
  supportTransition: () => tr('editor.preview.feature.support-transition'),
  supportIroning: () => tr('editor.preview.feature.support-ironing'),
  primeTower: () => tr('editor.preview.feature.prime-tower'),
  custom: () => tr('editor.preview.feature.custom'),
  flush: () => tr('editor.preview.feature.flush')
}

const ROLE_BY_INDEX = new Map<number, GcodeFeatureRole>(
  (Object.entries(GCODE_FEATURE_ROLES) as Array<[GcodeFeatureRole, number]>).map(([role, index]) => [index, role])
)

/** The shown name of a feature role, by its index into `GCODE_FEATURE_NAMES`; unknown indices read "Other". */
export function gcodeFeatureLabel(roleIndex: number): string {
  const role = ROLE_BY_INDEX.get(roleIndex) ?? 'other'
  return GCODE_FEATURE_LABELS[role]()
}
