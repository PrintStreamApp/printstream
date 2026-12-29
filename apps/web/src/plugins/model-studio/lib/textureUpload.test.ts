import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { createTextureUploader } from './textureUpload'

test('each visible texture is uploaded once, and again only when its picture changes', () => {
  const uploads: THREE.Texture[] = []
  const uploadNew = createTextureUploader({ initTexture: (texture) => { uploads.push(texture) } })
  const label = new THREE.Texture()
  const hidden = new THREE.Texture()
  const scene = new THREE.Scene()
  const labelMesh = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({ map: label }))
  const hiddenMesh = new THREE.Mesh(new THREE.PlaneGeometry(), [new THREE.MeshBasicMaterial({ map: hidden })])
  hiddenMesh.visible = false
  scene.add(labelMesh, hiddenMesh, new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial()))

  uploadNew(scene)
  uploadNew(scene)
  assert.deepEqual(uploads, [label])

  label.needsUpdate = true
  hiddenMesh.visible = true
  uploadNew(scene)
  assert.deepEqual(uploads, [label, label, hidden])
})
