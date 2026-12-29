/**
 * The lights of the read-only 3D preview.
 *
 * In one place because two other things depend on exactly these: `gcodeBeadShading.ts` has its
 * lighting written out for the plated setup (three directional lights, one hemisphere, ambient),
 * and the benchmark page must light a plate the way users see it.
 */
import * as THREE from 'three'

/**
 * Add the preview's lights to a scene.
 *
 * @param options.plated a plate (project or G-code) rather than a bare STL or STEP mesh.
 * @param options.shadows the main light casts shadows; the renderer must have them enabled.
 */
export function addPreviewLights(scene: THREE.Scene, { plated, shadows }: { plated: boolean; shadows: boolean }): void {
  scene.add(new THREE.HemisphereLight(0xffffff, plated ? 0x5d646b : 0x202030, plated ? 1.05 : 0.9))

  const mainLight = new THREE.DirectionalLight(0xffffff, plated ? 0.5 : 0.6)
  mainLight.position.set(1, 1, 1)
  if (shadows) {
    mainLight.castShadow = true
    mainLight.shadow.mapSize.set(2048, 2048)
    mainLight.shadow.camera.near = 50
    mainLight.shadow.camera.far = 800
    mainLight.shadow.camera.left = -260
    mainLight.shadow.camera.right = 260
    mainLight.shadow.camera.top = 260
    mainLight.shadow.camera.bottom = -260
    mainLight.shadow.bias = -0.0004
    mainLight.shadow.normalBias = 0.04
  }
  scene.add(mainLight)
  if (!plated) return

  const keyLight = new THREE.DirectionalLight(0xfff2d8, 0.36)
  keyLight.position.set(-1.15, 0.8, 1.6)
  scene.add(keyLight)

  // Underside lift stays, but in near-neutral grey: the previous saturated
  // blues (0x7bc5ff / 0x5d98d1) tinted glossy angled faces visibly blue.
  const underLight = new THREE.DirectionalLight(0xb9c4cc, 0.12)
  underLight.position.set(-0.35, 0.2, -1)
  scene.add(underLight)

  scene.add(new THREE.AmbientLight(0x9aa4ad, 0.12))
}
