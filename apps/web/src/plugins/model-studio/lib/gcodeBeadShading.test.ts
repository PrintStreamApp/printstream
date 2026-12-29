import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { applyBeadFragmentShading, createBeadMaterial, type BeadShader } from './gcodeBeadShading.js'

/** The shader three itself hands a standard material's compile hook. */
function threeShader(): BeadShader {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard
  return { uniforms: {}, vertexShader, fragmentShader }
}

test('every bead shading hook still lands on the installed three', () => {
  const shader = threeShader()
  applyBeadFragmentShading(shader, { layerHeight: 0.16, beadWidth: 0.5 })

  assert.equal(shader.uniforms.uLayerPitch!.value, 0.16)
  assert.equal(shader.uniforms.uBeadWidth!.value, 0.5)
  assert.ok(shader.fragmentShader.includes('varying vec3 vBeadWorld;'), 'the varyings hook moved')
  assert.ok(shader.fragmentShader.includes('repeatsPerPixel'), 'the moire fade hook moved')
  assert.ok(shader.fragmentShader.includes('mat3 lightDirs'), 'the lighting hook moved')
})

test('a scene lit differently keeps three\'s own lighting', () => {
  // The lean lighting is written for one arrangement of lights. three writes the counts over the
  // NUM_* names before compiling, so the guard has to name them and the original has to survive.
  const shader = threeShader()
  applyBeadFragmentShading(shader, { layerHeight: 0.2, beadWidth: 0.42 })

  assert.match(shader.fragmentShader, /#if \( NUM_DIR_LIGHTS == 3 \) && \( NUM_HEMI_LIGHTS == 1 \)/)
  const [, fallback = ''] = shader.fragmentShader.split('#else')
  for (const chunk of ['lights_physical_fragment', 'lights_fragment_begin', 'lights_fragment_maps', 'lights_fragment_end']) {
    assert.ok(THREE.ShaderLib.standard.fragmentShader.includes(`#include <${chunk}>`), `three no longer has ${chunk}`)
    assert.equal(shader.fragmentShader.split(`#include <${chunk}>`).length, 2, `${chunk} must appear once, in the fallback`)
    assert.ok(fallback.includes(`#include <${chunk}>`), `${chunk} must be in the fallback`)
  }
})

test('the names the lean lighting reads still exist in three', () => {
  // These are three's internals. A rename would fail to compile on a user's GPU and nowhere else.
  const chunks = Object.values(THREE.ShaderChunk).join('\n')
  for (const name of ['nonPerturbedNormal', 'roughnessFactor', 'dfgLUT', 'RECIPROCAL_PI', 'vViewPosition', 'isOrthographic']) {
    assert.ok(chunks.includes(name), `three no longer defines ${name}`)
  }
  for (const declaration of ['uniform DirectionalLight directionalLights[ NUM_DIR_LIGHTS ]', 'uniform HemisphereLight hemisphereLights[ NUM_HEMI_LIGHTS ]', 'uniform vec3 ambientLightColor']) {
    assert.ok(chunks.includes(declaration), `three no longer declares ${declaration}`)
  }
})

test('beads are drawn single-sided, with colours per vertex', () => {
  const material = createBeadMaterial()
  assert.equal(material.side, THREE.FrontSide)
  assert.equal(material.vertexColors, true)
  // The lean lighting assumes a non-metal.
  assert.equal(material.metalness, 0)
})
