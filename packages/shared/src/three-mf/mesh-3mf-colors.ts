/**
 * Reads the colours a standard (non-Bambu) 3MF stores on its triangles.
 *
 * The 3MF materials extension lets a triangle name a property group (`pid`) and one entry of it per
 * corner (`p1`, `p2`, `p3`). Four kinds of group carry a colour: `m:colorgroup`, core
 * `basematerials` (their display colour), `compositematerials` (base materials mixed by ratio) and
 * `multiproperties` (layers, where the top colour layer wins). Textures are not read. This follows
 * BambuStudio 2.9's reader (`bbs_3mf.cpp`, `MaterialColorResources`), so the same files open with
 * the same colours.
 */
export type ThreeMfColor = readonly [number, number, number]

/** Colours by property group id, in entry order. Null marks an entry without a colour. */
export type ThreeMfColorGroups = Map<number, Array<ThreeMfColor | null>>

interface CompositeGroup {
  baseGroupId: number
  baseIndices: number[]
  /** One list of ratios per entry, aligned with `baseIndices`. */
  ratios: number[][]
}

interface LayeredGroup {
  groupIds: number[]
  /** One list of entry indices per entry, aligned with `groupIds`. */
  indices: number[][]
}

/** One pattern per attribute name, built once: a large model asks for the same few per triangle. */
const attributePatterns = new Map<string, RegExp>()

function attribute(attrs: string, name: string): string | null {
  let pattern = attributePatterns.get(name)
  if (!pattern) {
    pattern = new RegExp(`(?:^|\\s)${name}="([^"]*)"`)
    attributePatterns.set(name, pattern)
  }
  return pattern.exec(attrs)?.[1] ?? null
}

function integerAttribute(attrs: string, name: string): number | null {
  const value = Number.parseInt(attribute(attrs, name) ?? '', 10)
  return Number.isInteger(value) ? value : null
}

function numberList(value: string | null): number[] {
  return (value ?? '').trim().split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite)
}

/** `#RRGGBB` or `#RRGGBBAA` as 0 to 1 channels; alpha is ignored, as BambuStudio ignores it. */
function parseColor(value: string | null): ThreeMfColor | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(value?.trim() ?? '')
  if (!match) return null
  return [Number.parseInt(match[1]!, 16) / 255, Number.parseInt(match[2]!, 16) / 255, Number.parseInt(match[3]!, 16) / 255]
}

/** Every `<tag id=...>...</tag>` block of a resource kind, whatever namespace prefix the file uses. */
function resourceBlocks(xml: string, tag: string): Array<{ attrs: string; body: string }> {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b([^>]*)>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`, 'g')
  return [...xml.matchAll(pattern)].map((match) => ({ attrs: match[1] ?? '', body: match[2] ?? '' }))
}

/** The attribute strings of every `<child .../>` inside a resource block. */
function childAttributes(body: string, tag: string): string[] {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b([^>]*?)/?>`, 'g')
  return [...body.matchAll(pattern)].map((match) => match[1] ?? '')
}

/** An entry of a group; an index outside it takes the first entry, as it does for triangles. */
function colorAt(groups: ThreeMfColorGroups, groupId: number, index: number): ThreeMfColor | null {
  const group = groups.get(groupId)
  if (!group || group.length === 0) return null
  return group[index >= 0 && index < group.length ? index : 0] ?? null
}

/** Mix the display colours of a composite's base materials by their ratios. */
function compositeColors(groups: ThreeMfColorGroups, composite: CompositeGroup): Array<ThreeMfColor | null> {
  return composite.ratios.map((ratios) => {
    const mixed = [0, 0, 0]
    let total = 0
    ratios.forEach((ratio, position) => {
      const baseIndex = composite.baseIndices[position]
      const color = baseIndex === undefined ? null : colorAt(groups, composite.baseGroupId, baseIndex)
      if (!color || ratio <= 0) return
      for (let channel = 0; channel < 3; channel += 1) mixed[channel]! += color[channel]! * ratio
      total += ratio
    })
    return total > 0 ? [mixed[0]! / total, mixed[1]! / total, mixed[2]! / total] : null
  })
}

/** The colour of each layered entry: the last layer that has one covers those under it. */
function layeredColors(groups: ThreeMfColorGroups, layered: LayeredGroup): Array<ThreeMfColor | null> {
  return layered.indices.map((indices) => {
    let top: ThreeMfColor | null = null
    layered.groupIds.forEach((groupId, layer) => {
      top = colorAt(groups, groupId, indices[layer] ?? 0) ?? top
    })
    return top
  })
}

/**
 * Collect the colour groups of a 3MF's model files.
 *
 * Takes every model file at once because a composite or layered group may name a group that
 * another file defines, so those two kinds are resolved after everything has been read.
 */
export function parseThreeMfColorGroups(modelXmls: readonly string[]): ThreeMfColorGroups {
  const groups: ThreeMfColorGroups = new Map()
  const composites = new Map<number, CompositeGroup>()
  const layered = new Map<number, LayeredGroup>()

  for (const xml of modelXmls) {
    for (const block of resourceBlocks(xml, 'colorgroup')) {
      const id = integerAttribute(block.attrs, 'id')
      if (id !== null) groups.set(id, childAttributes(block.body, 'color').map((attrs) => parseColor(attribute(attrs, 'color'))))
    }
    for (const block of resourceBlocks(xml, 'basematerials')) {
      const id = integerAttribute(block.attrs, 'id')
      if (id !== null) groups.set(id, childAttributes(block.body, 'base').map((attrs) => parseColor(attribute(attrs, 'displaycolor'))))
    }
    for (const block of resourceBlocks(xml, 'compositematerials')) {
      const id = integerAttribute(block.attrs, 'id')
      const baseGroupId = integerAttribute(block.attrs, 'matid')
      if (id === null || baseGroupId === null) continue
      composites.set(id, {
        baseGroupId,
        baseIndices: numberList(attribute(block.attrs, 'matindices')),
        ratios: childAttributes(block.body, 'composite').map((attrs) => numberList(attribute(attrs, 'values')))
      })
    }
    for (const block of resourceBlocks(xml, 'multiproperties')) {
      const id = integerAttribute(block.attrs, 'id')
      if (id === null) continue
      layered.set(id, {
        groupIds: numberList(attribute(block.attrs, 'pids')),
        indices: childAttributes(block.body, 'multi').map((attrs) => numberList(attribute(attrs, 'pindices')))
      })
    }
  }

  for (const [id, composite] of composites) groups.set(id, compositeColors(groups, composite))
  for (const [id, group] of layered) groups.set(id, layeredColors(groups, group))
  return groups
}

/** Whether any group holds a colour at all, which decides if the file is worth mapping. */
export function hasThreeMfColors(groups: ThreeMfColorGroups): boolean {
  return [...groups.values()].some((group) => group.some((color) => color !== null))
}

/** What a corner without a colour shows, as in BambuStudio: mid grey. */
const UNCOLORED_BYTE = 128

/** The colours of one mesh, with whether any of them came from the file rather than the grey default. */
export interface ThreeMfMeshColors {
  /** RGBA bytes, twelve per triangle (see `source-color-bytes.ts`). */
  bytes: Uint8Array
  /** False when every corner fell back to grey, i.e. the mesh has no colour of its own. */
  hasColor: boolean
}

/** A colour as three bytes in one number, or -1 for "none". Cheap to keep per corner while reading. */
function packedColor(groups: ThreeMfColorGroups, groupId: number | null, index: number): number {
  const color = groupId === null ? null : colorAt(groups, groupId, index)
  if (!color) return -1
  return (Math.round(color[0] * 255) << 16) | (Math.round(color[1] * 255) << 8) | Math.round(color[2] * 255)
}

function writeCorner(bytes: Uint8Array, corner: number, packed: number): void {
  const offset = corner * 4
  bytes[offset] = packed < 0 ? UNCOLORED_BYTE : (packed >> 16) & 255
  bytes[offset + 1] = packed < 0 ? UNCOLORED_BYTE : (packed >> 8) & 255
  bytes[offset + 2] = packed < 0 ? UNCOLORED_BYTE : packed & 255
  bytes[offset + 3] = 255
}

/**
 * The corner colours of a mesh's triangles.
 *
 * A triangle without `pid` takes its object's; a missing `p1` takes the object's `pindex`, and a
 * missing `p2` or `p3` repeats `p1`. A corner whose own group gives no colour takes the object's,
 * and one that still has none is grey rather than transparent, so the whole model takes part in
 * the mapping.
 *
 * Most coloured files give the object one colour and say nothing per triangle. Those are filled in
 * one pass without looking at a single triangle's attributes, which is what keeps a large
 * single-colour model as quick to read as an uncoloured one.
 *
 * @param triangleCount How many triangles the mesh keeps.
 * @param triangleAttrs The attribute text of each of them in mesh order, or null when no triangle
 *   names a property (`pid` or `p1`) and the object's colour is all there is.
 * @param objectAttrs The attribute text of their `<object>` element.
 */
export function readThreeMfMeshColors(
  groups: ThreeMfColorGroups,
  triangleCount: number,
  triangleAttrs: readonly string[] | null,
  objectAttrs: string
): ThreeMfMeshColors {
  const objectGroupId = integerAttribute(objectAttrs, 'pid')
  const objectIndex = integerAttribute(objectAttrs, 'pindex') ?? 0
  const bytes = new Uint8Array(triangleCount * 12)

  const objectColor = packedColor(groups, objectGroupId, objectIndex)
  if (!triangleAttrs) {
    for (let corner = 0; corner < triangleCount * 3; corner += 1) writeCorner(bytes, corner, objectColor)
    return { bytes, hasColor: objectColor >= 0 }
  }

  let hasColor = false
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const { groupId, indices } = triangleProperties(triangleAttrs[triangle] ?? '', objectGroupId, objectIndex)
    for (let corner = 0; corner < 3; corner += 1) {
      // A triangle bound to a group without colour (a texture group, for one) shows its object's
      // colour, as in BambuStudio (`standard_3mf_corner_color`), and only then grey.
      const own = packedColor(groups, groupId, indices[corner]!)
      const packed = own >= 0 ? own : objectColor
      if (packed >= 0) hasColor = true
      writeCorner(bytes, triangle * 3 + corner, packed)
    }
  }
  return { bytes, hasColor }
}

/** The four property attributes of a triangle, found in one scan of its attribute text. */
const TRIANGLE_PROPERTY_PATTERN = /\s(pid|p1|p2|p3)="(-?\d+)"/g

function triangleProperties(
  attrs: string,
  objectGroupId: number | null,
  objectIndex: number
): { groupId: number | null; indices: [number, number, number] } {
  let groupId = objectGroupId
  let p1: number | null = null
  let p2: number | null = null
  let p3: number | null = null
  TRIANGLE_PROPERTY_PATTERN.lastIndex = 0
  for (let match = TRIANGLE_PROPERTY_PATTERN.exec(attrs); match; match = TRIANGLE_PROPERTY_PATTERN.exec(attrs)) {
    const value = Number.parseInt(match[2]!, 10)
    if (match[1] === 'pid') groupId = value
    else if (match[1] === 'p1') p1 = value
    else if (match[1] === 'p2') p2 = value
    else p3 = value
  }
  const first = p1 ?? objectIndex
  return { groupId, indices: [first, p2 ?? first, p3 ?? first] }
}
