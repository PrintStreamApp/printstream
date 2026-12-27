/**
 * GENERATED FILE - DO NOT EDIT.
 *
 * Regenerate with: node scripts/dev/generate-filament-blacklist.mjs
 * Source: BambuStudio `resources/printers/filaments_blacklist.json` (vendored at tmp/bambustudio-src)
 *
 * 80 rules (21 prohibition, 59 warning).
 * The matcher that runs these lives in `../filament-blacklist.ts`; read its header first.
 */

/** A rule either forbids the combination outright, or advises against it at one of two strengths. */
export type FilamentBlacklistAction = 'prohibition' | 'critical_warning' | 'warning'

/** Which value fills one `%s` of the description. See the generator for BambuStudio's choices. */
export type FilamentBlacklistSubstitution =
  | 'filamentName'
  | 'filamentType'
  | 'nameSuffixOrFilamentName'
  | 'amsName'
  | 'nozzleDiameter'

/**
 * One rule. Every predicate field is OPTIONAL and an absent field means "matches anything" -- that
 * is BambuStudio's semantics, not a shortcut, and there is no wildcard sentinel value.
 *
 * The string predicates are stored already lower-cased (the matcher lower-cases the query to suit),
 * with two exceptions that BambuStudio compares case-sensitively: `modelKeys` and
 * `whiteFilamentIds`.
 */
export interface FilamentBlacklistRule {
  action: FilamentBlacklistAction
  /** Raw English text, with one `%s` for each entry of `substitutions`. */
  description: string
  substitutions?: readonly FilamentBlacklistSubstitution[]
  /** Bambu help-page URL, shown as a "learn more" affordance. */
  wiki?: string
  /** Help pages for particular models, by `PrinterModel` key; these win over `wiki`. */
  wikiByModel?: Readonly<Record<string, string>>
  /** BambuStudio shows this only while a spool is being assigned, never on its print page. */
  assignmentOnly?: boolean
  /** Of the matching rules sharing a group, only the highest `priority` is reported. */
  group?: string
  priority?: number
  /** AMS generations this applies to, as `AmsUnitType`; an unknown type bypasses it. */
  amsTypes?: readonly string[]
  /** Exact, case-sensitive Bambu filament ids this applies to. */
  filamentIds?: readonly string[]
  /** Printer models this rule applies to, as `PrinterModel` keys. */
  modelKeys?: readonly string[]
  nozzleFlows?: readonly string[]
  nozzleDiameters?: readonly number[]
  /** Either `bambu lab` or `third party`; the latter means "any vendor that is not Bambu". */
  vendor?: string
  calibMode?: string
  type?: string
  types?: readonly string[]
  typeSuffix?: string
  name?: string
  nameSuffix?: string
  usedForSupport?: boolean
  usedForObject?: boolean
  hasFilamentSwitch?: boolean
  /** `ams` matches a real AMS slot; `ext` matches an external spool. */
  slot?: 'ams' | 'ext'
  extruderIds?: readonly number[]
  /** EXCLUSIONS: a filament whose name CONTAINS one of these escapes the rule. */
  whiteNames?: readonly string[]
  /** EXCLUSIONS: exact, case-sensitive filament ids that escape the rule. */
  whiteFilamentIds?: readonly string[]
}

export const FILAMENT_BLACKLIST_RULES: readonly FilamentBlacklistRule[] = [
  {
    "action": "prohibition",
    "description": "TPU is not supported by AMS.",
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-3h"
    ],
    "type": "tpu",
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "%s does not support %s printing, as filament may break in the bent PTFE tube above the toolhead.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "cf_gf_ams",
    "priority": 2,
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed"
    ],
    "vendor": "bambu lab",
    "type": "pet-cf",
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "%s does not support %s printing, as filament may break in the bent PTFE tube above the toolhead.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "cf_gf_ams",
    "priority": 2,
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed"
    ],
    "vendor": "bambu lab",
    "type": "pa6-cf",
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "%s does not support %s printing, as filament may break in the bent PTFE tube above the toolhead.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "cf_gf_ams",
    "priority": 2,
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed"
    ],
    "vendor": "bambu lab",
    "type": "pps-cf",
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the E3D high-flow nozzle and can't be used.",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "pa6-gf"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the E3D high-flow nozzle and can't be used.",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "type": "pps-cf"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the E3D high-flow nozzle and can't be used.",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "type": "pla-aero"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the E3D high-flow nozzle and can't be used.",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "type": "asa-aero"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the E3D high-flow nozzle and can't be used.",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "tpu 85a"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the E3D high-flow nozzle and can't be used.",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "tpu 90a"
  },
  {
    "action": "prohibition",
    "description": "The current filament doesn't support the TPU high-flow nozzle and can't be used.",
    "modelKeys": [
      "H2D",
      "H2DPRO"
    ],
    "nozzleFlows": [
      "tpu-high"
    ],
    "whiteFilamentIds": [
      "GFU04",
      "GFU03",
      "GFU01",
      "GFU00",
      "GFU99"
    ]
  },
  {
    "action": "prohibition",
    "description": "%s is not supported by the current 2.85 mm TPU hotend. Please confirm the filament type and try again.",
    "substitutions": [
      "filamentName"
    ],
    "assignmentOnly": true,
    "nozzleFlows": [
      "tpu-285"
    ],
    "whiteNames": [
      "2.85mm"
    ]
  },
  {
    "action": "prohibition",
    "description": "%s is not supported by the current %s hotend. Please confirm the filament type and try again.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "filamentIds": [
      "GFU06",
      "GFU97"
    ],
    "nozzleFlows": [
      "standard",
      "high",
      "tpu-high",
      "e3d-high"
    ]
  },
  {
    "action": "prohibition",
    "description": "Auto dynamic flow calibration is not supported for TPU filament.",
    "modelKeys": [
      "H2D",
      "H2DPRO",
      "A2L",
      "H3C",
      "P3C"
    ],
    "calibMode": "auto_pa",
    "type": "tpu"
  },
  {
    "action": "prohibition",
    "description": "Bambu TPU 85A is not supported for printing with 0.4 mm Standard or High Flow nozzles.",
    "modelKeys": [
      "H2D",
      "H2DPRO"
    ],
    "nozzleFlows": [
      "standard",
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "nameSuffix": "bambu tpu 85a"
  },
  {
    "action": "warning",
    "description": "How to feed TPU filament on X2D.",
    "wiki": "https://e.bambulab.com/t?c=PAxXqQu2zBgvN3ea",
    "modelKeys": [
      "X2D"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=blx2TDu3uoRdfyIx",
    "modelKeys": [
      "P2S"
    ],
    "types": [
      "tpu",
      "tpu-ams"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=fwWqpBg37Liel92N",
    "modelKeys": [
      "H2D"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=fwWqpBg37Liel92N",
    "modelKeys": [
      "H2DPRO"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=Db9YyP5qg3MHbSHD",
    "modelKeys": [
      "H2C"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=L45sIEpzy1Wz0tsV",
    "modelKeys": [
      "H2S"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=NslBZddIdsBrLEoG",
    "modelKeys": [
      "H3C"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Special attention should be paid to the feeding method of TPU.",
    "wiki": "https://e.bambulab.com/t?c=bbA3Iszb0jmcphvz",
    "modelKeys": [
      "P3C"
    ],
    "types": [
      "tpu"
    ]
  },
  {
    "action": "warning",
    "description": "Please cold pull before printing TPU to avoid clogging. You may use cold pull maintenance on the printer.",
    "nozzleFlows": [
      "standard",
      "high",
      "tpu-high",
      "e3d-high"
    ],
    "types": [
      "tpu",
      "tpu-ams"
    ]
  },
  {
    "action": "warning",
    "description": "Damp PVA will become flexible and get stuck inside AMS,please take care to dry it before use.",
    "type": "pva",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "Damp PVA is flexible and may get stuck in extruder. Dry it before use.",
    "type": "pva",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "PPS-CF is brittle and could break in bended PTFE tube above Toolhead.",
    "wiki": "https://e.bambulab.com/t?c=UC64kdlpHxN3Mb15",
    "modelKeys": [
      "H2S"
    ],
    "type": "pps-cf"
  },
  {
    "action": "warning",
    "description": "PPA-CF is brittle and could break in bended PTFE tube above Toolhead.",
    "wiki": "https://e.bambulab.com/t?c=UC64kdlpHxN3Mb15",
    "modelKeys": [
      "H2S"
    ],
    "type": "ppa-cf"
  },
  {
    "action": "warning",
    "description": "PPS-CF is brittle and could break in bended PTFE tube above Toolhead.",
    "wiki": "https://e.bambulab.com/t?c=UC64kdlpHxN3Mb15",
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "type": "pps-cf",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "PPA-CF is brittle and could break in bended PTFE tube above Toolhead.",
    "wiki": "https://e.bambulab.com/t?c=UC64kdlpHxN3Mb15",
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "type": "ppa-cf",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "Use %s in %s with caution, as it may break in the bent PTFE tube above the toolhead.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "cf_gf_ams",
    "priority": 0,
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed"
    ],
    "typeSuffix": "cf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "Use %s in %s with caution, as it may break in the bent PTFE tube above the toolhead.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "cf_gf_ams",
    "priority": 0,
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed"
    ],
    "typeSuffix": "gf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "PLA Glow may wear the %s first stage feeder. Use an external spool instead.",
    "substitutions": [
      "amsName"
    ],
    "group": "pla_glow_ams_feeder",
    "priority": 0,
    "vendor": "bambu lab",
    "type": "pla",
    "name": "bambu pla glow",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s filament may wear the %s feed inlet, has high feeding resistance. We recommend an external spool.",
    "substitutions": [
      "filamentName",
      "amsName"
    ],
    "wikiByModel": {
      "H3C": "https://e.bambulab.com/t?c=ArsDpYcoaTkZgnn1"
    },
    "group": "pla_glow_ams_feeder",
    "priority": 1,
    "amsTypes": [
      "ams-3h"
    ],
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "vendor": "bambu lab",
    "type": "pla",
    "name": "bambu pla glow",
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "%s does not support %s printing, as filament may break in the bent PTFE tube above the toolhead.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "cf_gf_ams",
    "priority": 2,
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed"
    ],
    "vendor": "bambu lab",
    "type": "ppa-cf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s filament is brittle and has high feeding resistance. Use caution when loading it through %s.",
    "substitutions": [
      "filamentType",
      "amsName"
    ],
    "group": "ams_6_7_cf_gf_feeding",
    "priority": 0,
    "amsTypes": [
      "ams-3h",
      "ams-3p"
    ],
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "types": [
      "pet-cf",
      "pa6-gf",
      "pa-gf",
      "asa-cf",
      "paht-cf",
      "pps-cf",
      "ppa-cf"
    ],
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "PPA-CF filament does not support %s feeding. Use an external spool instead.",
    "substitutions": [
      "amsName"
    ],
    "group": "ams_6_7_cf_gf_feeding",
    "priority": 2,
    "amsTypes": [
      "ams-3h"
    ],
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "vendor": "bambu lab",
    "type": "ppa-cf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s filament is brittle. Use %s feeding with caution.",
    "substitutions": [
      "filamentName",
      "amsName"
    ],
    "amsTypes": [
      "ams",
      "ams-lite",
      "ams-2-pro",
      "ams-ht",
      "ams-lite-mixed",
      "ams-3h"
    ],
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "type": "pc",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s filament is brittle. Use %s feeding with caution.",
    "substitutions": [
      "filamentName",
      "amsName"
    ],
    "amsTypes": [
      "ams-3h"
    ],
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "vendor": "bambu lab",
    "type": "pla",
    "name": "bambu pla translucent",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s may fail to load or unload due to the Filament Track Switch.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://e.bambulab.com/t?c=s0CgMOrctZiPablB",
    "group": "fila_switcher",
    "priority": 5,
    "type": "pla",
    "nameSuffix": "pla silk",
    "hasFilamentSwitch": true,
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "pc fr"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "pla silk"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "support for pa/pet"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "pva"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "support for pla"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "support for pla/petg"
  },
  {
    "action": "warning",
    "description": "Default settings may affect print quality. Adjust as needed for best results.",
    "wiki": "https://wiki.bambulab.com/en/accessories/e3d-hotend",
    "modelKeys": [
      "P1P",
      "P1S",
      "X1C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nameSuffix": "support for abs"
  },
  {
    "action": "warning",
    "description": "%s has a risk of nozzle clogging when using 0.4mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentName"
    ],
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "typeSuffix": "cf",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "%s has a risk of nozzle clogging when using 0.4mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentName"
    ],
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "X2D",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "nameSuffix": "pa6-gf",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "%s filaments are hard and brittle and could break in AMS, and there is also a risk of nozzle clogging when using 0.4mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentType"
    ],
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "X2D",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "typeSuffix": "cf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s filaments are hard and brittle and could break in AMS, and there is also a risk of nozzle clogging when using 0.4mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentType"
    ],
    "group": "cf_gf_ams",
    "priority": 1,
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "X2D",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "typeSuffix": "gf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s filaments are hard and brittle and could break in AMS, and there is also a risk of nozzle clogging when using 0.4mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentType"
    ],
    "group": "cf_gf_ams",
    "priority": 1,
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "X2D",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "nameSuffix": "pa6-gf",
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "%s has a risk of nozzle clogging when using 0.4, 0.6, 0.8mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentName"
    ],
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "X2D",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4,
      0.6,
      0.8
    ],
    "nameSuffix": "tpu 85a",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "%s has a risk of nozzle clogging when using 0.4, 0.6, 0.8mm high-flow nozzles. Use with caution.",
    "substitutions": [
      "filamentName"
    ],
    "modelKeys": [
      "H2D",
      "H2S",
      "H2DPRO",
      "H2C",
      "H2C",
      "P2S",
      "X2D",
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4,
      0.6,
      0.8
    ],
    "nameSuffix": "tpu 90a",
    "slot": "ext"
  },
  {
    "action": "warning",
    "description": "%s filament has a higher risk of clogging when printed with a 0.2mm hotend. Use another compatible hotend before printing.",
    "substitutions": [
      "filamentName"
    ],
    "modelKeys": [
      "H3C",
      "P3C"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2
    ],
    "vendor": "bambu lab",
    "type": "pla",
    "name": "bambu pla galaxy"
  },
  {
    "action": "warning",
    "description": "%s is used with the auxiliary extruder and may impact print quality.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFB00",
      "GFB01",
      "GFB02",
      "GFT01",
      "GFG00",
      "GFG02"
    ],
    "modelKeys": [
      "X2D"
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a standard %s nozzle may cause oozing.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFB02",
      "GFA11"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.6,
      0.8
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may cause oozing.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFB02",
      "GFA11"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.6,
      0.8
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may cause a clog.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFB51",
      "GFN05",
      "GFN08",
      "GFN04",
      "GFT01"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "critical_warning",
    "description": "%s is used with the auxiliary extruder and carries a higher risk, which may result in print failure or equipment malfunction.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFB51",
      "GFN05",
      "GFG50",
      "GFS03",
      "GFU02",
      "GFA05"
    ],
    "modelKeys": [
      "X2D"
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a standard %s nozzle may affect print quality.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFG01"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a standard %s nozzle may affect print quality.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA05",
      "GFA06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.6,
      0.8
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "When using an auxiliary extruder, printing %s with a standard %s nozzle may affect model quality.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFG01",
      "GFA00",
      "GFA13",
      "GFA15",
      "GFA18",
      "GFA01",
      "GFA02",
      "GFA09",
      "GFA10",
      "GFA17",
      "GFS02",
      "GFS05"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "When using an auxiliary extruder, printing %s with a standard %s nozzle may affect model quality.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2,
      0.6,
      0.8
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may result in poor quality in overhang and bridge areas of the model.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFG50"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "prohibition",
    "description": "%s is only supported for printing with the main extruder.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA11",
      "GFN06",
      "GFU04",
      "GFU03",
      "GFU01",
      "GFU00"
    ],
    "modelKeys": [
      "X2D"
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a standard %s nozzle may lead to difficult extrusion.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA15",
      "GFA17"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may affect print quality.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA05",
      "GFA06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.6,
      0.8
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "When using an auxiliary extruder, printing %s with a high-flow %s nozzle may affect model quality.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.6,
      0.8
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may lead to difficult extrusion.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA50",
      "GFN06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may lead to difficult extrusion.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFU04"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.6,
      0.8
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "%s used with a high-flow %s nozzle may lead to difficult extrusion.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFU03"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4,
      0.6,
      0.8
    ],
    "extruderIds": [
      1
    ]
  },
  {
    "action": "warning",
    "description": "When using an auxiliary extruder, printing %s with a high-flow %s nozzle may cause a clog.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA50"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "high"
    ],
    "nozzleDiameters": [
      0.4
    ],
    "extruderIds": [
      0
    ]
  },
  {
    "action": "warning",
    "description": "Affected by the Filament Track Switch, %s may fail to load or unload.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "group": "fila_switcher",
    "priority": 10,
    "filamentIds": [
      "GFA06",
      "GFA05"
    ],
    "modelKeys": [
      "X2D"
    ],
    "hasFilamentSwitch": true,
    "slot": "ams"
  },
  {
    "action": "warning",
    "description": "Affected by the Filament Track Switch, %s may fail to load or unload.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "group": "fila_switcher",
    "priority": 10,
    "filamentIds": [
      "GFA12",
      "GFA50",
      "GFS06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleDiameters": [
      0.4,
      0.6,
      0.8
    ],
    "hasFilamentSwitch": true,
    "slot": "ams"
  },
  {
    "action": "critical_warning",
    "description": "Affected by the Filament Track Switch, %s may break inside the filament tube.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "group": "fila_switcher",
    "priority": 30,
    "filamentIds": [
      "GFA11"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleDiameters": [
      0.4,
      0.6,
      0.8
    ],
    "hasFilamentSwitch": true,
    "slot": "ams",
    "extruderIds": [
      1
    ]
  },
  {
    "action": "critical_warning",
    "description": "Affected by the Filament Track Switch, %s may break inside the filament tube.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "group": "fila_switcher",
    "priority": 30,
    "filamentIds": [
      "GFB50",
      "GFB02",
      "GFB51",
      "GFC00",
      "GFU02"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleDiameters": [
      0.4,
      0.6,
      0.8
    ],
    "hasFilamentSwitch": true,
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "Affected by the Filament Track Switch, %s cannot be used. Use an external spool instead.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "group": "cf_gf_ams",
    "priority": 10,
    "filamentIds": [
      "GFN05",
      "GFN06"
    ],
    "modelKeys": [
      "X2D"
    ],
    "hasFilamentSwitch": true,
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "Affected by the Filament Track Switch, %s cannot be used. Use an external spool instead.",
    "substitutions": [
      "filamentName"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "group": "fila_switcher",
    "priority": 50,
    "filamentIds": [
      "GFA15"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2
    ],
    "hasFilamentSwitch": true,
    "slot": "ams"
  },
  {
    "action": "prohibition",
    "description": "%s is not supported with a standard %s nozzle.",
    "substitutions": [
      "filamentName",
      "nozzleDiameter"
    ],
    "wiki": "https://wiki.bambulab.com/zh/x2d/manual/filament-compatibility",
    "filamentIds": [
      "GFA12"
    ],
    "modelKeys": [
      "X2D"
    ],
    "nozzleFlows": [
      "standard"
    ],
    "nozzleDiameters": [
      0.2
    ]
  }
]

/**
 * Bambu's internal model code -> our `PrinterModel` key, derived from BambuStudio's own
 * `resources/printers/<code>.json` display names.
 *
 * `bambu-model-keys.ts` carries the same mapping for the app's own name matching;
 * `filament-blacklist.test.ts` asserts the two agree, so a future edit cannot leave the rules
 * targeting one model while the rest of the app resolves the code to another.
 */
export const BAMBU_MODEL_CODE_TO_MODEL_KEY: Readonly<Record<string, string>> = {
  "BL-P001": "X1C",
  "BL-P002": "X1",
  "C11": "P1P",
  "C12": "P1S",
  "C13": "X1E",
  "N1": "A1mini",
  "N10": "H3C",
  "N11": "P3C",
  "N2S": "A1",
  "N6": "X2D",
  "N7": "P2S",
  "N9": "A2L",
  "O1C": "H2C",
  "O1C2": "H2C",
  "O1D": "H2D",
  "O1E": "H2DPRO",
  "O1S": "H2S"
}
