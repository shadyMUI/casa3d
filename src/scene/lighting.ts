import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { Tier } from './device'

export interface LightingInput {
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  tier: Tier
  center: { x: number; z: number }
  radius: number
}

export interface LightingHandle {
  tier: Tier
  sun: THREE.DirectionalLight | null
  dispose: () => void
}

/**
 * L'ambiente è procedurale (RoomEnvironment) e identico per T1 e T2: si genera una
 * volta sola per renderer tramite PMREM e si riusa a ogni cambio di livello. Il
 * contatore serve alle misure: "generato una volta" deve essere verificabile.
 */
const environmentCache = new WeakMap<THREE.WebGLRenderer, THREE.Texture>()
let generations = 0

export function iblStats(): { generations: number } {
  return { generations }
}

function environmentFor(renderer: THREE.WebGLRenderer): THREE.Texture {
  const cached = environmentCache.get(renderer)
  if (cached) return cached
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const texture = pmrem.fromScene(room, 0.04).texture
  room.dispose()
  pmrem.dispose()
  generations += 1
  environmentCache.set(renderer, texture)
  return texture
}

/**
 * T0 Essentials: una emisferica + una direzionale, nessuna ombra, nessuna IBL.
 * T1 Studio: IBL procedurale + PBR + una ombra 1024.
 * T2 Presentazione: IBL più intensa, ombra morbida 2048, esposizione più alta.
 * L'ambiente è generato da RoomEnvironment: nessun file HDRI da spedire.
 */
export function applyLighting({ scene, renderer, tier, center, radius }: LightingInput): LightingHandle {
  const group = new THREE.Group()
  group.name = 'lighting'
  scene.add(group)

  let envTexture: THREE.Texture | null = null
  let sun: THREE.DirectionalLight | null = null

  if (tier === 'T0') {
    scene.environment = null
    group.add(new THREE.HemisphereLight(0xffffff, 0x2b2e35, 2.1))
    sun = new THREE.DirectionalLight(0xffffff, 1.5)
    sun.position.set(center.x + 8, 14, center.z + 9)
    sun.target.position.set(center.x, 0, center.z)
    group.add(sun.target, sun)
  } else {
    envTexture = environmentFor(renderer)
    scene.environment = envTexture
    scene.environmentIntensity = tier === 'T2' ? 1.0 : 0.85

    group.add(new THREE.AmbientLight(0xffffff, tier === 'T2' ? 0.22 : 0.34))

    sun = new THREE.DirectionalLight(0xfff3e0, tier === 'T2' ? 2.7 : 2.0)
    // ~45° di elevazione: un sole a picco non fa ombre utili, solo una striscia
    // sotto i muri. Così i mobili e le pareti staccano dal pavimento.
    sun.position.set(center.x + radius * 1.1, Math.max(6, radius * 1.5), center.z + radius * 1.4)
    sun.target.position.set(center.x, 0, center.z)
    sun.castShadow = true

    const shadowSize = tier === 'T2' ? 2048 : 1024
    sun.shadow.mapSize.set(shadowSize, shadowSize)
    const d = Math.max(6, radius * 1.4)
    sun.shadow.camera.left = -d
    sun.shadow.camera.right = d
    sun.shadow.camera.top = d
    sun.shadow.camera.bottom = -d
    sun.shadow.camera.near = 0.5
    sun.shadow.camera.far = 80
    sun.shadow.bias = -0.0006
    sun.shadow.normalBias = 0.025
    sun.shadow.radius = tier === 'T2' ? 4 : 2
    sun.shadow.camera.updateProjectionMatrix()

    group.add(sun.target, sun)
  }

  return {
    tier,
    sun,
    dispose: () => {
      scene.remove(group)
      sun?.shadow.map?.dispose()
      sun?.dispose()
      group.clear()
      if (scene.environment === envTexture) scene.environment = null
      // la texture d'ambiente è in cache per il renderer: non si distrugge a ogni cambio di livello
    },
  }
}
