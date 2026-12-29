/**
 * Uploads a scene's new textures before the frame that first shows them.
 *
 * Three uploads a texture when it reaches the first mesh that uses it, in the middle of the frame.
 * On Adreno phone chips (seen on a 620) an antialiased frame interrupted that way draws that mesh
 * with the PREVIOUS material's settings: the bed labels appear at the zone hatching's faint
 * opacity. The preview draws on demand, so the wrong picture stays up until something else moves.
 */
import * as THREE from 'three'

/** Returns the function to call on the scene before each draw; it uploads each texture once. */
export function createTextureUploader(
  renderer: Pick<THREE.WebGLRenderer, 'initTexture'>
): (root: THREE.Object3D) => void {
  /** The version of each texture already on the graphics chip. */
  const uploaded = new WeakMap<THREE.Texture, number>()

  const upload = (material: THREE.Material): void => {
    const texture = (material as Partial<THREE.MeshBasicMaterial>).map
    if (!texture?.isTexture || uploaded.get(texture) === texture.version) return
    uploaded.set(texture, texture.version)
    renderer.initTexture(texture)
  }

  return (root) => {
    root.traverseVisible((object) => {
      const { material } = object as Partial<THREE.Mesh>
      if (Array.isArray(material)) material.forEach(upload)
      else if (material) upload(material)
    })
  }
}
