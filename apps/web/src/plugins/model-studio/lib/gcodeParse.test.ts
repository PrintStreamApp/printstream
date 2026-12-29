import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RACK_GCODE, TWO_OBJECTS } from './gcodePlates.testkit'
import { GCODE_FEATURE_COLORS, GCODE_FEATURE_NAMES, GCODE_FEATURE_ROLES } from './gcodeFeatureRoles'
import { parseGcodeLayers } from './gcodeParse'

/** Compare positions tolerant of Float32Array precision. */
function assertCloseArray(actual: Float32Array, start: number, expected: number[]): void {
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[start + i]! - expected[i]!) < 1e-3, `index ${start + i}: ${actual[start + i]} != ${expected[i]}`)
  }
}

test('parseGcodeLayers groups extrusion by Z height and ignores travel z-hops', () => {
  // Two print layers at Z=0.2 and Z=0.4, with a travel z-hop (Z=1) between extrusions
  // that must NOT count as its own layer.
  const gcode = [
    'G90', 'M82',
    'G1 Z0.2 F600',
    'G1 X0 Y0 E0',          // position only (no extrusion length yet)
    'G1 X10 Y0 E1',         // layer 0 extrude
    'G1 X10 Y10 E2',        // layer 0 extrude
    'G1 Z1 F600',           // travel z-hop (no XY, no extrude) -> ignored
    'G0 X0 Y0',             // travel move on layer 0
    'G1 Z0.4 F600',
    'G1 X10 Y0 E3',         // layer 1 extrude
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.layerCount, 2)
  // Layer 0 has 2 extrusion segments (4 vertices); layer 1 has 1 (2 vertices).
  assert.deepEqual(parsed.extrusionLayerEnd, [4, 6])
  assert.equal(parsed.extrusionPositions.length, 6 * 3)
  // First extrusion segment runs (0,0,0.2)->(10,0,0.2).
  assertCloseArray(parsed.extrusionPositions, 0, [0, 0, 0.2, 10, 0, 0.2])
})

test('parseGcodeLayers folds machine-start purge extrusion into the explicit first layer', () => {
  const gcode = [
    'G90', 'M83',
    '; FEATURE: Custom',
    'G1 X250 Y0 Z5.8',
    'G1 X290 E10', // H2D nozzle-load line, not a print layer
    '; CHANGE_LAYER',
    '; layer num/total_layer_count: 1/1',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E1'
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.layerCount, 1)
  assert.deepEqual(parsed.layerZ, [0.2])
  assert.deepEqual(parsed.extrusionLayerEnd, [6])
  assertCloseArray(parsed.extrusionPositions, 0, [250, 0, 5.8, 290, 0, 5.8])
  assertCloseArray(parsed.extrusionPositions, 6, [0, 0, 0.2, 10, 0, 0.2])
  assert.deepEqual(Array.from(parsed.extrusionMoveIds), [0, 2, 3])
  assert.deepEqual(Array.from(parsed.travelMoveIds), [1])
})

test('parseGcodeLayers places custom layer events from reserved tags in print order', () => {
  const gcode = [
    'G90', 'M82',
    // These config values mention the tags but are not emitted events.
    '; template_custom_gcode = ; PAUSE_PRINTING',
    '; another_setting = ; COLOR_CHANGE',
    'G1 X0 Y0 Z0.2 E0',
    'G1 X10 Y0 E1',
    'G1 Z0.4',
    'G1 X20 Y0 E2',
    // Sequential printing restarts Z for the next object. The event belongs to the later 0.2mm
    // layer, not the first layer with that same height.
    'G92 E0',
    'G1 Z0.2',
    '; PAUSE_PRINTING',
    '; COLOR_CHANGE',
    'G1 X30 Y0 E1'
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)

  assert.deepEqual(parsed.layerZ, [0.2, 0.4, 0.2])
  assert.deepEqual(parsed.pauseLayers, [2])
  assert.deepEqual(parsed.filamentChangeLayers, [2])
})

test('parseGcodeLayers honors relative positioning and relative extrusion', () => {
  const gcode = [
    'G90', 'M83',           // absolute XYZ, relative E
    'G1 X0 Y0 Z0.2',
    'G1 X5 Y0 E0.5',        // relative extrude > 0 -> layer 0
    'G91',                  // relative XYZ
    'G1 X5 Y0 E0.5',        // moves to X10 -> still layer 0 (same Z)
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.layerCount, 1)
  assert.deepEqual(parsed.extrusionLayerEnd, [4])
  // Second segment is relative: from (5,0,0.2) to (10,0,0.2).
  assertCloseArray(parsed.extrusionPositions, 6, [5, 0, 0.2, 10, 0, 0.2])
})

test('parseGcodeLayers resets extrusion baseline on G92 E0 so retracts are not extrusions', () => {
  const gcode = [
    'G90', 'M82',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E5',         // layer 0 extrude
    'G92 E0',               // reset E baseline
    'G1 X10 Y10 E5',        // E5 again, but baseline reset -> still a real extrusion
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.layerCount, 1)
  // Both moves extrude (the second only because G92 reset the baseline to 0).
  assert.deepEqual(parsed.extrusionLayerEnd, [4])
})

test('parseGcodeLayers interpolates G2/G3 arc moves into segments on the arc', () => {
  // CCW quarter circle, radius 10 about the origin: (10,0) -> (0,10), I/J point to the centre.
  const gcode = [
    'G90', 'M82',
    'G1 X10 Y0 Z0.2',        // position only
    'G3 X0 Y10 I-10 J0 E5',  // extruding arc
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.layerCount, 1)
  const segCount = parsed.extrusionPositions.length / 6
  assert.ok(segCount >= 6, `arc should tessellate into many segments, got ${segCount}`)
  // Every interpolated vertex sits on the radius-10 circle.
  for (let i = 0; i < parsed.extrusionPositions.length; i += 3) {
    const vx = parsed.extrusionPositions[i]!, vy = parsed.extrusionPositions[i + 1]!
    assert.ok(Math.abs(Math.hypot(vx, vy) - 10) < 0.2, `vertex ${i / 3} off the arc: r=${Math.hypot(vx, vy)}`)
  }
  // First vertex is the start, last vertex is the commanded endpoint.
  assertCloseArray(parsed.extrusionPositions, 0, [10, 0, 0.2])
  assertCloseArray(parsed.extrusionPositions, parsed.extrusionPositions.length - 3, [0, 10, 0.2])
  // One width/height/role entry per generated segment.
  assert.equal(parsed.extrusionWidths.length, segCount)
})

test('parseGcodeLayers keeps a Z-changing (helical) arc on a single layer, not one per sub-segment', () => {
  // A spiral arc whose Z rises across the sweep: previously each interpolated sub-segment bumped
  // the layer counter, exploding layerCount. It should count as one layer (keyed off the move).
  const gcode = [
    'G90', 'M82',
    'G1 X10 Y0 Z0.2',          // position only
    'G3 X0 Y10 Z0.4 I-10 J0 E5' // extruding arc that also climbs in Z
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.layerCount, 1)
  assert.ok(parsed.extrusionPositions.length / 6 >= 6, 'arc still tessellates into many segments')
})

test('parseGcodeLayers caps arc chord length so large-radius walls stay round', () => {
  // Quarter circle at radius 100: sag tolerance alone would allow ~8mm flat chords, which read
  // as straight facets on big curved walls. Every tessellated chord must stay near 1mm.
  const gcode = [
    'G90', 'M82',
    'G1 X100 Y0 Z0.2',
    'G3 X0 Y100 I-100 J0 E5',
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  const segCount = parsed.extrusionPositions.length / 6
  assert.ok(segCount >= 150, `expected fine tessellation, got ${segCount} segments`)
  for (let seg = 0; seg < segCount; seg++) {
    const o = seg * 6
    const chord = Math.hypot(
      parsed.extrusionPositions[o + 3]! - parsed.extrusionPositions[o]!,
      parsed.extrusionPositions[o + 4]! - parsed.extrusionPositions[o + 1]!
    )
    assert.ok(chord < 1.05, `segment ${seg} chord too long: ${chord}mm`)
  }
})

test('parseGcodeLayers reads LINE_WIDTH, LAYER_HEIGHT and FEATURE per segment', () => {
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2',
    '; FEATURE: Outer wall',
    '; LINE_WIDTH: 0.42',
    'G1 X0 Y0 Z0.2',         // position only
    'G1 X10 Y0 E1',          // outer wall @ 0.42
    '; FEATURE: Sparse infill',
    '; LINE_WIDTH: 0.6',
    'G1 X10 Y10 E2',         // sparse infill @ 0.6
  ].join('\n')

  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.extrusionWidths.length, 2)
  assert.ok(Math.abs(parsed.extrusionWidths[0]! - 0.42) < 1e-6)
  assert.ok(Math.abs(parsed.extrusionWidths[1]! - 0.6) < 1e-6)
  assert.ok(Math.abs(parsed.extrusionHeights[0]! - 0.2) < 1e-6)
  // Outer wall -> palette index 2, Sparse infill -> index 4.
  assert.deepEqual(Array.from(parsed.extrusionRoles), [2, 4])
})

test('parseGcodeLayers accumulates per-feature time, filament usage, and the header total', () => {
  const gcode = [
    '; total estimated time: 1m 30s',
    'G90', 'M82',
    'G1 Z0.2 F600',
    'G1 X0 Y0 E0',
    '; FEATURE: Outer wall',
    'G1 X60 Y0 E2 F1200',  // 60mm at 20mm/s -> 3s, 2mm filament
    '; FEATURE: Sparse infill',
    'G1 X60 Y30 E3 F600',  // 30mm at 10mm/s -> 3s, 1mm filament
    'G0 X0 Y0 F6000',      // 67.08mm travel at 100mm/s -> ~0.67s
  ].join('\n')

  const { stats } = parseGcodeLayers(gcode)
  assert.equal(stats.headerTotalSeconds, 90)
  assert.ok(Math.abs(stats.featureSeconds[2]! - 3) < 1e-6, `outer wall ${stats.featureSeconds[2]}`)
  assert.ok(Math.abs(stats.featureSeconds[4]! - 3) < 1e-6, `infill ${stats.featureSeconds[4]}`)
  // Travel = the XY return (67.08mm at 100mm/s). The initial Z move (0.2mm at 10mm/s) comes before
  // the first printed line, so it is prepare time.
  assert.ok(Math.abs(stats.travelSeconds - Math.hypot(60, 30) / 100) < 1e-3, `travel ${stats.travelSeconds}`)
  assert.ok(Math.abs(stats.prepareSeconds - 0.02) < 1e-9, `prepare ${stats.prepareSeconds}`)
  assert.ok(Math.abs(stats.totalSeconds - (6 + stats.travelSeconds)) < 1e-9)
  assert.equal(stats.filamentMm, 3)
  assert.ok(Math.abs(stats.maxZ - 0.2) < 1e-9)
})

test('parseGcodeDuration formats via the header regex: hours and days', () => {
  const gcode = ['; model printing time: 8m 2s; total estimated time: 1d 2h 3m 4s', 'G90'].join('\n')
  const { stats } = parseGcodeLayers(gcode)
  assert.equal(stats.headerTotalSeconds, 86400 + 2 * 3600 + 3 * 60 + 4)
})

test('a retract is an E-only move; a retract fused with a Z-hop is not', () => {
  // BambuStudio's classifier requires ZERO motion on X, Y and Z for a Retract/Unretract
  // (GCodeProcessor.cpp:4047-4064). A combined `G1 Z0.6 E-0.8` is a Travel and earns no marker.
  const gcode = [
    'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1',
    'G1 E-0.8 F1800',        // pure retract -> marker
    'G1 X20 Y0 F30000',      // travel
    'G1 E0.8 F1800',         // pure unretract -> marker
    'G1 X30 Y0 E1',
    'G1 Z0.6 E-0.8 F1800'    // retract fused with a Z-hop -> NOT a marker
  ].join('\n')
  const parsed = parseGcodeLayers(gcode)
  const kinds = [...parsed.markerKinds]
  assert.equal(kinds.filter((kind) => kind === 0).length, 1, 'one retract')
  assert.equal(kinds.filter((kind) => kind === 1).length, 1, 'one unretract')
})

test('a wipe region is its own path, and leaves the travel bucket', () => {
  // Wipe wins over the E sign in BambuStudio's classifier, so every move between the tags is a
  // wipe. Before this they were drawn as travel and their time was reported as travel time.
  const gcode = [
    'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1',
    ';WIPE_START',
    'G1 X8 Y0 E-0.4 F600',
    'G1 X6 Y0 E-0.4 F600',
    ';WIPE_END',
    'G1 X20 Y0 F30000'
  ].join('\n')
  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.wipePositions.length / 6, 2, 'both wipe moves are wipe segments')
  assert.equal(parsed.travelKinds.length, 1, 'only the real travel remains a travel')
  assert.ok(parsed.stats.wipeSeconds > 0, 'wipe time is tallied')
  // The Travel legend row must describe the travel the Travel swatch draws, so wipe time is not
  // folded into it.
  const wipeTime = (2 * 2) / (600 / 60)
  assert.ok(Math.abs(parsed.stats.wipeSeconds - wipeTime) < 1e-6)
})

test('a seam is emitted at the midpoint of an outer wall loop that closes on itself', () => {
  // Ported from GCodeProcessor.cpp:4365-4407. The run's start vertex is the position BEFORE the
  // first outer-wall extrusion, and the end is the position before the move that ends the run;
  // within 0.25mm of each other, the seam is their midpoint.
  const closed = [
    'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42',
    'G1 X0 Y0 Z0.2 F1200',
    '; FEATURE: Outer wall',
    'G1 X10 Y0 E1',
    'G1 X10 Y10 E1',
    'G1 X0 Y10 E1',
    'G1 X0 Y0 E1',          // back to the start: a closed loop
    '; FEATURE: Sparse infill',
    'G1 X5 Y5 E1'           // ends the outer-wall run
  ].join('\n')
  const seams = [...parseGcodeLayers(closed).markerKinds].filter((kind) => kind === 2)
  assert.equal(seams.length, 1, 'one closed loop, one seam')
  const parsed = parseGcodeLayers(closed)
  const seamIndex = [...parsed.markerKinds].indexOf(2)
  // Loop start (0,0) and loop end (0,0) -> midpoint (0,0).
  assert.ok(Math.abs(parsed.markerPositions[seamIndex * 3]!) < 1e-6)
  assert.ok(Math.abs(parsed.markerPositions[seamIndex * 3 + 1]!) < 1e-6)

  // An outer-wall run that does NOT return near its start is not a seam.
  const open = [
    'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42',
    'G1 X0 Y0 Z0.2 F1200',
    '; FEATURE: Outer wall',
    'G1 X10 Y0 E1',
    'G1 X20 Y0 E1',
    '; FEATURE: Sparse infill',
    'G1 X25 Y5 E1'
  ].join('\n')
  assert.equal([...parseGcodeLayers(open).markerKinds].filter((kind) => kind === 2).length, 0)
})

test('an overhang wall continues a seam run rather than ending it', () => {
  // Studio's end test excludes BOTH erExternalPerimeter and erOverhangPerimeter, so a loop that
  // dips into an overhang mid-way is still one loop with one seam.
  const gcode = [
    'G90', 'M83', '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42',
    'G1 X0 Y0 Z0.2 F1200',
    '; FEATURE: Outer wall',
    'G1 X10 Y0 E1',
    '; FEATURE: Overhang wall',
    'G1 X10 Y10 E1',
    '; FEATURE: Outer wall',
    'G1 X0 Y10 E1',
    'G1 X0 Y0 E1',
    '; FEATURE: Sparse infill',
    'G1 X5 Y5 E1'
  ].join('\n')
  const seams = [...parseGcodeLayers(gcode).markerKinds].filter((kind) => kind === 2)
  assert.equal(seams.length, 1, 'the overhang did not split the loop into two runs')
})

test('parseGcodeLayers records per-segment speed, flow, fan and temperature', () => {
  // F1200 = 20 mm/s. Over 10mm the move extrudes 1mm of 1.75mm filament, so
  // mm3_per_mm = (1/10) * pi*(1.75/2)^2 = 0.24053, and flow = 20 * 0.24053 = 4.8106 mm3/s
  // (BambuStudio's `volumetric_rate() = feedrate * mm3_per_mm`).
  const gcode = [
    '; filament_diameter: 1.75,1.75',
    'G90', 'M82',
    'M104 S220',
    'M106 S255',
    '; LAYER_HEIGHT: 0.2',
    '; LINE_WIDTH: 0.42',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2',
    'G1 X10 Y0 E1 F1200'
  ].join('\n')
  const parsed = parseGcodeLayers(gcode)
  assert.equal(parsed.extrusionFeedrates.length, 1)
  assert.ok(Math.abs(parsed.extrusionFeedrates[0]! - 20) < 1e-6, 'mm/s, not the raw mm/min F word')
  assert.ok(Math.abs(parsed.extrusionVolumetric[0]! - 4.8106) < 1e-3, `flow was ${parsed.extrusionVolumetric[0]}`)
  assert.equal(parsed.extrusionFanSpeeds[0], 100, 'S255 is 100%, not 255')
  assert.equal(parsed.extrusionTemperatures[0], 220)
})

test('only the part-cooling fan counts: M106 P2 is the auxiliary fan, not part cooling', () => {
  // Bambu addresses the side fan as P2 and the chamber fan as P3. Reading every M106 into one
  // number made a chamber fan read as part cooling, so the Fan speed view showed the wrong duty.
  const gcode = [
    'G90', 'M82', '; FEATURE: Outer wall', 'G1 X0 Y0 Z0.2 F1200',
    'M106 S128',        // part cooling to ~50%
    'G1 X10 Y0 E1',
    'M106 P2 S255',     // auxiliary fan full: must not touch the part-cooling reading
    'G1 X20 Y0 E2',
    'M106 P1 S0',       // explicit part-cooling port off
    'G1 X30 Y0 E3',
    'M107',             // fan off
    'G1 X40 Y0 E4'
  ].join('\n')
  const parsed = parseGcodeLayers(gcode)
  assert.deepEqual([...parsed.extrusionFanSpeeds], [50, 50, 0, 0])
})

test('a travel move takes its colour kind from the SIGN of its E delta', () => {
  // BambuStudio's Travel_Colors: 0 Move, 1 Extrude, 2 Retract (LegacyRenderer.cpp:1788-1792).
  const gcode = [
    'G90', 'M83', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1',      // extrusion, not travel
    'G1 X20 Y0',         // plain travel -> Move
    'G1 X30 Y0 E-0.8',   // wipe while retracting -> Retract
    'G1 X40 Y0 E0.8'     // travel while extruding -> counts as an extrusion, not a travel
  ].join('\n')
  const parsed = parseGcodeLayers(gcode)
  assert.deepEqual([...parsed.travelKinds], [0, 2], 'the de-retract move extrudes, so it is a bead')
})

test('ranges span the whole print and exclude what would skew the legend', () => {
  const gcode = [
    'G90', 'M82',
    '; LAYER_HEIGHT: 0.2', '; LINE_WIDTH: 0.42', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1',
    '; LINE_WIDTH: 0.6', '; FEATURE: Sparse infill',
    'G1 X20 Y0 E2',
    // Custom G-code (priming lines, purge) extrudes at wild widths; Studio excludes erCustom from
    // the width/height ranges so real printing values are not squashed into one ramp stop.
    '; LINE_WIDTH: 8.0', '; FEATURE: Custom',
    'G1 X30 Y0 E9'
  ].join('\n')
  const { ranges } = parseGcodeLayers(gcode)
  assert.equal(ranges.lineWidth.min, 0.42)
  assert.equal(ranges.lineWidth.max, 0.6, 'the 8.0mm custom-G-code line must not define the maximum')
  assert.ok(Math.abs(ranges.layerHeight.min - 0.2) < 1e-9)
})

test('the Speed range has a travel-excluded and a travel-included form', () => {
  // BambuStudio folds travel feedrates into the Speed ramp only while travel is displayed
  // (BaseRenderer.cpp:1311). Travels are far faster, so including them compresses every printing
  // speed into the ramp's bottom; both are precomputed so the toggle re-picks rather than re-walks.
  const gcode = [
    'G90', 'M82', '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F1200',
    'G1 X10 Y0 E1 F1200',   // 20 mm/s extruding
    'G1 X20 Y0 F30000'      // 500 mm/s travelling
  ].join('\n')
  const { ranges } = parseGcodeLayers(gcode)
  assert.equal(ranges.feedrate.max, 20)
  assert.equal(ranges.feedrateWithTravel.max, 500)
})

test('print time is split between filaments, with the start counted for the first one loaded', () => {
  const { stats } = parseGcodeLayers([
    'G90', 'M83', 'T1000',
    'G1 X20 Y0 Z0.2 F1200', // before any filament is loaded, about 1s
    'T1',
    'G1 X60 Y0 E1 F1200', // 2s
    'T0',
    'G1 X0 Y0 E1 F1200', // 3s
    'T255'
  ].join('\n'))
  assert.equal(stats.filamentSeconds.length, 2)
  assert.ok(Math.abs(stats.filamentSeconds[0]! - 3) < 1e-3, `first ${stats.filamentSeconds[0]}`)
  assert.ok(Math.abs(stats.filamentSeconds[1]! - 3) < 1e-3, `second ${stats.filamentSeconds[1]}`)
  assert.ok(Math.abs(stats.filamentSeconds[0]! + stats.filamentSeconds[1]! - stats.totalSeconds - stats.prepareSeconds) < 1e-9)

  const single = parseGcodeLayers(['G90', 'M83', 'G1 X20 Y0 Z0.2 E1 F1200'].join('\n')).stats
  assert.deepEqual(single.filamentSeconds, [single.totalSeconds])
})

test('every segment knows its filament, object and auxiliary fan speed', () => {
  const parsed = parseGcodeLayers(TWO_OBJECTS)
  assert.deepEqual([...parsed.extrusionFilaments], [1, 1, 0], 'the first move belongs to the first filament loaded')
  assert.deepEqual([...parsed.extrusionObjectIds], [903, -1, 9])
  assert.deepEqual(parsed.stats.objectLabelIds, [9, 903])
  assert.deepEqual([...parsed.extrusionAuxFanSpeeds], [0, 0, 100])
  assert.deepEqual([...parsed.extrusionFanSpeeds], [0, 0, 0], 'the side and chamber fans are not part cooling')
})

test('the printed height ignores a purge above the bed in the start routine', () => {
  const { stats } = parseGcodeLayers([
    'G90', 'M83', 'G1 X0 Y0 Z5.8 F600', 'G1 X1 E20 F300',
    '; CHANGE_LAYER', '; Z_HEIGHT: 0.2', 'G1 Z0.2', 'G1 X20 Y0 E1 F1200',
    '; CHANGE_LAYER', '; Z_HEIGHT: 0.4', 'G1 Z0.4', 'G1 X0 Y0 E1 F1200'
  ].join('\n'))
  assert.equal(stats.maxZ, 0.4)
})

test('a timelapse photo in the middle of an object does not end the object', () => {
  const parsed = parseGcodeLayers([
    'G90', 'M83', 'G1 Z0.2 F600',
    '; start printing object, unique label id: 2', 'M624 AgAAAAAAAAA=',
    'G1 X10 Y0 E1 F1200',
    '; object ids of layer 1 start: 1,2', 'M624 AwAAAAAAAAA=', 'M971 S11 C10 O0 T0', '; object ids of this layer1 end: 1,2', 'M625',
    'G1 X20 Y0 E1 F1200',
    '; stop printing object, unique label id: 2', 'M625',
    'G1 X30 Y0 E1 F1200'
  ].join('\n'))
  assert.deepEqual([...parsed.extrusionObjectIds], [2, 2, -1])
})

test('heating or cooling another nozzle does not change the temperature of the moves being printed', () => {
  const gcode = [
    '; filament_map = 1,2', '; physical_extruder_map = 1,0',
    'G90', 'M83', '; FEATURE: Outer wall', 'T0', 'M104 S220', 'G1 X0 Y0 Z0.2 F1200',
    'M104 I1 S140 N0 C', // the rack cools the hotend that was just put away
    'G1 X10 Y0 E1',
    'M104 S245 T0',      // the second extruder, which answers to T0 on this machine, heats up
    'G1 X20 Y0 E1',
    'T1',
    'G1 X30 Y0 E1'
  ].join('\n')
  assert.deepEqual([...parseGcodeLayers(gcode).extrusionTemperatures], [220, 220, 245])
})

test('each segment carries the nozzle that prints it: the header map, and a nozzle the G-code names', () => {
  const parsed = parseGcodeLayers(RACK_GCODE)
  // Filament 1 prints on nozzle 1 by the map; filament 2 on nozzle 0, which the comment also names.
  assert.deepEqual([...parsed.extrusionFilaments], [0, 1, 1])
  assert.deepEqual([...parsed.extrusionNozzles], [1, 0, 0])
  assert.equal(parsed.stats.filamentChanges, 1)

  const named = parseGcodeLayers(RACK_GCODE.replace('T1\n', 'T1 H4\n'))
  assert.deepEqual([...named.extrusionNozzles], [1, 4, 4])
  // `H-1` is Bambu's "no nozzle named": the change then takes the nozzle announced for it.
  const announced = parseGcodeLayers(RACK_GCODE.replace('T1\n', 'T1 H-1\n').replace(/NN0/g, 'NN6'))
  assert.deepEqual([...announced.extrusionNozzles], [1, 6, 6])
  // With nothing announced and nothing named, the header's map decides.
  const mapped = parseGcodeLayers(RACK_GCODE.replace(/; NOZZLE_CHANGE[^\n]*\n/g, ''))
  assert.deepEqual([...mapped.extrusionNozzles], [1, 0, 0])
})

test('a line printed between a nozzle-change comment and the tool change keeps the nozzle that prints it', () => {
  // The prime tower's nozzle-change lines: the OLD filament prints them, on its own nozzle, before
  // `T1`. BambuStudio names the new nozzle here; the preview names the one doing the printing.
  const tower = RACK_GCODE.replace('; NOZZLE_CHANGE_END OF0 NF1 ON1 NN0\n', 'G1 X20 Y0 E1 F600\n; NOZZLE_CHANGE_END OF0 NF1 ON1 NN0\n')
  const parsed = parseGcodeLayers(tower)
  assert.deepEqual([...parsed.extrusionFilaments], [0, 0, 1, 1])
  assert.deepEqual([...parsed.extrusionNozzles], [1, 1, 0, 0])
  // A comment that keeps the loaded filament is a hotend swap, and takes effect at once.
  const swap = parseGcodeLayers(tower.replace(/OF0 NF1 ON1 NN0/g, 'OF0 NF0 ON1 NN3').replace('T1\n', ''))
  assert.deepEqual([...swap.extrusionNozzles], [1, 3, 3, 3])
})

test('a printer with one nozzle records none, and prints as it did', () => {
  const parsed = parseGcodeLayers('M83\nG1 X0 Y0 Z0.2 F600\nG1 X10 E1\n')
  assert.deepEqual([...parsed.extrusionNozzles], [255])
  assert.deepEqual(parsed.stats.nozzleLayout.extruderNozzleCounts, [])
})

test('filament use is split by filament and feature, and purging is net of retractions', () => {
  const { stats } = parseGcodeLayers(RACK_GCODE)
  assert.equal(stats.filamentFeatureMm[0]![2], 1) // outer wall
  assert.equal(stats.filamentFeatureMm[1]![GCODE_FEATURE_ROLES.support], 2)
  assert.equal(stats.filamentFeatureMm[1]![GCODE_FEATURE_ROLES.primeTower], 0.5)
  // The 5 mm purge stays; the retract and its matching feed cancel.
  assert.ok(Math.abs(stats.filamentPurgedMm[1]! - 5) < 1e-9)
  assert.equal(stats.filamentPurgedMm[0], 0)
  assert.deepEqual(stats.filamentDensities, [1.26, 1.24])
})

test('layer times cover the motion of each layer and feed a logarithmic range', () => {
  const { stats, ranges } = parseGcodeLayers(RACK_GCODE)
  assert.equal(stats.layerSeconds.length, 2)
  const total = stats.layerSeconds.reduce((sum, seconds) => sum + seconds, 0)
  // Lines, travel, purging and retraction all land in a layer.
  assert.ok(Math.abs(total - (stats.totalSeconds + stats.purgeSeconds + stats.retractSeconds)) < 1e-9)
  assert.equal(ranges.layerTime.log, true)
  assert.equal(ranges.layerTime.min, Math.min(...stats.layerSeconds))
  assert.equal(ranges.layerTime.max, Math.max(...stats.layerSeconds))
})

test('the start routine before the first layer is prepare time, in no layer and no line type', () => {
  const gcode = [
    'M83',
    'G1 X100 Y0 F600', // 10 s of travel
    '; FEATURE: Custom',
    'G1 X100 Y50 E5 F600', // 5 s purge line
    'G1 E-2 F120', // 1 s retract
    '; CHANGE_LAYER',
    '; FEATURE: Outer wall',
    'G1 Z0.2 F6000',
    'G1 X110 Y50 E1 F600' // 1 s
  ].join('\n')
  const { stats } = parseGcodeLayers(gcode)
  assert.ok(Math.abs(stats.prepareSeconds - 16) < 1e-9)
  assert.ok(Math.abs(stats.layerSeconds[0]! - 1) < 0.01)
  // Only the layer's own Z move is travel; the start routine's 10 s are not.
  assert.ok(stats.travelSeconds < 0.01)
  assert.equal(stats.featureSeconds[GCODE_FEATURE_ROLES.custom], 0)
  assert.ok(Math.abs(stats.totalSeconds - 1) < 0.01)
})

test('a virtual flush counts as purge: its filament, its time, and its layer', () => {
  const gcode = [
    '; change_filament_gcode = T[next_extruder]\\n; VFLUSH_START\\n;VG1 E41.5 F{x}\\n; VFLUSH_END',
    '; model printing time: 1m 0s; total estimated time: 2m 0s',
    '; total filament length [mm] : 1000.00,2000.00',
    '; total filament weight [g] : 3.00,6.00',
    '; machine_load_filament_time = 29',
    '; machine_unload_filament_time = 28',
    'M83',
    'T0',
    '; CHANGE_LAYER',
    '; FEATURE: Outer wall',
    'G1 X0 Y0 Z0.2 F6000',
    'G1 X10 Y0 E1 F600',
    'M620 S1A',
    'T1',
    '; VFLUSH_START',
    ';VG1 E41.5 F300',
    ';VG1 E100 F600',
    'SYNC T5',
    '; VFLUSH_END',
    ';VG1 E4 F600',
    'G1 E3 F180',
    'M621 S1A',
    'G1 E-0.8 F1800',
    'G1 E0.8 F1800',
    'G1 X10 Y10 E1 F600'
  ].join('\n')
  const { stats } = parseGcodeLayers(gcode)
  // 141.5 mm flushed virtually and 3 mm for real. A virtual feed outside the region takes time but
  // uses no filament, the quoted copy in the config block counts for nothing, and the retraction
  // nets to zero.
  assert.ok(Math.abs(stats.filamentPurgedMm[1]! - 144.5) < 1e-9)
  // 41.5 mm at 5 mm/s, 100 mm at 10 mm/s, 5 s of waiting, 4 mm at 10 mm/s and 3 mm at 3 mm/s.
  assert.ok(Math.abs(stats.purgeSeconds - (8.3 + 10 + 5 + 0.4 + 1)) < 1e-9)
  assert.ok(Math.abs(stats.retractSeconds - 1.6 / 30) < 1e-9)
  assert.ok(stats.layerSeconds[0]! > 24.7)
  assert.equal(stats.headerModelSeconds, 60)
  // One change on the only layer; the first load happened before it.
  assert.deepEqual(stats.layerChangeSeconds, [57])
  assert.equal(stats.prepareSeconds, 29)
  assert.deepEqual(stats.headerFilamentMm, [1000, 2000])
  assert.deepEqual(stats.headerFilamentGrams, [3, 6])
})

test('header totals belong to the filaments the header lists as used, not to the first ones', () => {
  const header = ['; total filament length [mm] : 100.00,200.00', '; total filament weight [g] : 0.30,0.60']
  const moves = ['M83', 'T0', 'G1 X0 Y0 Z0.2 F600', 'G1 X10 E1', 'T3', 'G1 X20 E1']
  const { stats } = parseGcodeLayers([...header, '; filament: 1,4', ...moves].join('\n'))
  assert.deepEqual(stats.headerFilamentMm, [100, 0, 0, 200])
  assert.deepEqual(stats.headerFilamentGrams, [0.3, 0, 0, 0.6])
  // Lists that do not pair up say nothing.
  assert.deepEqual(parseGcodeLayers([...header, '; filament: 1,2,4', ...moves].join('\n')).stats.headerFilamentMm, [])
})

test('a rack printer loads each filament once, then each change is only a switch', () => {
  const lines = (tool: string, z: number) => [tool, '; CHANGE_LAYER', `G1 X${z * 10} Y0 Z${z} E1 F600`]
  const { stats } = parseGcodeLayers([
    '; machine_load_filament_time = 15', '; machine_unload_filament_time = 28', '; machine_switch_extruder_time = 4',
    '; handle_hotend_as_extruder = 1', '; extruder_nozzle_count = 9', '; filament_nozzle_map = 1,0',
    'M83', ...lines('T0', 1), ...lines('', 2), ...lines('T1', 3), ...lines('T0', 4), ...lines('T1', 5)
  ].join('\n'))
  // The first load is prepare time; the second filament loads once, and the last two picks only switch.
  assert.equal(stats.prepareSeconds, 15)
  assert.deepEqual(stats.layerChangeSeconds, [0, 15 + 28 + 4, 4, 4, 0])
})

test('a nozzle the header does not list is placed by the extruder its filament is on', () => {
  // Copied from an H2D calibration file: nozzle 1 is mapped but not listed.
  const { stats } = parseGcodeLayers([
    '; extruder_nozzle_count = 1,0', '; extruder_nozzle_slot = 0', '; filament_map = 1,2', '; filament_nozzle_map = 0,1',
    '; machine_load_filament_time = 24', '; machine_unload_filament_time = 24', '; machine_switch_extruder_time = 5',
    'M83', 'T0', '; CHANGE_LAYER', 'G1 X0 Y0 Z0.2 F600', 'G1 X10 E1', 'T1', 'G1 X20 E1'
  ].join('\n'))
  assert.deepEqual(stats.layerChangeSeconds, [24 + 5])
})

test('without layer markers a layer\'s first line is timed into that layer, not the one below', () => {
  const gcode = 'M83\nG1 Z0.2 F600\nG1 X10 Y0 E0.5 F1200\nG1 Z0.4\nG1 X0 Y0 E0.5 F1200\nG1 Z0.6\nG1 X10 Y0 E0.5 F120\n'
  const { stats } = parseGcodeLayers(gcode)
  assert.equal(stats.layerSeconds.length, 3)
  assert.ok(Math.abs(stats.layerSeconds[0]! - 0.5) < 0.02)
  assert.ok(Math.abs(stats.layerSeconds[1]! - 0.5) < 0.02)
  assert.ok(Math.abs(stats.layerSeconds[2]! - 5) < 0.01)
})

test('support ironing and transition have rows of their own, a floating vertical shell is internal solid infill', () => {
  const gcode = 'M83\nG1 Z0.2 F600\n; FEATURE: Support transition\nG1 X10 E1 F600\n; FEATURE: Support ironing\nG1 X15 E1\n'
    + '; FEATURE: Floating vertical shell\nG1 X20 E1\n'
  assert.deepEqual([...parseGcodeLayers(gcode).extrusionRoles],
    [GCODE_FEATURE_ROLES.supportTransition, GCODE_FEATURE_ROLES.supportIroning, GCODE_FEATURE_ROLES.internalSolidInfill])
})

test('every line type has a colour, and gap infill and support have BambuStudio\'s', () => {
  assert.equal(GCODE_FEATURE_COLORS.length, GCODE_FEATURE_NAMES.length)
  assert.equal(GCODE_FEATURE_COLORS[GCODE_FEATURE_ROLES.gapInfill], 0xffffff)
  assert.equal(GCODE_FEATURE_COLORS[GCODE_FEATURE_ROLES.support], 0x00ff00)
  assert.equal(GCODE_FEATURE_COLORS[GCODE_FEATURE_ROLES.primeTower], 0xb3e3ab)
})
