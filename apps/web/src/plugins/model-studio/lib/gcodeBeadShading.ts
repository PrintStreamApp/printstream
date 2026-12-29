/**
 * How a printed bead is shaded in the G-code preview: the material, its anti-moire fade, and its
 * lighting.
 *
 * Kept apart from the geometry because a plate is drawn one of two ways (a plain mesh, or the
 * culled renderer for very large plates) and both must produce the same picture. Neither may carry
 * its own copy of anything here.
 *
 * Every hook below is a string replacement on three's own shader source, which a three upgrade can
 * silently stop matching. `gcodeBeadShading.test.ts` checks each one against the installed three.
 */
import * as THREE from 'three'
import type { BeadPitch } from './gcodeBeadShape'

/** The part of three's compile hook argument this module touches. */
export type BeadShader = Pick<THREE.WebGLProgramParametersWithUniforms, 'uniforms' | 'vertexShader' | 'fragmentShader'>

/** The four chunks of three's fragment shader that turn the scene's lights into reflected light. */
const THREE_LIGHTING_BLOCK = /#include <lights_physical_fragment>\s*#include <lights_fragment_begin>\s*#include <lights_fragment_maps>\s*#include <lights_fragment_end>/

/**
 * three's physically based lighting, written out for this preview's lights.
 *
 * Same formulas as `MeshStandardMaterial` for a non-metal with no maps: GGX specular at 4%
 * reflectance with multi-scattering compensation, Lambert diffuse, and hemisphere plus ambient
 * fill. three evaluates them once per light through general-purpose structs; here the three
 * directional lights are the three lanes of one vector, so each step runs once. On a phone that
 * takes 13-16% off the whole frame, and the picture is the same to within one level in 255.
 *
 * The `#if` is what makes it safe. three writes the scene's light counts over the `NUM_*` names
 * before compiling, so a scene lit any other way gets three's own lighting back unchanged.
 *
 * Do not lower the precision to `mediump`: it visibly breaks the highlights on AMD hardware.
 */
const BEAD_LIGHTING = /* glsl */`
#if ( NUM_DIR_LIGHTS == 3 ) && ( NUM_HEMI_LIGHTS == 1 ) && ( NUM_POINT_LIGHTS == 0 ) && ( NUM_SPOT_LIGHTS == 0 ) && ( NUM_RECT_AREA_LIGHTS == 0 ) && ! defined( USE_SHADOWMAP ) && ! defined( USE_ENVMAP ) && ! defined( USE_LIGHT_PROBES )
{
  const float F0 = 0.04;
  vec3 viewDir = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);

  // Roughness, widened where the normal turns quickly so small highlights do not sparkle.
  vec3 normalChange = max(abs(dFdx(nonPerturbedNormal)), abs(dFdy(nonPerturbedNormal)));
  float roughness = min(max(roughnessFactor, 0.0525) + max(max(normalChange.x, normalChange.y), normalChange.z), 1.0);
  float alpha = roughness * roughness;
  float alpha2 = alpha * alpha;

  // One lane per light from here on.
  mat3 lightDirs = mat3(directionalLights[0].direction, directionalLights[1].direction, directionalLights[2].direction);
  mat3 lightColors = mat3(directionalLights[0].color, directionalLights[1].color, directionalLights[2].color);
  float rawNV = dot(normal, viewDir);
  float dotNV = saturate(rawNV);
  vec3 rawNL = normal * lightDirs;
  vec3 dotNL = clamp(rawNL, 0.0, 1.0);
  // |light + view|^2, which gives the half vector's dot products without building the vector.
  vec3 halfLength2 = max(2.0 + 2.0 * (viewDir * lightDirs), 1e-4);
  vec3 dotNH = clamp((rawNL + rawNV) * inversesqrt(halfLength2), 0.0, 1.0);
  vec3 dotVH = clamp(sqrt(halfLength2) * 0.5, 0.0, 1.0);

  vec3 grazing = exp2((-5.55473 * dotVH - 6.98316) * dotVH);
  vec3 fresnel = F0 * (1.0 - grazing) + grazing;
  vec3 lobe = dotNH * dotNH * (alpha2 - 1.0) + 1.0;
  vec3 distribution = RECIPROCAL_PI * alpha2 / (lobe * lobe);
  vec3 visibility = 0.5 / max(
    dotNL * sqrt(alpha2 + (1.0 - alpha2) * dotNV * dotNV) + dotNV * sqrt(alpha2 + (1.0 - alpha2) * dotNL * dotNL),
    vec3(1e-6)
  );

  // Light bounced more than once between microfacets, from three's own lookup table.
  vec2 dfg = texture2D(dfgLUT, vec2(roughness, dotNV)).rg;
  float singleBounce = dfg.x + dfg.y;
  float compensation = 1.0 + F0 * (1.0 / singleBounce - 1.0);
  const float AVERAGE_FRESNEL = F0 + (1.0 - F0) * 0.047619;
  float singleScatter = F0 * dfg.x + dfg.y;
  float multiScatter = singleScatter * AVERAGE_FRESNEL / (1.0 - (1.0 - singleBounce) * AVERAGE_FRESNEL) * (1.0 - singleBounce);

  vec3 diffuseBrdf = RECIPROCAL_PI * diffuseColor.rgb;
  vec3 fill = ambientLightColor + mix(
    hemisphereLights[0].groundColor,
    hemisphereLights[0].skyColor,
    0.5 * dot(normal, hemisphereLights[0].direction) + 0.5
  );
  reflectedLight.directSpecular = lightColors * (dotNL * fresnel * visibility * distribution) * compensation;
  reflectedLight.directDiffuse = lightColors * (dotNL * (1.0 - fresnel)) * diffuseBrdf;
  reflectedLight.indirectDiffuse = fill * diffuseBrdf * (1.0 - singleScatter - multiScatter);
}
#else
  #include <lights_physical_fragment>
  #include <lights_fragment_begin>
  #include <lights_fragment_maps>
  #include <lights_fragment_end>
#endif
`

/** Flattens a bead's normal once its pattern is too small on screen to draw; see below. */
const MOIRE_FADE = /* glsl */`
{
  float layersPerPixel = fwidth(vBeadWorld.z) / uLayerPitch;
  float beadsPerPixel = length(vec2(fwidth(vBeadWorld.x), fwidth(vBeadWorld.y))) / uBeadWidth;
  float repeatsPerPixel = mix(layersPerPixel, beadsPerPixel, vMacroUp);
  float moireFade = smoothstep(0.5, 1.5, repeatsPerPixel);
  if (moireFade > 0.0) {
    vec3 upView = viewMatrix[2].xyz;
    float upDot = dot(normal, upView);
    vec3 wallMacro = normal - upDot * upView;
    wallMacro /= max(length(wallMacro), 1e-4);
    vec3 flatMacro = upView * (upDot >= 0.0 ? 1.0 : -1.0);
    vec3 macroNormal = normalize(mix(wallMacro, flatMacro, vMacroUp));
    normal = normalize(mix(normal, macroNormal, moireFade));
  }
}
`

/** The material every bead is drawn with. The caller installs the compile hook that shades it. */
export function createBeadMaterial(): THREE.MeshStandardMaterial {
  // FrontSide, not DoubleSide: a bead is a CLOSED tube (capped at every open end, welded rings
  // through joints), so its back faces are always occluded by its own front faces and shading them
  // was pure cost: doubled per-fragment PBR work across a mesh measured at 2.6M triangles on a
  // real plate, on a preview that resets the GPU process. Back-face culling happens before fragment
  // shading, so it also drops half the raster work, and the image is identical.
  //
  // This is only safe because the winding is now consistent: `gcodePreview.test.ts` asserts every
  // triangle's geometric normal agrees with the outward normal the builder authored. It was NOT
  // consistent before (all side quads were inverted, and one cap of every path), which is what
  // DoubleSide was quietly covering for.
  return new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.FrontSide, roughness: 0.82, metalness: 0.0 })
}

/**
 * Patch the fragment stage of a bead material: the anti-moire fade, then the lighting.
 *
 * The fade is the shading analogue of mipmapping. Bead shading repeats at two pitches: vertically
 * every layer (~0.2 mm) on walls, and in-plane every bead width (~0.4 mm) on flat surfaces
 * (top/bottom skins, infill). Once a screen pixel spans about one repeat, the bright-top/dark-side
 * alternation under-samples into interference bands. The vertex stage must supply `vMacroUp` (0 =
 * wall-ish role, 1 = flat-ish role), selecting which repetition drives the fade and which macro
 * normal to converge on, and `vBeadWorld`, the world position. Walls flatten toward their
 * horizontal component, flat surfaces toward vertical (sign-matched so undersides shade correctly).
 * Close ups keep full bead detail in both cases. Assumes a Z-up world, which is how the preview
 * mounts the G-code group (no rotation).
 */
export function applyBeadFragmentShading(shader: BeadShader, pitch: BeadPitch): void {
  shader.uniforms.uLayerPitch = { value: Math.max(pitch.layerHeight, 1e-3) }
  shader.uniforms.uBeadWidth = { value: Math.max(pitch.beadWidth, 1e-3) }
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying float vMacroUp;\nvarying vec3 vBeadWorld;\nuniform float uLayerPitch;\nuniform float uBeadWidth;')
    .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\n${MOIRE_FADE}`)
    // As a function: a replacement STRING would have its `$` sequences interpreted.
    .replace(THREE_LIGHTING_BLOCK, () => BEAD_LIGHTING)
}
