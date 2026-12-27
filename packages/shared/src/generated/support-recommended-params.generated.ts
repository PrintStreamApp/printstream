/**
 * GENERATED FILE - DO NOT EDIT.
 *
 * Regenerate with: node scripts/dev/generate-support-recommended-params.mjs
 * Source: BambuStudio `resources/profiles/BBL/filament/support_recommended_params.json` (vendored at tmp/bambustudio-src)
 *
 * Table version 3.2: 18 entries (12 for named printers, 6 defaults).
 * The matcher that reads these lives in `../support-recommended-combinations.ts`; read its header first.
 */

/** How one side of an entry is matched: against its list, or by a filament property. */
export type SupportRecommendedMatchKind = 'name' | 'type' | 'any' | 'soluble' | 'support'

/** One table entry, with the values of every param set it inherits already merged in. */
export interface SupportRecommendedParamsEntry {
  modelMatch: SupportRecommendedMatchKind
  /** Model material names or types; empty when `modelMatch` is `any`. */
  modelMaterials: readonly string[]
  supportMatch: SupportRecommendedMatchKind
  /** Support material names or types; empty when `supportMatch` is a property match. */
  supportMaterials: readonly string[]
  /** BambuStudio `printer_model` names this entry is for; empty marks a default entry. */
  printerModels: readonly string[]
  /** Higher wins. Order in the table breaks what priority and specificity leave tied. */
  priority: number
  /** The support material also suits the support base. */
  useAsSupportBase: boolean
  /** Recommended values as serialized process-config scalars. */
  params: Readonly<Record<string, string>>
}

export const SUPPORT_RECOMMENDED_PARAMS_VERSION = "3.2"

export const SUPPORT_RECOMMENDED_PARAMS: readonly SupportRecommendedParamsEntry[] = [
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PLA"
    ],
    "supportMatch": "name",
    "supportMaterials": [
      "Bambu Support For PLA/PETG",
      "Bambu Support For PLA"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 3,
    "useAsSupportBase": false,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_style": "tree_hybrid",
      "support_threshold_angle": "35",
      "raft_first_layer_expansion": "5",
      "tree_support_branch_diameter": "3",
      "tree_support_branch_diameter_angle": "7",
      "support_interface_speed": "50",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PLA"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PETG"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 1,
    "useAsSupportBase": false,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_style": "tree_hybrid",
      "support_threshold_angle": "35",
      "raft_first_layer_expansion": "5",
      "tree_support_branch_diameter": "3",
      "tree_support_branch_diameter_angle": "7",
      "support_interface_speed": "50",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PLA"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PVA"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 2,
    "useAsSupportBase": true,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_object_xy_distance": "0.2",
      "support_type": "normal(auto)",
      "tree_support_wall_count": "1",
      "support_bottom_z_distance": "0",
      "enable_support": "1",
      "support_on_build_plate_only": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PETG"
    ],
    "supportMatch": "name",
    "supportMaterials": [
      "Bambu Support For PLA/PETG"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 3,
    "useAsSupportBase": false,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_style": "tree_hybrid",
      "support_threshold_angle": "35",
      "raft_first_layer_expansion": "5",
      "tree_support_branch_diameter": "3",
      "tree_support_branch_diameter_angle": "7",
      "support_interface_speed": "50",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PETG"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PLA"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 1,
    "useAsSupportBase": false,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_style": "tree_hybrid",
      "support_threshold_angle": "35",
      "raft_first_layer_expansion": "5",
      "tree_support_branch_diameter": "3",
      "tree_support_branch_diameter_angle": "7",
      "support_interface_speed": "50",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "ABS"
    ],
    "supportMatch": "name",
    "supportMaterials": [
      "Bambu Support for ABS"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 3,
    "useAsSupportBase": false,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PA"
    ],
    "supportMatch": "name",
    "supportMaterials": [
      "Bambu Support For PA/PET",
      "Bambu ASA",
      "Bambu ABS"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 3,
    "useAsSupportBase": false,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_style": "tree_hybrid"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "TPU"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PLA"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 2,
    "useAsSupportBase": true,
    "params": {
      "enable_support": "1",
      "support_type": "tree(auto)",
      "support_on_build_plate_only": "0",
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_object_xy_distance": "0",
      "support_bottom_z_distance": "0"
    }
  },
  {
    "modelMatch": "name",
    "modelMaterials": [
      "Bambu PA6-GF"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "ABS"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 2,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "name",
    "modelMaterials": [
      "Bambu PET-CF",
      "Bambu PPA-CF",
      "Bambu PAHT-CF",
      "Bambu PA6-CF"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "ASA"
    ],
    "printerModels": [
      "Bambu Lab X2D"
    ],
    "priority": 2,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PETG"
    ],
    "supportMatch": "name",
    "supportMaterials": [
      "Bambu Support For PLA/PETG"
    ],
    "printerModels": [
      "Bambu Lab H3C",
      "Bambu Lab H2D"
    ],
    "priority": 3,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_interface_speed": "20"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PLA"
    ],
    "supportMatch": "name",
    "supportMaterials": [
      "Bambu Support For PLA/PETG"
    ],
    "printerModels": [
      "Bambu Lab P3C"
    ],
    "priority": 3,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_interface_speed": "20"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "TPU",
      "TPU-AMS"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PLA"
    ],
    "printerModels": [],
    "priority": 3,
    "useAsSupportBase": true,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_object_xy_distance": "0",
      "support_bottom_z_distance": "0"
    }
  },
  {
    "modelMatch": "any",
    "modelMaterials": [],
    "supportMatch": "type",
    "supportMaterials": [
      "PVA"
    ],
    "printerModels": [],
    "priority": 2,
    "useAsSupportBase": true,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_object_xy_distance": "0.2",
      "support_type": "normal(auto)",
      "tree_support_wall_count": "1",
      "support_bottom_z_distance": "0"
    }
  },
  {
    "modelMatch": "any",
    "modelMaterials": [],
    "supportMatch": "soluble",
    "supportMaterials": [],
    "printerModels": [],
    "priority": 2,
    "useAsSupportBase": true,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0",
      "support_object_xy_distance": "0.2"
    }
  },
  {
    "modelMatch": "any",
    "modelMaterials": [],
    "supportMatch": "support",
    "supportMaterials": [],
    "printerModels": [],
    "priority": 1,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PLA"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PETG"
    ],
    "printerModels": [],
    "priority": 1,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  },
  {
    "modelMatch": "type",
    "modelMaterials": [
      "PETG"
    ],
    "supportMatch": "type",
    "supportMaterials": [
      "PLA"
    ],
    "printerModels": [],
    "priority": 1,
    "useAsSupportBase": false,
    "params": {
      "support_top_z_distance": "0",
      "support_interface_spacing": "0",
      "support_interface_pattern": "rectilinear_interlaced",
      "independent_support_layer_height": "0"
    }
  }
]
