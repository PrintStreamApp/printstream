/**
 * GENERATED FILE - DO NOT EDIT.
 *
 * Regenerate with: node scripts/dev/generate-printer-rejected-plate-types.mjs
 * Source: BambuStudio `src/libslic3r/PrintConfig.cpp` (`curr_bed_type`) and
 * `resources/profiles/BBL/machine/<model>.json` (`not_support_bed_type`), vendored at tmp/bambustudio-src
 *
 * 6 plate types, 16 printers.
 * Read through `../plate-types.ts`, which owns the spelling and printer-name matching.
 */

/** Every plate type BambuStudio knows: the value a project stores and the label Studio shows. */
export const BAMBU_BED_TYPES: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  {
    "value": "Cool Plate",
    "label": "Cool Plate"
  },
  {
    "value": "Engineering Plate",
    "label": "Engineering Plate"
  },
  {
    "value": "High Temp Plate",
    "label": "Smooth PEI Plate / High Temp Plate"
  },
  {
    "value": "Textured PEI Plate",
    "label": "Textured PEI Plate"
  },
  {
    "value": "Supertack Plate",
    "label": "Bambu Cool Plate SuperTack"
  },
  {
    "value": "3D Effect Plate",
    "label": "3D Effect Plate"
  }
]

/** BambuStudio `printer_model` name -> the stored plate type values that printer does not take. */
export const PRINTER_REJECTED_PLATE_TYPES: Readonly<Record<string, readonly string[]>> = {
  "Bambu Lab X1 Carbon": [
    "3D Effect Plate"
  ],
  "Bambu Lab X1": [
    "3D Effect Plate"
  ],
  "Bambu Lab X1E": [
    "3D Effect Plate"
  ],
  "Bambu Lab P1P": [
    "3D Effect Plate"
  ],
  "Bambu Lab P1S": [
    "3D Effect Plate"
  ],
  "Bambu Lab A1 mini": [
    "Cool Plate",
    "Engineering Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab A1": [
    "3D Effect Plate"
  ],
  "Bambu Lab H2D": [
    "Cool Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab H2D Pro": [
    "Cool Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab H2S": [
    "Cool Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab P2S": [
    "Cool Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab H2C": [
    "Cool Plate",
    "High Temp Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab X2D": [
    "Cool Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab A2L": [
    "Cool Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab H3C": [
    "Cool Plate",
    "High Temp Plate",
    "3D Effect Plate"
  ],
  "Bambu Lab P3C": [
    "Cool Plate",
    "High Temp Plate",
    "3D Effect Plate"
  ]
}
