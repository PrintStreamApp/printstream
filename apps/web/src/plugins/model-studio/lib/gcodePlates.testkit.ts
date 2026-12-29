/** Small G-code plates that both the parser's and the preview's tests read. */

/** Two objects in two filaments, with the side fan on for the second. */
export const TWO_OBJECTS = [
  'G90', 'M83', 'G1 Z0.2 F600',
  '; start printing object, unique label id: 903',
  'G1 X10 Y0 E1 F1200', // printed before any filament is named
  'T1',
  '; stop printing object, unique label id: 903',
  'M625',
  'G1 X20 Y0 E1 F1200', // between objects, like a prime tower
  'T0', 'M106 P2 S255', 'M106 P3 S255',
  '; start printing object, unique label id: 9',
  'G1 X20 Y10 E1 F1200',
  '; stop printing object, unique label id: 9',
  'M625',
  'M107 P2', 'M106'
].join('\n')

/** A two-filament print on a rack printer, cut down from a file sliced for an H3C by the 2.9.2.65 engine. */
export const RACK_GCODE = [
  '; filament_density: 1.26,1.24',
  '; filament_diameter: 1.75,1.75',
  '; extruder_nozzle_count = 9',
  '; extruder_nozzle_slot = 0,1,2,3,4,5,6,7,8',
  '; filament_nozzle_map = 1,0',
  'M83',
  'T0',
  '; CHANGE_LAYER',
  '; FEATURE: Outer wall',
  'G1 X0 Y0 Z0.2 F6000',
  'G1 X10 Y0 E1 F600',
  '; NOZZLE_CHANGE_START OF0 NF1 ON1 NN0',
  '; NOZZLE_CHANGE_END OF0 NF1 ON1 NN0',
  'T1',
  'G1 E5 F300',
  '; FEATURE: Support',
  'G1 X10 Y10 E2 F1200',
  '; CHANGE_LAYER',
  '; FEATURE: Prime tower',
  'G1 Z0.4 F6000',
  'G1 X0 Y10 E0.5 F1200',
  'G1 E-0.8 F1800',
  'G1 X5 Y5 F6000',
  'G1 E0.8 F1800'
].join('\n')
