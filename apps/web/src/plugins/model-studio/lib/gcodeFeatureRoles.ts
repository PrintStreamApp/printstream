/**
 * BambuStudio's G-code feature roles: the labels it emits in `; FEATURE:` and the index each one
 * occupies in the preview's colour palette.
 *
 * Its own tiny module, THREE-free, because two very different consumers need the numbering and
 * neither should drag the other in: the preview (`gcodePreview.ts` and the bead modules, which
 * import the whole Three.js graph) and `gcodeConflicts.ts` (a pure segment scan that could otherwise run in a
 * worker or a plain node test). Importing the preview for six integers made the renderer an eager
 * dependency of the scanner.
 *
 * {@link GCODE_FEATURE_ROLES} is DERIVED from {@link GCODE_FEATURE_NAMES}, not written out beside
 * it. A hand-kept map is the same hazard as the bare indices it replaced: inserting a role shifts
 * every later index, and a parallel structure that did not move with it would keep answering the
 * old numbers with nothing to fail. `gcodeFeatureRoles.test.ts` pins the two together.
 */

/** Display names, parallel to {@link GCODE_FEATURE_COLORS} (Bambu's role labels). */
export const GCODE_FEATURE_NAMES: ReadonlyArray<string> = [
  'Other',
  'Inner wall',
  'Outer wall',
  'Overhang wall',
  'Sparse infill',
  'Internal solid infill',
  'Top surface',
  'Bottom surface',
  'Ironing',
  'Bridge',
  'Gap infill',
  'Skirt',
  'Brim',
  'Support',
  'Support interface',
  'Support transition',
  'Support ironing',
  'Prime tower',
  'Custom',
  'Flush'
]

function roleIndex(label: string): number {
  const index = GCODE_FEATURE_NAMES.indexOf(label)
  // Thrown at module load rather than answered with -1: a wrong role silently exempts the wrong
  // feature from the conflict scan, or colours a toolpath as something it is not.
  if (index < 0) throw new Error(`Unknown G-code feature role: ${label}`)
  return index
}

/** Named indices into {@link GCODE_FEATURE_NAMES}, for consumers that reason about a specific role. */
export const GCODE_FEATURE_ROLES = Object.freeze({
  other: roleIndex('Other'),
  innerWall: roleIndex('Inner wall'),
  outerWall: roleIndex('Outer wall'),
  overhangWall: roleIndex('Overhang wall'),
  sparseInfill: roleIndex('Sparse infill'),
  internalSolidInfill: roleIndex('Internal solid infill'),
  topSurface: roleIndex('Top surface'),
  bottomSurface: roleIndex('Bottom surface'),
  ironing: roleIndex('Ironing'),
  bridge: roleIndex('Bridge'),
  gapInfill: roleIndex('Gap infill'),
  skirt: roleIndex('Skirt'),
  brim: roleIndex('Brim'),
  support: roleIndex('Support'),
  supportInterface: roleIndex('Support interface'),
  supportTransition: roleIndex('Support transition'),
  supportIroning: roleIndex('Support ironing'),
  primeTower: roleIndex('Prime tower'),
  custom: roleIndex('Custom'),
  flush: roleIndex('Flush')
})

/**
 * Feature-type palette mirroring BambuStudio's `Extrusion_Role_Colors`
 * (src/slic3r/GUI/GCodeRenderer/BaseRenderer.cpp), keyed by the `; FEATURE:` names it writes
 * (ExtrusionEntity::role_to_string). Index 0 is the fallback for unknown/untagged moves.
 */
export const GCODE_FEATURE_COLORS: ReadonlyArray<number> = [
  0xe6b3b3, // 0 unknown / none
  0xffe54d, // 1 Inner wall
  0xff7d38, // 2 Outer wall
  0x1f1fff, // 3 Overhang wall
  0xb03029, // 4 Sparse infill
  0x9654cc, // 5 Internal solid infill
  0xf04040, // 6 Top surface
  0x665cc7, // 7 Bottom surface
  0xff8c69, // 8 Ironing
  0x4d80ba, // 9 Bridge
  0xffffff, // 10 Gap infill
  0x00876e, // 11 Skirt
  0x003b6e, // 12 Brim
  0x00ff00, // 13 Support
  0x008000, // 14 Support interface
  0x004000, // 15 Support transition
  0x99ff99, // 16 Support ironing
  0xb3e3ab, // 17 Prime tower
  0x5ed194, // 18 Custom
  0xd9a6f2  // 19 Flush
]

/** Everything the slicer prints to hold the model up, in whichever line type it writes it. */
export const GCODE_SUPPORT_ROLES: ReadonlySet<number> = new Set([
  GCODE_FEATURE_ROLES.support,
  GCODE_FEATURE_ROLES.supportInterface,
  GCODE_FEATURE_ROLES.supportTransition,
  GCODE_FEATURE_ROLES.supportIroning
])
