/**
 * Draws a heavy plate's beads from compact records (`gcodeBeadRecords.ts`), leaving out the ones
 * hidden behind the rest of the print.
 *
 * Two things differ from `gcodeBeadMeshView.ts`, and neither may show:
 *
 * - **The vertex shader builds the beads.** One template, repeated per group, says "ring 3, corner
 *   5"; the shader looks that ring up and places the vertex exactly where the mesh builder would.
 *   Material, fade and lighting are the same code (`gcodeBeadShading.ts`).
 * - **A frame is drawn in passes.** The first draws the groups that showed last frame. After it,
 *   `gcodeBeadCulling.ts` reports which other groups the picture so far leaves uncovered, and the
 *   next pass draws those. Normally that is the whole frame. When a lot is uncovered at once (the
 *   first frame, or a jump along the layer slider) the pass draws only the nearest part and asks
 *   again, up to {@link LATE_PASSES} times, so the graphics chip never gets the whole plate in one
 *   go: a phone gives up on that and drops the picture.
 *
 * The passes run inside one ordinary `renderer.render`, from the pass meshes' `onAfterRender`, so
 * the rest of the scene needs to know nothing about them. That needs the depth drawn so far, which
 * a canvas does not hand out, so the frame is drawn to a texture and copied to the canvas.
 */
import * as THREE from 'three'
import { createBeadCulling, type BeadCulling, type CameraLens } from './gcodeBeadCulling'
import { createInstanceList, takeGroups } from './gcodeBeadGroupList'
import {
  writeRingColor,
  BEADS_PER_GROUP,
  BEAD_CAP_END,
  BEAD_CAP_START,
  BEAD_HIDDEN,
  BEAD_RING_MASK,
  EMPTY_BEAD,
  type BeadRecords
} from './gcodeBeadRecords'
import { applyBeadFragmentShading, createBeadMaterial } from './gcodeBeadShading'
import { BEAD_PROFILE, type BeadPitch } from './gcodeBeadShape'
import type { BeadVisibility, GcodeBeadView } from './gcodeBeadView'
import { createTable, tablesFit, writeTable, TABLE_LOOKUP_GLSL } from './webglTable'

/** Passes after the first one; the last draws whatever is left. */
const LATE_PASSES = 12
/** Most groups one late pass draws before looking again at what is still uncovered. */
const GROUPS_PER_LATE_PASS = 100_000
/** Most extra frames asked for while nothing moves. One is normally enough. */
const MAX_SETTLING_FRAMES = 4

/** What a template vertex belongs to: a side of the tube, or the cap at either end of a bead. */
const PART_SIDE = 0
const PART_START_CAP = 1
const PART_END_CAP = 2
/** A side vertex of an unbroken run, whose rings are simply consecutive. */
const PART_RUN = 3

/**
 * Looks up one vertex. `position` is not a position here but the template's (ring or bead end,
 * corner of the cross-section, part).
 */
const BEAD_VERTEX_LOOKUP = `
uniform highp usampler2D uBeadTable;
uniform highp usampler2D uRingTable;
uniform highp sampler2D uRingColors;
uniform vec4 uRecordScale; // height base, height step, bead height step, half width step
uniform int uSlotEnd;
attribute uint aGroup;
varying float vMacroUp;
varying vec3 vBeadWorld;
${TABLE_LOOKUP_GLSL}
const vec4 BEAD_PROFILE[${BEAD_PROFILE.length}] = vec4[${BEAD_PROFILE.length}](${BEAD_PROFILE.map((corner) => `vec4(${corner.map((value) => value.toFixed(4)).join(', ')})`).join(', ')});

struct BeadVertex { vec3 position; vec3 normal; vec3 color; float macroUp; bool hidden; };

BeadVertex readBeadVertex() {
  int along = int(position.x);
  vec4 corner = BEAD_PROFILE[int(position.y)];
  int part = int(position.z);
  int ring = int(aGroup) + along;
  if (part != ${PART_RUN}) {
    int slot = int(aGroup) * ${BEADS_PER_GROUP} + (along >> 1);
    uint entry = texelFetch(uBeadTable, tableTexel(slot), 0).r;
    bool missing = (entry & ${BEAD_HIDDEN}u) != 0u || slot >= uSlotEnd
      || (part == ${PART_START_CAP} && (entry & ${BEAD_CAP_START}u) == 0u)
      || (part == ${PART_END_CAP} && (entry & ${BEAD_CAP_END}u) == 0u);
    if (missing) return BeadVertex(vec3(0.0), vec3(0.0, 0.0, 1.0), vec3(0.0), 0.0, true);
    ring = int(entry & ${BEAD_RING_MASK}u) + (along & 1);
  }

  uvec4 data = texelFetch(uRingTable, tableTexel(ring), 0);
  vec2 halfWidth = (vec2(data.z & 0xffffu, data.z >> 16) - 32768.0) * uRecordScale.w;
  vec2 sideways = normalize(halfWidth);
  float top = float(data.w & 0xfffffu) * uRecordScale.y + uRecordScale.x;
  float height = float((data.w >> 20) & 0x7ffu) * uRecordScale.z;

  vec3 normal = vec3(sideways * corner.z, corner.w);
  if (part == ${PART_START_CAP}) normal = vec3(-sideways.y, sideways.x, 0.0);
  if (part == ${PART_END_CAP}) normal = vec3(sideways.y, -sideways.x, 0.0);
  return BeadVertex(
    vec3(uintBitsToFloat(data.xy) + halfWidth * corner.x, top - (1.0 - corner.y) * height),
    // Rounded like the mesh's normals, which are stored as signed bytes.
    floor(normal * 127.0 + 0.5) / 127.0,
    texelFetch(uRingColors, tableTexel(ring), 0).rgb,
    float(data.w >> 31),
    false
  );
}
`

/** The template for a group that is one unbroken run: consecutive rings, no caps. */
function createRunTemplate(): THREE.BufferGeometry {
  const corners = BEAD_PROFILE.length
  const vertices: number[] = []
  const indices: number[] = []
  for (let ring = 0; ring <= BEADS_PER_GROUP; ring++) {
    for (let corner = 0; corner < corners; corner++) vertices.push(ring, corner, PART_RUN)
  }
  for (let bead = 0; bead < BEADS_PER_GROUP; bead++) pushSides(indices, bead * corners, (bead + 1) * corners)
  return templateGeometry(vertices, indices)
}

/** The template for any other group: every bead on its own, with both caps. */
function createLooseTemplate(): THREE.BufferGeometry {
  const corners = BEAD_PROFILE.length
  const vertices: number[] = []
  const indices: number[] = []
  for (let bead = 0; bead < BEADS_PER_GROUP; bead++) {
    const base = vertices.length / 3
    for (const [end, part] of [[0, PART_SIDE], [1, PART_SIDE], [0, PART_START_CAP], [1, PART_END_CAP]] as const) {
      for (let corner = 0; corner < corners; corner++) vertices.push(bead * 2 + end, corner, part)
    }
    pushSides(indices, base, base + corners)
    // The two caps face opposite ways, so one fan runs the other way round (see `pushCap`).
    const startCap = base + corners * 2
    const endCap = base + corners * 3
    for (let corner = 1; corner < corners - 1; corner++) {
      indices.push(startCap, startCap + corner + 1, startCap + corner)
      indices.push(endCap, endCap + corner, endCap + corner + 1)
    }
  }
  return templateGeometry(vertices, indices)
}

/** Join two rings of template vertices into a closed tube, wound like the mesh builder's. */
function pushSides(indices: number[], start: number, end: number): void {
  const corners = BEAD_PROFILE.length
  for (let corner = 0; corner < corners; corner++) {
    const next = (corner + 1) % corners
    indices.push(start + corner, end + next, end + corner)
    indices.push(start + corner, start + next, end + next)
  }
}

function templateGeometry(vertices: number[], indices: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  const attribute = new THREE.BufferAttribute(new Float32Array(vertices), 3)
  geometry.setAttribute('position', attribute)
  // Never read, but three shades a mesh without normals as flat facets.
  geometry.setAttribute('normal', attribute)
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1))
  return geometry
}

/**
 * One instanced mesh and the list of groups it draws.
 *
 * The list lives in a raw buffer because it is filled in the middle of a frame, after three has
 * already decided which of its own attributes to upload.
 */
class GroupBatch {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry>
  private readonly geometry = new THREE.InstancedBufferGeometry()
  /** Filled by the view, then sent by `upload`. */
  readonly list = createInstanceList()
  private buffer: WebGLBuffer | null = null
  private bufferCapacity = 0

  constructor(template: THREE.BufferGeometry, material: THREE.Material, bounds: THREE.Box3, private readonly groupCount: number) {
    for (const [name, attribute] of Object.entries(template.attributes)) this.geometry.setAttribute(name, attribute)
    this.geometry.setIndex(template.getIndex())
    this.geometry.instanceCount = 0
    this.geometry.boundingBox = bounds
    // Whether anything is in view is the culling pass's business, not three's.
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
    this.mesh = new THREE.Mesh(this.geometry, material)
    this.mesh.frustumCulled = false
  }

  /** Create the list's buffer. Before the first render: three reads the attribute when it starts. */
  attach(gl: WebGL2RenderingContext): void {
    if (this.buffer) return
    this.buffer = gl.createBuffer()
    const attribute = new THREE.GLBufferAttribute(this.buffer, gl.UNSIGNED_INT, 1, 4, this.groupCount)
    // What `InstancedBufferAttribute` sets; there is no raw-buffer version of that class.
    Object.assign(attribute, { isInstancedBufferAttribute: true, meshPerAttribute: 1 })
    // The renderer accepts raw-buffer attributes; three's types leave them out of the union.
    this.geometry.setAttribute('aGroup', attribute as unknown as THREE.BufferAttribute)
    this.upload(gl)
  }

  clear(): void {
    this.list.count = 0
    this.geometry.instanceCount = 0
  }

  /** Send the list to the graphics chip; it is what the mesh draws from then on. */
  upload(gl: WebGL2RenderingContext): void {
    const { items, count } = this.list
    this.geometry.instanceCount = count
    if (this.bufferCapacity > 0 && count === 0) return
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    if (this.bufferCapacity < count || this.bufferCapacity === 0) {
      // Room to spare, so that turning the camera does not reallocate every frame.
      this.bufferCapacity = Math.max(1024, Math.ceil(count * 1.5))
      gl.bufferData(gl.ARRAY_BUFFER, this.bufferCapacity * 4, gl.DYNAMIC_DRAW)
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, items, 0, count)
  }

  dispose(gl: WebGL2RenderingContext | null): void {
    this.geometry.dispose()
    if (this.buffer) gl?.deleteBuffer(this.buffer)
  }
}

/** Everything that exists only once there is a graphics context to draw with. */
interface BeadGpuResources {
  gl: WebGL2RenderingContext
  tables: WebGLTexture[]
  beadTable: WebGLTexture
  colorTable: WebGLTexture
  culling: BeadCulling | null
  /** Samples per pixel the canvas has, which the off-screen picture must match. */
  samples: number
}

/** Put a plate's records on screen; see `gcodeBeadView.ts` for what the result does. */
export function createBeadRecordsView(records: BeadRecords, extrusionLayerEnd: number[], pitch: BeadPitch): GcodeBeadView {
  const { beads, looseGroups, layerGroupEnd, layerSlotStart, layerBounds, ringColors, scale } = records
  const groupCount = looseGroups.length
  const layerCount = layerGroupEnd.length

  // Empty until the first frame, when `attachGpu` points them at the uploaded tables.
  const tableUniforms = {
    uBeadTable: { value: new THREE.ExternalTexture() },
    uRingTable: { value: new THREE.ExternalTexture() },
    uRingColors: { value: new THREE.ExternalTexture() }
  }
  const slotEnd = { value: 0 }
  const material = createBeadMaterial()
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, tableUniforms, {
      uSlotEnd: slotEnd,
      uRecordScale: { value: new THREE.Vector4(scale.zBase, scale.zStep, scale.heightStep, scale.widthStep) }
    })
    applyBeadLookup(shader)
    applyBeadFragmentShading(shader, pitch)
  }
  material.customProgramCacheKey = () => 'gcode-bead-records'

  // What the batches report as their size: the part of the print that is visible.
  const bounds = new THREE.Box3()
  const runTemplate = createRunTemplate()
  const looseTemplate = createLooseTemplate()
  const object = new THREE.Group()
  const passes = Array.from({ length: LATE_PASSES + 1 }, (_, index) => {
    const pass = {
      runs: new GroupBatch(runTemplate, material, bounds, groupCount),
      loose: new GroupBatch(looseTemplate, material, bounds, groupCount)
    }
    // In order, and before the rest of the scene, so all of them can hide what they cover.
    pass.runs.mesh.renderOrder = index - (LATE_PASSES + 1)
    pass.loose.mesh.renderOrder = pass.runs.mesh.renderOrder + 0.5
    object.add(pass.runs.mesh, pass.loose.mesh)
    return pass
  })

  let gpu: BeadGpuResources | null = null
  let colorsChanged = false
  let beadsChanged = false
  let firstLayer = 0
  let lastLayer = Math.max(0, layerCount - 1)
  let endGroup = groupCount
  /** Which groups showed when they were last tested; a guess the next frame starts from. */
  let shown: Uint8Array | null = null
  const drawn = new Uint8Array(groupCount)
  /** 1 for a group whose every bead is switched off, which is left out like one already drawn. */
  const hiddenGroups = new Uint8Array(groupCount)
  const toClip = new THREE.Matrix4()
  let lens: CameraLens = { near: 0, far: 1, perspective: true }
  let frameTarget: THREE.WebGLRenderTarget | null = null
  let copyToCanvas: CanvasCopy | null = null
  let nearestLayerFirst = true

  const attachGpu = (renderer: THREE.WebGLRenderer): BeadGpuResources => {
    if (gpu) return gpu
    const gl = renderer.getContext() as WebGL2RenderingContext
    if (!tablesFit(gl, records.rings.length / 4, beads.length)) {
      throw new Error('This plate has more toolpath than the graphics chip can hold')
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    const samples = gl.getParameter(gl.SAMPLES) as number
    const beadTable = createTable(gl, 'r32ui', beads)
    const ringTable = createTable(gl, 'rgba32ui', records.rings)
    const colorTable = createTable(gl, 'rgba8', ringColors)
    tableUniforms.uBeadTable.value.sourceTexture = beadTable
    tableUniforms.uRingTable.value.sourceTexture = ringTable
    tableUniforms.uRingColors.value.sourceTexture = colorTable
    colorsChanged = false
    beadsChanged = false
    for (const pass of passes) {
      pass.runs.attach(gl)
      pass.loose.attach(gl)
    }
    gpu = { gl, tables: [beadTable, ringTable, colorTable], beadTable, colorTable, culling: createBeadCulling(gl, records), samples }
    // On the graphics chip now, and nothing reads them back. The colours stay for repainting, and
    // the bead table for finding a segment's rings and switching beads off.
    records.rings = new Uint32Array(0)
    records.boxes = new Float32Array(0)
    renderer.resetState()
    return gpu
  }

  /**
   * Fill one pass with the wanted groups not yet drawn this frame, nearest layers first.
   *
   * @param wanted 1 per group to draw; groups outside the visible range are ignored.
   * @returns false when it stopped at `limit` with groups still to draw.
   */
  const fillPass = (index: number, gl: WebGL2RenderingContext, wanted: Uint8Array, limit: number): boolean => {
    const { runs, loose } = passes[index]!
    runs.clear()
    loose.clear()
    let left = limit
    const layers = lastLayer - firstLayer + 1
    for (let i = 0; i < layers && left > 0; i++) {
      const layer = nearestLayerFirst ? firstLayer + i : lastLayer - i
      const begin = layer > 0 ? layerGroupEnd[layer - 1]! : 0
      const end = Math.min(layerGroupEnd[layer]!, endGroup)
      left -= takeGroups(records, wanted, drawn, begin, end, left, runs.list, loose.list)
    }
    runs.upload(gl)
    loose.upload(gl)
    return left > 0
  }

  /** After pass `index` has been drawn: find what it left uncovered and fill the next pass. */
  const prepareNextPass = (index: number, renderer: THREE.WebGLRenderer): void => {
    if (!gpu?.culling || !frameTarget || complete || index >= LATE_PASSES) return
    const { gl, culling } = gpu
    shown = culling.test({
      framebuffer: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
      width: frameTarget.width,
      height: frameTarget.height,
      toClip,
      lens,
      firstGroup: firstLayer > 0 ? layerGroupEnd[firstLayer - 1]! : 0,
      endGroup,
      trustPrevious: index === 0
    })
    const isLastPass = index + 1 === LATE_PASSES
    complete = fillPass(index + 1, gl, shown, isLastPass ? groupCount : GROUPS_PER_LATE_PASS)
    const { runs, loose } = passes[index + 1]!
    if (runs.list.count + loose.list.count > 0) drewLate = true
    // Raw WebGL has moved the bindings three remembers; have it set everything again, starting with
    // the picture it was in the middle of.
    renderer.resetState()
    renderer.setRenderTarget(frameTarget)
  }
  /** True once a pass has drawn everything still uncovered, so the later ones have nothing to do. */
  let complete = false
  /** Whether this frame had to add groups after its first pass. */
  let drewLate = false
  /** Frames asked for since the camera or the sliders last moved. */
  let settlingFrames = 0
  passes.forEach((pass, index) => {
    pass.loose.mesh.onAfterRender = (renderer) => prepareNextPass(index, renderer)
  })

  /** The group the move slider cuts through, and how it is drawn otherwise. */
  let cut = { group: -1, loose: 0, instance: 0 }
  /** Let some of one group's beads be left out: a run's template can only draw all four. */
  const drawBeadByBead = (group: number): void => {
    const { groupInstance } = records
    if (cut.group >= 0) {
      looseGroups[cut.group] = cut.loose
      groupInstance[cut.group] = cut.instance
    }
    cut = { group, loose: looseGroups[group] ?? 0, instance: groupInstance[group] ?? 0 }
    if (group < 0) return
    looseGroups[group] = 1
    groupInstance[group] = group
  }

  const setVisible = (visibility: BeadVisibility): void => {
    settlingFrames = 0
    firstLayer = visibility.firstLayer
    lastLayer = visibility.lastLayer
    const firstSegment = lastLayer > 0 ? extrusionLayerEnd[lastLayer - 1]! / 2 : 0
    const slotsShown = Math.max(0, visibility.segmentEnd - firstSegment)
    slotEnd.value = layerSlotStart[lastLayer]! + slotsShown
    endGroup = Math.ceil(slotEnd.value / BEADS_PER_GROUP)
    drawBeadByBead(slotEnd.value % BEADS_PER_GROUP === 0 ? -1 : endGroup - 1)

    bounds.makeEmpty()
    for (let layer = firstLayer; layer <= lastLayer; layer++) {
      const o = layer * 6
      bounds.min.x = Math.min(bounds.min.x, layerBounds[o]!)
      bounds.min.y = Math.min(bounds.min.y, layerBounds[o + 1]!)
      bounds.min.z = Math.min(bounds.min.z, layerBounds[o + 2]!)
      bounds.max.x = Math.max(bounds.max.x, layerBounds[o + 3]!)
      bounds.max.y = Math.max(bounds.max.y, layerBounds[o + 4]!)
      bounds.max.z = Math.max(bounds.max.z, layerBounds[o + 5]!)
    }
  }

  /** Call `visit` for every segment that has a bead, with the bead's place in the bead table. */
  const forEachBeadSlot = (visit: (segment: number, slot: number) => void): void => {
    for (let layer = 0; layer < layerCount; layer++) {
      const firstSegment = layer > 0 ? extrusionLayerEnd[layer - 1]! / 2 : 0
      const segments = extrusionLayerEnd[layer]! / 2 - firstSegment
      const firstSlot = layerSlotStart[layer]!
      for (let i = 0; i < segments; i++) {
        if (beads[firstSlot + i] !== EMPTY_BEAD) visit(firstSegment + i, firstSlot + i)
      }
    }
  }

  /** Slot of a segment in the bead table. */
  const slotOf = (segment: number): number => {
    let low = 0
    let high = layerCount - 1
    while (low < high) {
      const middle = (low + high) >>> 1
      if (extrusionLayerEnd[middle]! / 2 <= segment) low = middle + 1
      else high = middle
    }
    return layerSlotStart[low]! + segment - (low > 0 ? extrusionLayerEnd[low - 1]! / 2 : 0)
  }

  if (layerCount > 0) {
    setVisible({ firstLayer: 0, lastLayer: layerCount - 1, segmentEnd: extrusionLayerEnd[layerCount - 1]! / 2 })
  }

  return {
    object,
    drawsSegment: (segment) => beads[slotOf(segment)] !== EMPTY_BEAD,
    setVisible,

    // Joined beads share a feature and a filament, so an unbroken run is hidden whole or not at all,
    // and its template, which knows no flags, never has to draw part of one.
    setHidden: (isHidden) => {
      settlingFrames = 0
      hiddenGroups.fill(1)
      forEachBeadSlot((segment, slot) => {
        if (isHidden(segment)) {
          beads[slot] = beads[slot]! | BEAD_HIDDEN
          return
        }
        beads[slot] = beads[slot]! & ~BEAD_HIDDEN
        hiddenGroups[Math.floor(slot / BEADS_PER_GROUP)] = 0
      })
      beadsChanged = true
    },

    paint: (colorOf) => {
      forEachBeadSlot((segment, slot) => {
        const entry = beads[slot]!
        const ring = entry & BEAD_RING_MASK
        const color = colorOf(segment)
        // A shared ring belongs to the EARLIER bead, as in the mesh, so that a change of value
        // reads as a gradient along the next bead rather than as a hard seam.
        if (entry & BEAD_CAP_START) writeRingColor(ringColors, ring, color)
        writeRingColor(ringColors, ring + 1, color)
      })
      colorsChanged = true
    },

    attach: (renderer) => {
      attachGpu(renderer)
    },

    renderFrame: (renderer, scene, camera) => {
      const { gl, culling, beadTable, colorTable, samples } = attachGpu(renderer)
      if (colorsChanged || beadsChanged) {
        if (colorsChanged) writeTable(gl, colorTable, 'rgba8', ringColors)
        if (beadsChanged) writeTable(gl, beadTable, 'r32ui', beads)
        colorsChanged = false
        beadsChanged = false
        renderer.resetState()
      }

      drawn.set(hiddenGroups)
      for (const pass of passes) {
        pass.runs.clear()
        pass.loose.clear()
      }
      scene.updateMatrixWorld()
      camera.updateMatrixWorld()
      // Nearest first, so that what is behind loses the depth test before it is shaded.
      const cameraHeight = camera.position.z - bounds.getCenter(new THREE.Vector3()).applyMatrix4(object.matrixWorld).z
      nearestLayerFirst = cameraHeight < 0
      if (!culling) {
        fillPass(0, gl, new Uint8Array(groupCount).fill(1), groupCount)
        renderer.render(scene, camera)
        return true
      }

      const previousToClip = toClip.clone()
      toClip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(object.matrixWorld)
      if (!toClip.equals(previousToClip)) settlingFrames = 0
      lens = { near: camera.near, far: camera.far, perspective: camera instanceof THREE.PerspectiveCamera }
      complete = false
      drewLate = false
      if (shown) fillPass(0, gl, shown, groupCount)

      const size = renderer.getDrawingBufferSize(new THREE.Vector2())
      frameTarget = matchingFrameTarget(frameTarget, size, samples)
      copyToCanvas ??= createCanvasCopy()
      renderer.setRenderTarget(frameTarget)
      renderer.render(scene, camera)
      renderer.setRenderTarget(null)
      copyToCanvas.draw(renderer, frameTarget.texture)
      return !drewLate || settlingFrames++ >= MAX_SETTLING_FRAMES
    },

    dispose: () => {
      for (const pass of passes) {
        pass.runs.dispose(gpu?.gl ?? null)
        pass.loose.dispose(gpu?.gl ?? null)
      }
      runTemplate.dispose()
      looseTemplate.dispose()
      material.dispose()
      frameTarget?.dispose()
      copyToCanvas?.dispose()
      gpu?.culling?.dispose()
      for (const table of gpu?.tables ?? []) gpu!.gl.deleteTexture(table)
      gpu = null
      frameTarget = null
      copyToCanvas = null
    }
  }
}

/** Swap the vertex stage's own data for the record lookup. Hooks are checked by the test. */
export function applyBeadLookup(shader: { vertexShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', () => `#include <common>\n${BEAD_VERTEX_LOOKUP}`)
    .replace('#include <color_vertex>', 'BeadVertex bead = readBeadVertex();\nvColor = vec4(bead.color, 1.0);')
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = bead.normal;')
    .replace('#include <begin_vertex>', 'vec3 transformed = bead.position;')
    .replace('#include <project_vertex>', [
      'vBeadWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      'vMacroUp = bead.macroUp;',
      '#include <project_vertex>',
      // Every vertex of a bead that is not there lands on one point off screen, so nothing is drawn.
      'if (bead.hidden) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);'
    ].join('\n'))
}

/**
 * An off-screen picture that comes out exactly like the canvas would.
 *
 * three draws to an ordinary render target in linear colour, which would average the edges of
 * shapes differently from the canvas and visibly change them. Marking the target the way three
 * marks a headset's picture makes it write finished sRGB colours there, as it does to a canvas.
 */
function matchingFrameTarget(
  existing: THREE.WebGLRenderTarget | null,
  size: THREE.Vector2,
  samples: number
): THREE.WebGLRenderTarget {
  if (existing && existing.width === size.x && existing.height === size.y) return existing
  existing?.dispose()
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    samples,
    colorSpace: THREE.SRGBColorSpace,
    // The colours are already sRGB when written, so the storage must not convert them again. Left
    // to itself, three gives the texture and its multisampled buffer different formats here.
    internalFormat: 'RGBA8',
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter
  })
  Object.assign(target, { isXRRenderTarget: true })
  return target
}

interface CanvasCopy {
  draw: (renderer: THREE.WebGLRenderer, picture: THREE.Texture) => void
  dispose: () => void
}

/** Copies a finished picture to the canvas pixel for pixel. */
function createCanvasCopy(): CanvasCopy {
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: { uPicture: { value: null } },
    vertexShader: 'in vec3 position;\nvoid main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: 'precision highp float;\nuniform sampler2D uPicture;\nout vec4 color;\nvoid main() { color = vec4(texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }'
  })
  // One triangle covering the whole canvas.
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.Camera()
  return {
    draw: (renderer, picture) => {
      material.uniforms.uPicture!.value = picture
      renderer.render(scene, camera)
    },
    dispose: () => {
      geometry.dispose()
      material.dispose()
    }
  }
}
