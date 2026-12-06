import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { useProject } from '../state/project'
import { catalogEntry } from '../lib/catalog'
import { getModel, type ModelPart, type ModelSize } from '../lib/model-library'
import { registerModelMeasurer } from './model-measure'
import type { FurnitureItem } from '../shared/plan-model'
import {
  distanceToSegment,
  planBounds,
  snapDraft,
  wallBoxes,
  wallJoints,
  wallLength,
  type WallJoint,
} from '../lib/geometry'
import type { Vec2 } from '../shared/plan-model'
import type { PhotoScene } from './pathtrace/types'
import { FINISHES, finishOf, type Bucket } from './materials'
import { AdaptiveQuality, frameBudgetMs } from './quality'
import { applyLighting, iblStats, type LightingHandle } from './lighting'
import { guessDeviceTier, gpuInfo, isTouchDevice, minTier, rankTier, tierRank, type Tier } from './device'
import type { QualityPreference } from '../lib/storage'

export interface ViewerStats {
  fps: number
  frameMs: number
  scale: number
  drawCalls: number
  triangles: number
  tier: Tier
  deviceTier: Tier
  /** pixel ratio effettivo di questo frame (1× in editing, fino a 2× a T2) */
  dpr: number
  /** effetti attivi a T2: occlusione ambientale + bloom */
  post: string
  /** quante volte è stato generato il PMREM dell'ambiente (deve restare 1 per renderer) */
  ibl: string
  /** gradini di declassamento già applicati in base ai frame misurati (0–2) */
  autoDrop: number
  textures: number
  walls: number
  furniture: number
  gpu: string
}

interface Bounds {
  centerX: number
  centerZ: number
  radius: number
  width: number
  depth: number
}

/** quota a schermo: testo ancorato a un punto del pavimento (a/b = estremi del muro) */
interface Measure {
  x: number
  z: number
  text: string
  kind: '' | 'selected' | 'draft'
  a?: Vec2
  b?: Vec2
}

const formatMeters = (value: number) => `${value.toFixed(2).replace('.', ',')} m`

interface Batch {
  positions: number[]
  normals: number[]
  colors: number[]
  owners: string[]
}

const BUCKET_STYLE: Record<Bucket, { roughness: number; metalness: number }> = {
  matte: { roughness: 0.92, metalness: 0.0 },
  satin: { roughness: 0.55, metalness: 0.04 },
  metal: { roughness: 0.3, metalness: 0.8 },
}

function emptyBatch(): Batch {
  return { positions: [], normals: [], colors: [], owners: [] }
}

/** Box ruotato attorno a Y, colore per vertice, owner per triangolo (picking per faccia). */
function pushBox(
  batch: Batch,
  center: [number, number, number],
  size: [number, number, number],
  rotationY: number,
  color: THREE.Color,
  owner: string,
): void {
  const hx = Math.abs(size[0]) / 2
  const hy = Math.abs(size[1]) / 2
  const hz = Math.abs(size[2]) / 2
  if (hx < 0.0006 || hy < 0.0006 || hz < 0.0006) return

  const cos = Math.cos(rotationY)
  const sin = Math.sin(rotationY)
  const rot = (x: number, z: number): [number, number] => [x * cos + z * sin, -x * sin + z * cos]

  const faces: Array<{ n: [number, number, number]; c: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], c: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], c: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], c: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], c: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], c: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], c: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ]

  const order = [0, 1, 2, 0, 2, 3]
  for (const face of faces) {
    const [nx, nz] = rot(face.n[0], face.n[2])
    for (const index of order) {
      const [lx, ly, lz] = face.c[index]
      const [rx, rz] = rot(lx, lz)
      batch.positions.push(center[0] + rx, center[1] + ly, center[2] + rz)
      batch.normals.push(nx, face.n[1], nz)
      batch.colors.push(color.r, color.g, color.b)
    }
    batch.owners.push(owner, owner)
  }
}

function pushBoxEdges(
  target: number[],
  center: [number, number, number],
  size: [number, number, number],
  rotationY: number,
): void {
  const hx = size[0] / 2
  const hy = size[1] / 2
  const hz = size[2] / 2
  const cos = Math.cos(rotationY)
  const sin = Math.sin(rotationY)
  const rot = (x: number, z: number): [number, number] => [x * cos + z * sin, -x * sin + z * cos]
  const corners: Array<[number, number, number]> = [
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz],
    [-hx, hy, -hz], [hx, hy, -hz], [hx, hy, hz], [-hx, hy, hz],
  ]
  const pairs = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ]
  for (const [a, b] of pairs) {
    for (const index of [a, b]) {
      const [lx, ly, lz] = corners[index]
      const [rx, rz] = rot(lx, lz)
      target.push(center[0] + rx, center[1] + ly, center[2] + rz)
    }
  }
}

function disposeGroup(group: THREE.Group): void {
  for (const child of [...group.children]) {
    // i mobili con modello importato condividono geometrie e materiali con la cache:
    // si tolgono dalla scena ma non si distruggono
    if (!child.userData.shared) {
      child.traverse((object) => {
        const mesh = object as THREE.Mesh
        mesh.geometry?.dispose?.()
        const material = (object as THREE.Mesh).material
        if (Array.isArray(material)) material.forEach((item) => item.dispose())
        else material?.dispose?.()
      })
    }
    group.remove(child)
  }
}

/**
 * Carica un glTF/GLB. Per i `.gltf` multiparte i file allegati (.bin, texture) diventano
 * blob URL e il LoadingManager risolve lì i riferimenti relativi del file: nessuna
 * richiesta di rete, nessuna conversione preventiva in `.glb`.
 */
/**
 * I decoder glTF (Draco, meshopt, KTX2/Basis) si caricano una volta sola, al primo
 * modello che li richiede: il codice sta in chunk separati e i wasm in `public/`
 * (`/draco/`, `/basis/`), così il primo schermo non li scarica mai.
 */
type GLTFLoaderType = import('three/examples/jsm/loaders/GLTFLoader.js').GLTFLoader
type KTX2LoaderType = import('three/examples/jsm/loaders/KTX2Loader.js').KTX2Loader

let gltfLoaderPromise: Promise<GLTFLoaderType> | null = null
/** KTX2 vuole il renderer per sapere quali formati compressi la GPU accetta */
let ktx2Attached = false
let ktx2Loader: KTX2LoaderType | null = null
let activeRenderer: THREE.WebGLRenderer | null = null

/**
 * Il loader dei glTF con i tre decoder, costruito una volta e riusato. KTX2 si
 * aggancia alla prima chiamata in cui esiste un renderer (anche se il primo modello
 * è stato misurato prima che la scena 3D fosse pronta).
 */
async function gltfDecoder(): Promise<GLTFLoaderType> {
  gltfLoaderPromise ??= (async () => {
    const [{ GLTFLoader }, { DRACOLoader }, meshopt] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/loaders/DRACOLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ])
    const loader = new GLTFLoader()
    // niente setDecoderPath: three punta ai suoi wasm con `new URL(..., import.meta.url)`
    // e Vite li emette come asset hashati accanto ai chunk (cache del service worker compresa)
    loader.setDRACOLoader(new DRACOLoader())
    loader.setMeshoptDecoder(meshopt.MeshoptDecoder)
    return loader
  })()
  const loader = await gltfLoaderPromise
  if (!ktx2Attached && activeRenderer) {
    const { KTX2Loader } = await import('three/examples/jsm/loaders/KTX2Loader.js')
    ktx2Loader = new KTX2Loader().detectSupport(activeRenderer)
    loader.setKTX2Loader(ktx2Loader)
    ktx2Attached = true
  }
  return loader
}

async function loadGltfScene(data: ArrayBuffer, parts?: ModelPart[]): Promise<THREE.Group> {
  const loader = await gltfDecoder()
  const manager = new THREE.LoadingManager()
  const urls: string[] = []

  if (parts?.length) {
    const byKey = new Map<string, string>()
    for (const part of parts) {
      const url = URL.createObjectURL(new Blob([part.data], { type: part.mime || 'application/octet-stream' }))
      urls.push(url)
      const key = resolveKey(part.path)
      byKey.set(key, url)
      byKey.set(key.slice(key.lastIndexOf('/') + 1), url)
    }
    manager.setURLModifier((url) => {
      const key = resolveKey(url)
      return byKey.get(key) ?? byKey.get(key.slice(key.lastIndexOf('/') + 1)) ?? url
    })
  }

  try {
    // il manager con i blob è per-parse: KTX2 carica le immagini per conto suo, quindi
    // va agganciato anche a lui o i riferimenti relativi finiscono sulla radice del sito
    loader.manager = manager
    if (ktx2Loader) ktx2Loader.manager = manager
    const gltf = await loader.parseAsync(data, '')
    return gltf.scene
  } finally {
    // le immagini sono già decodificate quando parseAsync ritorna
    for (const url of urls) URL.revokeObjectURL(url)
  }
}

/** tinta media di una texture, per il path tracer che non campiona le UV */
const mapAverageCache = new WeakMap<object, THREE.Color>()

function averageMapColor(texture: THREE.Texture | null | undefined): THREE.Color | null {
  const image = texture?.image as (CanvasImageSource & { width?: number; height?: number }) | undefined
  if (!image || !image.width || !image.height) return null
  const cached = mapAverageCache.get(image as object)
  if (cached) return cached
  try {
    const size = 8
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return null
    context.drawImage(image as CanvasImageSource, 0, 0, size, size)
    const data = context.getImageData(0, 0, size, size).data
    let r = 0
    let g = 0
    let b = 0
    for (let i = 0; i < data.length; i += 4) {
      r += data[i]
      g += data[i + 1]
      b += data[i + 2]
    }
    const pixels = size * size
    const color = new THREE.Color().setRGB(r / pixels / 255, g / pixels / 255, b / pixels / 255, THREE.SRGBColorSpace)
    mapAverageCache.set(image as object, color)
    return color
  } catch {
    return null
  }
}

function resolveKey(ref: string): string {
  let path = ref.split('?')[0].split('#')[0]
  try {
    path = decodeURIComponent(path)
  } catch {
    // riferimento non codificato
  }
  return path.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()
}

// il viewer è l'unico ad avere three: la misura dei modelli importati la fa lui
registerModelMeasurer(async (data, parts) => {
  const scene = await loadGltfScene(data, parts)
  const dims = new THREE.Box3().setFromObject(scene).getSize(new THREE.Vector3())
  if (!Number.isFinite(dims.x) || dims.x + dims.y + dims.z <= 0) {
    throw new Error('Il modello non contiene geometria misurabile.')
  }
  return { size: { width: dims.x, depth: dims.z, height: dims.y }, unitScale: 1 }
})

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;
  uniform float uSharp;
  uniform float uExposure;
  uniform sampler2D tAO;
  uniform sampler2D tBloom;
  uniform float uAO;
  uniform float uBloom;
  uniform float uBloomStrength;
  varying vec2 vUv;

  vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  vec3 toSrgb(vec3 c) {
    vec3 low = c * 12.92;
    vec3 high = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    return mix(low, high, step(vec3(0.0031308), c));
  }

  void main() {
    vec3 center = texture2D(tDiffuse, vUv).rgb;

    // upscale morbido a 9 campioni + sharpening: recupera i bordi persi a bassa risoluzione
    vec3 blur = center * 0.227027;
    blur += texture2D(tDiffuse, vUv + vec2(-uTexel.x, 0.0)).rgb * 0.194594;
    blur += texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb * 0.194594;
    blur += texture2D(tDiffuse, vUv + vec2(0.0, -uTexel.y)).rgb * 0.194594;
    blur += texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb * 0.194594;
    blur += texture2D(tDiffuse, vUv + vec2(-uTexel.x, -uTexel.y)).rgb * 0.047297;
    blur += texture2D(tDiffuse, vUv + vec2(uTexel.x, -uTexel.y)).rgb * 0.047297;
    blur += texture2D(tDiffuse, vUv + vec2(-uTexel.x, uTexel.y)).rgb * 0.047297;
    blur += texture2D(tDiffuse, vUv + vec2(uTexel.x, uTexel.y)).rgb * 0.047297;

    vec3 color = center + (center - blur) * uSharp;
    // T2: occlusione ambientale (contatto fra muri, arredi e pavimento) e un filo di bloom
    if (uAO > 0.5) color *= texture2D(tAO, vUv).r;
    if (uBloom > 0.5) color += texture2D(tBloom, vUv).rgb * uBloomStrength;
    color = aces(color * uExposure);
    gl_FragColor = vec4(toSrgb(color), 1.0);
  }
`

/* --------------------------------------------------------------------------
 * Passate di T2 Presentazione. Solo a T2: in editing (T0/T1) non girano, così
 * disegnare resta leggero. Nessuna dipendenza: quattro shader full-screen.
 * ------------------------------------------------------------------------ */

/** normali in vista + profondità lineare in metri: la base di SSAO e del bloom */
const PREPASS_VERTEX = /* glsl */ `
  varying vec3 vViewNormal;
  varying float vViewDepth;
  void main() {
    vViewNormal = normalize(normalMatrix * normal);
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vViewDepth = -view.z;
    gl_Position = projectionMatrix * view;
  }
`

const PREPASS_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vViewNormal;
  varying float vViewDepth;
  void main() {
    gl_FragColor = vec4(normalize(vViewNormal) * 0.5 + 0.5, clamp(vViewDepth, 0.0, 64.0));
  }
`

const SSAO_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tNormalDepth;
  uniform mat4 uProj;
  uniform mat4 uProjInv;
  uniform vec2 uTexel;
  uniform float uRadius;
  uniform float uRange;
  uniform float uStrength;
  varying vec2 vUv;

  vec3 viewPosition(vec2 uv, float depth) {
    vec4 far = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
    far /= far.w;
    return far.xyz * (depth / -far.z);
  }

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
  }

  void main() {
    vec4 nd = texture2D(tNormalDepth, vUv);
    if (nd.a < 0.05 || nd.a > 63.9) {
      gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
      return;
    }
    vec3 position = viewPosition(vUv, nd.a);
    vec3 normal = normalize(nd.rgb * 2.0 - 1.0);
    float angle = hash(vUv * 913.0) * 6.2831853;
    float occ = 0.0;
    for (int i = 0; i < 12; i++) {
      float fi = float(i);
      float a = angle + fi * 2.3999632;
      float r = uRadius * (0.25 + 0.75 * sqrt((fi + 1.0) / 12.0));
      vec3 dir = normalize(vec3(cos(a), sin(a), 0.0) * (0.45 + 0.55 * fi / 12.0) + normal);
      vec3 samplePosition = position + dir * r;
      vec4 clip = uProj * vec4(samplePosition, 1.0);
      if (clip.w <= 0.0) continue;
      vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) continue;
      float stored = texture2D(tNormalDepth, uv).a;
      if (stored < 0.05) continue;
      float behind = -samplePosition.z - stored;
      if (behind > 0.02 && behind < uRange) occ += 1.0;
    }
    gl_FragColor = vec4(clamp(1.0 - uStrength * occ / 12.0, 0.0, 1.0), 0.0, 0.0, 1.0);
  }
`

const BRIGHT_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform float uThreshold;
  varying vec2 vUv;
  void main() {
    vec3 color = texture2D(tDiffuse, vUv).rgb;
    float luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
    float weight = smoothstep(uThreshold, uThreshold + 0.6, luminance);
    gl_FragColor = vec4(color * weight, 1.0);
  }
`

const BLUR_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform vec2 uDirection;
  varying vec2 vUv;
  void main() {
    vec3 sum = texture2D(tDiffuse, vUv).rgb * 0.2270270270;
    sum += (texture2D(tDiffuse, vUv + uDirection * 1.3846153846).rgb + texture2D(tDiffuse, vUv - uDirection * 1.3846153846).rgb) * 0.3162162162;
    sum += (texture2D(tDiffuse, vUv + uDirection * 3.2307692308).rgb + texture2D(tDiffuse, vUv - uDirection * 3.2307692308).rgb) * 0.0702702703;
    gl_FragColor = vec4(sum, 1.0);
  }
`

export class Viewer {
  private readonly container: HTMLElement
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly planCamera: THREE.OrthographicCamera
  private readonly viewCamera: THREE.PerspectiveCamera
  private readonly planControls: OrbitControls
  private readonly orbitControls: OrbitControls
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)

  private readonly wallsGroup = new THREE.Group()
  private readonly furnitureGroup = new THREE.Group()
  private readonly underlayGroup = new THREE.Group()
  private readonly selectionGroup = new THREE.Group()
  private readonly previewGroup = new THREE.Group()

  private readonly quality: AdaptiveQuality
  private readonly deviceTier: Tier
  private effectiveTier: Tier
  private lighting: LightingHandle | null = null
  private lightingRadius = 0
  private target: THREE.WebGLRenderTarget | null = null
  private depthTarget: THREE.WebGLRenderTarget | null = null
  private aoTarget: THREE.WebGLRenderTarget | null = null
  private bloomA: THREE.WebGLRenderTarget | null = null
  private bloomB: THREE.WebGLRenderTarget | null = null
  private lastDpr = 1
  /** gli effetti sono usabili solo dopo che i loro target hanno un contenuto valido */
  private effectsReady = false
  private readonly darkBackground = new THREE.Color('#0e1014')
  private readonly dayBackground = new THREE.Color('#b9c3cf')
  private readonly quadScene = new THREE.Scene()
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly quadMaterial: THREE.ShaderMaterial
  private readonly quadMesh: THREE.Mesh
  private readonly prepassMaterial: THREE.ShaderMaterial
  private readonly ssaoMaterial: THREE.ShaderMaterial
  private readonly brightMaterial: THREE.ShaderMaterial
  private readonly blurMaterial: THREE.ShaderMaterial
  private readonly floorMesh: THREE.Mesh
  private underlayMesh: THREE.Mesh | null = null
  private underlayUrl: string | null = null
  private underlayTexture: THREE.Texture | null = null

  private furnitureMesh: THREE.Mesh | null = null
  private readonly wallOwnersByMesh = new Map<THREE.Object3D, string[]>()
  private furnitureOwners: string[] = []
  /** modelli importati già caricati (normalizzati: base a terra, centro nell'origine) */
  private readonly modelCache = new Map<string, THREE.Object3D>()
  /** sale a ogni modello caricato: fa ricostruire gli arredi che lo aspettavano */
  private modelRevision = 0
  private readonly modelLoading = new Set<string>()
  private readonly modelFailed = new Set<string>()
  private placeholderGeometry: THREE.BoxGeometry | null = null
  private placeholderMaterial: THREE.MeshStandardMaterial | null = null
  private joints = new Map<string, WallJoint>()
  /** ultime dipendenze di ogni parte della scena: si ricostruisce solo ciò che è cambiato */
  private readonly built = new Map<string, unknown[]>()

  private readonly measureLayer: HTMLDivElement
  private readonly measureLabels: HTMLDivElement[] = []
  private wallMeasures: Measure[] = []
  private draftMeasures: Measure[] = []
  private readonly labelPoint = new THREE.Vector3()
  private readonly labelEnd = new THREE.Vector3()

  private draftStart: Vec2 | null = null
  private hover: Vec2 | null = null
  private dragging = false
  private dragOffset: Vec2 = { x: 0, z: 0 }
  private mode: 'plan' | '3d' = 'plan'
  private bounds: Bounds = { centerX: 0, centerZ: 0, radius: 6, width: 10, depth: 8 }
  private lastPlanCenter = { x: 0, z: 0 }
  private fittedOnce = false

  private needsRender = true
  private paused = false
  private raf = 0
  private lastRenderAt = 0
  private lastFrameMs = 16
  private fpsEma = 60
  private lastInfo = { calls: 0, triangles: 0 }
  private autoDrop = 0
  private slowFrames = 0
  private slowSince = 0
  private fastFrames = 0
  private fastSince = 0
  private lastQuality: QualityPreference = 'auto'
  private lastLights = true
  private readonly touch = isTouchDevice()
  private readonly unsubscribe: () => void
  private readonly resizeObserver: ResizeObserver
  private readonly onPointerDown: (event: PointerEvent) => void
  private readonly onPointerMove: (event: PointerEvent) => void
  private readonly onPointerUp: (event: PointerEvent) => void
  private readonly onKeyDown: (event: KeyboardEvent) => void

  stats(): ViewerStats {
    const info = this.renderer.info
    const state = useProject.getState()
    return {
      fps: Math.round(this.fpsEma),
      frameMs: Math.round(this.lastFrameMs * 10) / 10,
      scale: this.quality.scale,
      drawCalls: this.lastInfo.calls,
      triangles: this.lastInfo.triangles,
      tier: this.effectiveTier,
      deviceTier: this.deviceTier,
      dpr: this.lastDpr,
      post: this.effectiveTier === 'T2' ? 'SSAO + bloom' : 'nessuno',
      ibl: this.effectiveTier === 'T0' ? 'spenta' : `PMREM ×${iblStats().generations}`,
      autoDrop: this.autoDrop,
      textures: info.memory.textures,
      walls: state.walls.length,
      furniture: state.furniture.length,
      gpu: gpuInfo().name || 'n/d',
    }
  }

  /** Misura reale: costo CPU di submit, draw call per frame e fps presentati a schermo. */
  async benchmark(frames = 60): Promise<{
    cpuMs: number
    drawCalls: number
    triangles: number
    tier: Tier
    scale: number
    presentedFps: number
  }> {
    for (let index = 0; index < 5; index += 1) this.renderFrame()
    const cpu: number[] = []
    for (let index = 0; index < frames; index += 1) {
      const start = performance.now()
      this.renderFrame()
      cpu.push(performance.now() - start)
    }
    const cpuAvg = cpu.reduce((sum, value) => sum + value, 0) / cpu.length
    const presentedFps = await this.measurePresentedFps()
    const round = (value: number) => Math.round(value * 100) / 100
    return {
      cpuMs: round(cpuAvg),
      drawCalls: this.lastInfo.calls,
      triangles: this.lastInfo.triangles,
      tier: this.effectiveTier,
      scale: this.quality.scale,
      presentedFps: Math.round(presentedFps),
    }
  }

  private measurePresentedFps(seconds = 0.8): Promise<number> {
    return new Promise((resolve) => {
      const start = performance.now()
      let frames = 0
      const tick = () => {
        this.renderFrame()
        frames += 1
        const elapsed = performance.now() - start
        if (elapsed >= seconds * 1000) resolve(frames / (elapsed / 1000))
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }

  constructor(container: HTMLElement) {
    this.container = container
    this.deviceTier = guessDeviceTier()
    this.effectiveTier = this.deviceTier
    this.quality = new AdaptiveQuality(frameBudgetMs(this.touch))

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false })
    activeRenderer = this.renderer
    this.renderer.setPixelRatio(1)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // tone mapping e sRGB sono nel pass di upscale: il render target resta HDR lineare
    this.renderer.toneMapping = THREE.NoToneMapping
    this.renderer.shadowMap.enabled = false
    // in three r187 PCFSoftShadowMap è stato rimosso
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.info.autoReset = false
    this.renderer.domElement.className = 'stage-canvas'
    container.appendChild(this.renderer.domElement)
    this.measureLayer = document.createElement('div')
    this.measureLayer.className = 'measure-layer'
    container.appendChild(this.measureLayer)

    this.scene.background = new THREE.Color('#0e1014')
    this.scene.add(this.wallsGroup, this.furnitureGroup, this.underlayGroup, this.selectionGroup, this.previewGroup)

    this.planCamera = new THREE.OrthographicCamera(-6, 6, 4, -4, 0.1, 300)
    this.planCamera.position.set(0, 60, 0)
    this.planCamera.up.set(0, 0, -1)

    this.viewCamera = new THREE.PerspectiveCamera(45, 1, 0.1, 400)
    this.viewCamera.position.set(9, 8, 11)

    this.planControls = new OrbitControls(this.planCamera, this.renderer.domElement)
    this.planControls.enableRotate = false
    this.planControls.enableDamping = false
    this.planControls.screenSpacePanning = true
    const planControlsAny = this.planControls as unknown as {
      mouseButtons: { LEFT: unknown; MIDDLE: unknown; RIGHT: unknown }
      touches: { ONE: unknown; TWO: unknown }
    }
    planControlsAny.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
    planControlsAny.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_PAN }
    this.planControls.addEventListener('change', () => {
      // i marcatori dell'anteprima hanno misura in pixel: allo zoom si ridisegnano
      if (this.previewGroup.children.length) this.buildPreview()
      this.invalidate()
    })

    this.orbitControls = new OrbitControls(this.viewCamera, this.renderer.domElement)
    this.orbitControls.enableDamping = true
    this.orbitControls.dampingFactor = 0.08
    this.orbitControls.maxPolarAngle = Math.PI / 2.05
    this.orbitControls.minDistance = 1.5
    this.orbitControls.maxDistance = 80
    this.orbitControls.enabled = false
    this.orbitControls.addEventListener('change', () => this.invalidate())

    this.floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ color: FINISHES['legno-chiaro'].color, roughness: 0.7, metalness: 0.02 }),
    )
    this.floorMesh.rotation.x = -Math.PI / 2
    this.floorMesh.receiveShadow = true
    this.floorMesh.position.y = -0.002
    this.scene.add(this.floorMesh)

    this.quadMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tAO: { value: null },
        tBloom: { value: null },
        uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
        uSharp: { value: 0.35 },
        uExposure: { value: 1.0 },
        uAO: { value: 0 },
        uBloom: { value: 0 },
        uBloomStrength: { value: 0.18 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    })
    this.prepassMaterial = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: PREPASS_VERTEX,
      fragmentShader: PREPASS_FRAGMENT,
      side: THREE.DoubleSide,
    })
    this.ssaoMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tNormalDepth: { value: null },
        uProj: { value: new THREE.Matrix4() },
        uProjInv: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
        uRadius: { value: 0.55 },
        uRange: { value: 0.9 },
        uStrength: { value: 0.85 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: SSAO_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    })
    this.brightMaterial = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, uThreshold: { value: 1.05 } },
      vertexShader: VERTEX_SHADER,
      fragmentShader: BRIGHT_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    })
    this.blurMaterial = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, uDirection: { value: new THREE.Vector2(1 / 512, 0) } },
      vertexShader: VERTEX_SHADER,
      fragmentShader: BLUR_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    })
    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.quadMaterial)
    this.quadMesh.frustumCulled = false
    this.quadScene.add(this.quadMesh)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)

    this.onPointerDown = (event) => this.handlePointerDown(event)
    this.onPointerMove = (event) => this.handlePointerMove(event)
    this.onPointerUp = (event) => this.handlePointerUp(event)
    this.onKeyDown = (event) => this.handleKey(event)

    const canvas = this.renderer.domElement
    canvas.addEventListener('pointerdown', this.onPointerDown, { capture: true })
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.onPointerUp)
    window.addEventListener('keydown', this.onKeyDown)

    this.unsubscribe = useProject.subscribe(() => this.sync())
    this.sync()
    this.resize()
    this.loop()
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.unsubscribe()
    this.resizeObserver.disconnect()
    window.removeEventListener('keydown', this.onKeyDown)
    const canvas = this.renderer.domElement
    canvas.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointercancel', this.onPointerUp)
    canvas.remove()
    this.measureLayer.remove()
    disposeGroup(this.wallsGroup)
    disposeGroup(this.furnitureGroup)
    disposeGroup(this.selectionGroup)
    disposeGroup(this.previewGroup)
    disposeGroup(this.underlayGroup)
    this.lighting?.dispose()
    this.target?.dispose()
    this.depthTarget?.dispose()
    this.aoTarget?.dispose()
    this.bloomA?.dispose()
    this.bloomB?.dispose()
    this.prepassMaterial.dispose()
    this.ssaoMaterial.dispose()
    this.brightMaterial.dispose()
    this.blurMaterial.dispose()
    this.underlayTexture?.dispose()
    this.planControls.dispose()
    this.orbitControls.dispose()
    this.renderer.dispose()
  }

  invalidate(): void {
    this.needsRender = true
  }

  /** Mette in pausa il render di editing: durante la foto T3 la GPU serve al path tracer. */
  pause(): void {
    this.paused = true
    this.needsRender = false
  }

  resume(): void {
    this.paused = false
    this.invalidate()
  }

  /**
   * Scena piatta per il path tracer: triangoli in coordinate mondo con albedo,
   * roughness e metalness, più le luci area (finestre e luce dall'alto).
   */
  captureForPhoto(framing: 'auto' | 'view' = 'auto'): PhotoScene {
    const state = useProject.getState()
    const positions: number[] = []
    const colors: number[] = []
    const roughness: number[] = []
    const metalness: number[] = []

    // i muri sono raggruppati per "famiglia" di materiale (meno draw call), ma la foto
    // vuole la finitura vera di ogni muro: il marmo lucido non è un intonaco satinato
    const defaultWallFinish = finishOf(state.finishes.wall)
    const wallFinish = new Map(
      state.walls.map((w) => [w.id, w.finish && w.finish in FINISHES ? finishOf(w.finish) : defaultWallFinish]),
    )

    const collect = (mesh: THREE.Mesh, owners?: string[]): void => {
      const geometry = mesh.geometry as THREE.BufferGeometry | undefined
      const position = geometry?.getAttribute('position') as THREE.BufferAttribute | undefined
      if (!geometry || !position) return
      const colorAttribute = geometry.getAttribute('color') as THREE.BufferAttribute | undefined
      const index = geometry.getIndex()
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
        | THREE.MeshStandardMaterial
        | undefined
      mesh.updateWorldMatrix(true, false)
      const matrix = mesh.matrixWorld
      const point = new THREE.Vector3()
      const readPoint = (i: number): [number, number, number] => {
        point.fromBufferAttribute(position, i).applyMatrix4(matrix)
        return [point.x, point.y, point.z]
      }
      // i modelli importati hanno il colore nella texture, non in material.color (bianco):
      // per la foto si usa la tinta media della mappa, così il mobile non esce bianco
      const mapped = averageMapColor(material?.map)
      const base = material?.color ?? new THREE.Color(1, 1, 1)
      const fallback = mapped ? base.clone().multiply(mapped) : base
      const readColor = (i: number): [number, number, number] =>
        colorAttribute ? [colorAttribute.getX(i), colorAttribute.getY(i), colorAttribute.getZ(i)] : [fallback.r, fallback.g, fallback.b]

      const total = index ? index.count : position.count
      for (let i = 0; i + 2 < total; i += 3) {
        const a = index ? index.getX(i) : i
        const b = index ? index.getX(i + 1) : i + 1
        const c = index ? index.getX(i + 2) : i + 2
        positions.push(...readPoint(a), ...readPoint(b), ...readPoint(c))
        colors.push(...readColor(a), ...readColor(b), ...readColor(c))
        const finish = owners ? wallFinish.get(owners[i / 3]) : undefined
        roughness.push(finish?.roughness ?? material?.roughness ?? 0.85)
        metalness.push(finish?.metalness ?? material?.metalness ?? 0)
      }
    }

    for (const child of this.wallsGroup.children) collect(child as THREE.Mesh, this.wallOwnersByMesh.get(child))
    if (this.furnitureMesh) collect(this.furnitureMesh)
    // modelli importati: geometrie e materiali del glTF, non il batch a vertici
    for (const child of this.furnitureGroup.children) {
      if (!child.userData.furnitureId) continue
      child.traverse((object) => {
        const mesh = object as THREE.Mesh
        if (mesh.isMesh) collect(mesh)
      })
    }

    // La foto ha un pavimento su misura attorno alla casa: il piano della foto
    // (che può essere molto più grande) non deve dominare l'inquadratura.
    const bounds = planBounds(state.walls, null, state.pxPerMeter)
    const floorFinish = finishOf(state.finishes.floor)
    const floorColor = new THREE.Color(floorFinish.color)
    // 1,8 m: le aperture devono mostrare pavimento, non il vuoto dietro la casa
    const margin = 1.8
    const x0 = bounds.minX - margin
    const x1 = bounds.maxX + margin
    const z0 = bounds.minZ - margin
    const z1 = bounds.maxZ + margin
    const base: Array<[number, number, number]> = [
      [x0, 0, z0],
      [x1, 0, z0],
      [x1, 0, z1],
      [x0, 0, z0],
      [x1, 0, z1],
      [x0, 0, z1],
    ]
    for (const point of base) {
      positions.push(point[0], point[1], point[2])
      colors.push(floorColor.r, floorColor.g, floorColor.b)
      roughness.push(floorFinish.roughness)
      metalness.push(floorFinish.metalness)
    }
    const lights: number[] = []
    const pushLight = (
      center: [number, number, number],
      u: [number, number, number],
      v: [number, number, number],
      emission: number,
    ): void => {
      lights.push(center[0], center[1], center[2], emission, u[0], u[1], u[2], 0, v[0], v[1], v[2], 0)
    }

    for (const wall of state.walls) {
      const length = wallLength(wall)
      if (length < 0.05) continue
      const dirX = (wall.end.x - wall.start.x) / length
      const dirZ = (wall.end.z - wall.start.z) / length
      for (const opening of state.openings) {
        if (opening.wallId !== wall.id || opening.type === 'passage') continue
        const centerX = wall.start.x + dirX * opening.positionAlongWall
        const centerZ = wall.start.z + dirZ * opening.positionAlongWall
        const toCenterX = bounds.centerX - centerX
        const toCenterZ = bounds.centerZ - centerZ
        let normalX = -dirZ
        let normalZ = dirX
        let flip = 1
        if (normalX * toCenterX + normalZ * toCenterZ < 0) {
          normalX = -normalX
          normalZ = -normalZ
          flip = -1
        }
        const offset = 0.05
        pushLight(
          [centerX + normalX * offset, opening.sillHeight + opening.height / 2, centerZ + normalZ * offset],
          [dirX * opening.width, 0, dirZ * opening.width],
          [0, opening.height * flip, 0],
          opening.type === 'window' ? 3 : 1.6,
        )
      }
    }

    // la casa è in sezione (nessun tetto): una luce diffusa dall'alto la illumina come un set fotografico
    pushLight(
      [bounds.centerX, state.heights.wallHeight - 0.04, bounds.centerZ],
      [bounds.width * 1.1, 0, 0],
      [0, 0, bounds.depth * 1.1],
      0.45,
    )

    // Inquadratura fotografica "doll-house": 3/4 dall'alto, abbastanza alta da
    // guardare oltre le pareti vicine. La distanza non è a occhio: si allarga
    // finché tutti gli spigoli di casa e basamento entrano nel fotogramma.
    const elevation = (55 * Math.PI) / 180
    const azimuth = (38 * Math.PI) / 180
    const direction: [number, number, number] = [
      Math.cos(elevation) * Math.sin(azimuth),
      Math.sin(elevation),
      Math.cos(elevation) * Math.cos(azimuth),
    ]
    const target: [number, number, number] = [bounds.centerX, 0.9, bounds.centerZ]
    const fovDeg = 34
    const tanHalf = Math.tan((fovDeg * Math.PI) / 360)
    const photoAspect = 1.6
    const corners: Array<[number, number, number]> = []
    for (const x of [bounds.minX, bounds.maxX]) {
      for (const y of [0, state.heights.wallHeight]) {
        for (const z of [bounds.minZ, bounds.maxZ]) corners.push([x, y, z])
      }
    }


    const dot = (a: [number, number, number], b: [number, number, number]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const norm = (a: [number, number, number]): [number, number, number] => {
      const length = Math.hypot(a[0], a[1], a[2]) || 1
      return [a[0] / length, a[1] / length, a[2] / length]
    }
    const crossOf = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ]
    const forward = norm([-direction[0], -direction[1], -direction[2]])
    const right = norm(crossOf(forward, [0, 1, 0]))
    const upAxis = crossOf(right, forward)

    const worstNdc = (distance: number): number => {
      const eye: [number, number, number] = [
        target[0] + direction[0] * distance,
        target[1] + direction[1] * distance,
        target[2] + direction[2] * distance,
      ]
      let worst = 0
      for (const corner of corners) {
        const d: [number, number, number] = [corner[0] - eye[0], corner[1] - eye[1], corner[2] - eye[2]]
        const depth = dot(d, forward)
        if (depth <= 0.1) return Infinity
        const ndcX = dot(d, right) / (depth * tanHalf * photoAspect)
        const ndcY = dot(d, upAxis) / (depth * tanHalf)
        worst = Math.max(worst, Math.abs(ndcX), Math.abs(ndcY))
      }
      return worst
    }

    let distance = Math.max(2.5, Math.max(bounds.width, bounds.depth) / 2) * 2.2
    for (let i = 0; i < 80 && worstNdc(distance) > 0.88; i += 1) distance *= 1.05

    // "vista attuale": la foto ripete l'inquadratura scelta orbitando nel 3D
    // (stesso punto di vista e stesso campo verticale; la foto è più larga, 16:10)
    let camera: PhotoScene['camera'] = {
      position: [target[0] + direction[0] * distance, target[1] + direction[1] * distance, target[2] + direction[2] * distance],
      target,
      fovDeg,
    }
    if (framing === 'view' && this.fittedOnce) {
      const eye = this.viewCamera.position
      const look = this.orbitControls.target
      camera = { position: [eye.x, eye.y, eye.z], target: [look.x, look.y, look.z], fovDeg: this.viewCamera.fov }
    }

    return {
      positions: Float32Array.from(positions),
      colors: Float32Array.from(colors),
      roughness: Float32Array.from(roughness),
      metalness: Float32Array.from(metalness),
      triCount: Math.floor(positions.length / 9),
      lights: Float32Array.from(lights),
      lightCount: lights.length / 12,
      camera,
      bounds: { width: bounds.width, depth: bounds.depth, height: state.heights.wallHeight },
    }
  }

  private camera(): THREE.Camera {
    return this.mode === 'plan' ? this.planCamera : this.viewCamera
  }

  private setPointer(event: PointerEvent): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return false
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera())
    return true
  }

  private worldPoint(event: PointerEvent): { x: number; z: number } | null {
    if (!this.setPointer(event)) return null
    const hit = new THREE.Vector3()
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, hit)) return null
    return { x: hit.x, z: hit.z }
  }

  /** metri per pixel di schermo nella vista in pianta */
  private planMetersPerPixel(): number {
    const height = this.renderer.domElement.clientHeight || 1
    return (this.planCamera.top - this.planCamera.bottom) / this.planCamera.zoom / height
  }

  private pick(event: PointerEvent): { kind: 'wall' | 'furniture'; id: string } | null {
    if (!this.setPointer(event)) return null
    const targets: THREE.Object3D[] = [...this.wallsGroup.children]
    if (this.furnitureMesh) targets.push(this.furnitureMesh)
    const hits = this.raycaster.intersectObjects(targets, false)
    for (const hit of hits) {
      const faceIndex = hit.faceIndex ?? -1
      if (faceIndex < 0) continue
      const wallOwners = this.wallOwnersByMesh.get(hit.object)
      const owners = wallOwners ?? (hit.object === this.furnitureMesh ? this.furnitureOwners : [])
      const owner = owners[Math.floor(faceIndex)]
      if (owner) return { kind: wallOwners ? 'wall' : 'furniture', id: owner }
    }

    // mobili con modello importato: mesh vere, il proprietario sta sul gruppo
    for (const hit of this.raycaster.intersectObject(this.furnitureGroup, true)) {
      const owner = this.furnitureIdOf(hit.object)
      if (owner) return { kind: 'furniture', id: owner }
    }

    // In pianta un muro è una striscia di 10 cm: con il solo raycast lo si manca quasi
    // sempre. Si accetta il click entro 8 px dalla linea d'asse.
    if (this.mode === 'plan') {
      const point = this.worldPoint(event)
      if (!point) return null
      const tolerance = 8 * this.planMetersPerPixel()
      let best: { id: string; d: number } | null = null
      for (const wall of useProject.getState().walls) {
        const d = distanceToSegment(point, wall.start, wall.end) - wall.thickness / 2
        if (d <= tolerance && (!best || d < best.d)) best = { id: wall.id, d }
      }
      if (best) return { kind: 'wall', id: best.id }
    }
    return null
  }

  private handlePointerDown(event: PointerEvent): void {
    if (event.button !== 0) return
    const state = useProject.getState()

    if (state.tool === 'wall') {
      const point = this.worldPoint(event)
      if (!point) return
      if (!this.draftStart) {
        // il primo click si aggancia anch'esso ai vertici esistenti
        this.draftStart = snapDraft(point, point, state.walls).start
        this.hover = point
      } else {
        // disegno a catena: il muro successivo parte dalla fine di questo, finché
        // non si chiude su un vertice esistente (stanza chiusa) o si preme Esc
        const result = state.addWall(this.draftStart, point)
        if (result) this.draftStart = result.closed ? null : result.end
      }
      this.buildPreview()
      this.invalidate()
      return
    }

    if (state.tool === 'calibrate') {
      const point = this.worldPoint(event)
      if (point) {
        state.pickCalibrationPoint(point)
        this.buildPreview()
        this.invalidate()
      }
      return
    }

    const hit = this.pick(event)
    if (hit) {
      state.select(hit)
      if (hit.kind === 'furniture') {
        // il mobile si sposta tenendo il punto afferrato sotto il cursore, senza saltare
        const item = state.furniture.find((f) => f.id === hit.id)
        const grab = this.worldPoint(event)
        this.dragOffset = item && grab ? { x: item.position.x - grab.x, z: item.position.z - grab.z } : { x: 0, z: 0 }
        state.beginDrag(hit.id)
        this.dragging = true
        this.orbitControls.enabled = false
        try {
          this.renderer.domElement.setPointerCapture(event.pointerId)
        } catch {
          // pointer capture non disponibile
        }
      }
      this.invalidate()
      return
    }

    state.select(null)
    this.invalidate()
  }

  private handlePointerMove(event: PointerEvent): void {
    const state = useProject.getState()
    if (this.dragging && state.draggingId) {
      const point = this.worldPoint(event)
      if (point) {
        state.moveFurniture(state.draggingId, point.x + this.dragOffset.x, point.z + this.dragOffset.z)
        this.invalidate()
      }
      return
    }
    // in modalità muro l'anteprima segue il cursore anche prima del primo click,
    // per mostrare dove scatta l'aggancio
    if (state.tool === 'wall') {
      this.hover = this.worldPoint(event)
      this.buildPreview()
      this.invalidate()
    }
  }

  private handlePointerUp(event: PointerEvent): void {
    if (!this.dragging) return
    this.dragging = false
    useProject.getState().endDrag()
    this.orbitControls.enabled = this.mode === '3d'
    try {
      this.renderer.domElement.releasePointerCapture(event.pointerId)
    } catch {
      // già rilasciato
    }
    this.invalidate()
  }

  private handleKey(event: KeyboardEvent): void {
    // durante la foto la scena sotto l'overlay è congelata: nessun tasto la modifica
    if (this.paused) return
    const state = useProject.getState()
    const target = event.target as HTMLElement | null
    const typing = !!target && (/^(input|textarea|select)$/i.test(target.tagName) || target.isContentEditable)
    const key = event.key.toLowerCase()
    const command = event.ctrlKey || event.metaKey

    // nei campi di testo Ctrl+Z resta quello del browser (annulla la digitazione)
    if (command && !typing && (key === 'z' || key === 'y')) {
      event.preventDefault()
      if (key === 'y' || event.shiftKey) state.redo()
      else state.undo()
      this.invalidate()
      return
    }

    if (typing) return

    if (event.key === 'Escape') {
      // primo Esc: annulla il muro in corso restando in modalità disegno; secondo: esce
      if (this.draftStart) {
        this.draftStart = null
      } else {
        this.hover = null
        state.clearCalibration()
        if (state.tool !== 'select') state.setTool('select')
      }
      this.buildPreview()
      this.invalidate()
      return
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (state.selection) {
        event.preventDefault()
        state.deleteSelection()
        this.invalidate()
      }
      return
    }

    if (command && key === 'd' && state.selection?.kind === 'furniture') {
      event.preventDefault()
      state.duplicateFurniture(state.selection.id)
      return
    }

    if (key === 'r' && !command && state.selection?.kind === 'furniture') {
      const item = state.furniture.find((f) => f.id === state.selection?.id)
      if (item) state.updateFurniture(item.id, { rotationY: (item.rotationY + Math.PI / 2) % (Math.PI * 2) })
      return
    }

    if (key === 'd' && !command) {
      window.dispatchEvent(new CustomEvent('casa3d:toggle-stats'))
      return
    }

    if (state.selection?.kind === 'furniture' && event.key.startsWith('Arrow')) {
      const step = event.shiftKey ? 0.5 : 0.1
      const item = state.furniture.find((f) => f.id === state.selection?.id)
      if (!item) return
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dz = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      state.moveFurniture(item.id, item.position.x + dx, item.position.z + dz)
      this.invalidate()
      event.preventDefault()
    }
  }

  private resize(): void {
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    if (!width || !height) return

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height, false)

    const aspect = width / height
    this.viewCamera.aspect = aspect
    this.viewCamera.updateProjectionMatrix()

    const vertical = Math.max(this.bounds.depth, this.bounds.width / Math.max(0.4, aspect)) * 1.35 + 1
    this.planCamera.top = vertical / 2
    this.planCamera.bottom = -vertical / 2
    this.planCamera.left = (-vertical * aspect) / 2
    this.planCamera.right = (vertical * aspect) / 2
    this.planCamera.updateProjectionMatrix()

    this.invalidate()
  }

  private fitView(): void {
    const b = this.bounds
    const r = Math.max(3.5, Math.max(b.width, b.depth) * 0.75)
    this.viewCamera.position.set(b.centerX + r * 1.1, r * 0.95, b.centerZ + r * 1.35)
    this.viewCamera.near = 0.1
    this.viewCamera.far = r * 30
    this.viewCamera.updateProjectionMatrix()
    this.orbitControls.target.set(b.centerX, 1, b.centerZ)
    this.orbitControls.update()
  }

  /** true (e memorizza) se le dipendenze di una parte della scena sono cambiate */
  private stale(key: string, deps: unknown[]): boolean {
    const previous = this.built.get(key)
    if (previous && previous.length === deps.length && previous.every((value, index) => value === deps[index])) {
      return false
    }
    this.built.set(key, deps)
    return true
  }

  /**
   * Riallinea la scena allo stato del progetto. Lo store cambia a ogni evento (anche
   * selezione, nome, ogni pixel di trascinamento): si ricostruisce solo la parte le
   * cui dipendenze sono cambiate, confrontando i riferimenti immutabili dello store.
   */
  sync(): void {
    const state = useProject.getState()

    // una scelta esplicita (qualità o luci) riparte dagli indizi del dispositivo:
    // il declassamento per frame lenti non deve sopravvivere a un cambio fatto a mano
    if (state.quality !== this.lastQuality || state.realisticLights !== this.lastLights) {
      this.lastQuality = state.quality
      this.lastLights = state.realisticLights
      this.autoDrop = 0
      this.slowFrames = 0
      this.slowSince = 0
      this.fastFrames = 0
      this.fastSince = 0
    }

    if (state.mode !== this.mode) {
      this.mode = state.mode
      this.planControls.enabled = this.mode === 'plan'
      this.orbitControls.enabled = this.mode === '3d'
      if (this.mode === '3d' && !this.fittedOnce) {
        this.fitView()
        this.fittedOnce = true
      }
      this.invalidate()
    }

    if (state.tool !== 'wall' && (this.draftStart || this.hover)) {
      this.draftStart = null
      this.hover = null
    }

    if (this.stale('bounds', [state.walls, state.imageSize, state.pxPerMeter, state.mode])) this.updateBounds()

    const tier = this.desiredTier()
    const radius = this.bounds.radius
    if (!this.lighting || this.lighting.tier !== tier || Math.abs(radius - this.lightingRadius) > 1.5) {
      this.lighting?.dispose()
      this.lighting = applyLighting({
        scene: this.scene,
        renderer: this.renderer,
        tier,
        center: { x: this.bounds.centerX, z: this.bounds.centerZ },
        radius,
      })
      this.lightingRadius = radius
      this.effectiveTier = tier
      this.renderer.shadowMap.enabled = tier !== 'T0'
      this.quality.reset()
      this.invalidate()
    }

    if (this.stale('walls', [state.walls, state.openings, state.finishes.wall])) {
      this.joints = wallJoints(state.walls)
      this.buildWalls()
    }
    // modelRevision cambia quando un modello finisce in cache: il segnaposto va sostituito
    if (this.stale('furniture', [state.furniture, this.modelRevision])) this.buildFurniture()
    if (this.stale('underlay', [state.planImage, state.imageSize, state.pxPerMeter, state.mode])) this.buildUnderlay()
    if (this.stale('selection', [state.selection, state.walls, state.openings, state.furniture])) this.buildSelection()
    if (this.stale('preview', [state.calibrationPick, state.walls, state.tool, state.mode])) this.buildPreview()
    if (this.stale('floor', [state.finishes.floor, state.walls, state.imageSize, state.pxPerMeter])) this.updateFloor()
    if (this.stale('measures', [state.walls, state.selection])) this.updateMeasures()
    this.updateLabels()
    this.invalidate()
  }

  private updateMeasures(): void {
    const state = useProject.getState()
    const selected = state.selection?.kind === 'wall' ? state.selection.id : null
    this.wallMeasures = state.walls.map((wall) => ({
      x: (wall.start.x + wall.end.x) / 2,
      z: (wall.start.z + wall.end.z) / 2,
      text: formatMeters(wallLength(wall)),
      kind: wall.id === selected ? 'selected' : '',
      a: wall.start,
      b: wall.end,
    }))
  }

  /**
   * Quote a schermo: lunghezza di ogni muro in pianta, lunghezza e angolo del muro
   * in disegno, misura della calibrazione. Etichette DOM (testo nitido a ogni zoom),
   * riposizionate a ogni frame; nascoste se il muro a schermo è troppo corto.
   */
  private updateLabels(): void {
    const all = this.mode === 'plan' ? [...this.wallMeasures, ...this.draftMeasures] : this.draftMeasures
    while (this.measureLabels.length < all.length) {
      const div = document.createElement('div')
      div.className = 'measure'
      this.measureLayer.appendChild(div)
      this.measureLabels.push(div)
    }
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    const camera = this.camera()
    const toScreen = (v: THREE.Vector3) => ({ x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height })

    all.forEach((measure, index) => {
      const div = this.measureLabels[index]
      const p = this.labelPoint.set(measure.x, 0.05, measure.z).project(camera)
      let visible = p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05
      if (visible && measure.a && measure.b && measure.kind !== 'selected') {
        const a = toScreen(this.labelPoint.set(measure.a.x, 0, measure.a.z).project(camera))
        const b = toScreen(this.labelEnd.set(measure.b.x, 0, measure.b.z).project(camera))
        visible = Math.hypot(a.x - b.x, a.y - b.y) > 56
      }
      if (!visible) {
        div.style.display = 'none'
        return
      }
      const screen = toScreen(this.labelPoint.set(measure.x, 0.05, measure.z).project(camera))
      const className = measure.kind ? `measure ${measure.kind}` : 'measure'
      if (div.className !== className) div.className = className
      if (div.textContent !== measure.text) div.textContent = measure.text
      div.style.display = ''
      div.style.transform = `translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px) translate(-50%, -50%)`
    })
    for (let index = all.length; index < this.measureLabels.length; index += 1) {
      this.measureLabels[index].style.display = 'none'
    }
  }

  /**
   * T2 non è mai un default: si ottiene solo scegliendo "Alta (presentazione)".
   * Con "auto" si resta a T1 al massimo in ogni passo, disegno compreso: SSAO,
   * bloom, ombre morbide e MSAA 4× non devono rallentare il lavoro sui muri.
   * Il declassamento per frame lenti vale anche per la scelta esplicita.
   */
  private desiredTier(): Tier {
    const state = useProject.getState()
    if (!state.realisticLights) return 'T0'
    if (state.quality === 'bassa') return 'T0'
    const wanted: Tier =
      state.quality === 'media' ? 'T1' : state.quality === 'alta' ? 'T2' : minTier(this.deviceTier, 'T1')
    return rankTier(Math.max(0, tierRank(wanted) - this.autoDrop))
  }

  private updateBounds(): void {
    const state = useProject.getState()
    const b = planBounds(state.walls, state.imageSize, state.pxPerMeter)
    this.bounds = {
      centerX: b.centerX,
      centerZ: b.centerZ,
      width: b.width,
      depth: b.depth,
      radius: Math.max(3, Math.max(b.width, b.depth) / 2),
    }
    const moved = Math.hypot(b.centerX - this.lastPlanCenter.x, b.centerZ - this.lastPlanCenter.z)
    if (this.mode === 'plan' && moved > 0.75) {
      this.lastPlanCenter = { x: b.centerX, z: b.centerZ }
      this.planCamera.position.set(b.centerX, 60, b.centerZ)
      this.planControls.target.set(b.centerX, 0, b.centerZ)
      this.planControls.update()
    }
  }

  private buildWalls(): void {
    const state = useProject.getState()
    const batches: Record<Bucket, Batch> = { matte: emptyBatch(), satin: emptyBatch(), metal: emptyBatch() }
    const defaultFinish = finishOf(state.finishes.wall)

    for (const wall of state.walls) {
      const finish = wall.finish && wall.finish in FINISHES ? finishOf(wall.finish) : defaultFinish
      const openings = state.openings.filter((o) => o.wallId === wall.id)
      for (const box of wallBoxes(wall, openings, this.joints.get(wall.id))) {
        pushBox(batches[finish.bucket], box.position, box.size, box.rotationY, new THREE.Color(finish.color), wall.id)
      }
    }

    disposeGroup(this.wallsGroup)
    this.wallOwnersByMesh.clear()

    for (const bucket of Object.keys(batches) as Bucket[]) {
      const batch = batches[bucket]
      if (!batch.positions.length) continue
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(batch.positions, 3))
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(batch.normals, 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(batch.colors, 3))
      geometry.computeBoundingSphere()
      const style = BUCKET_STYLE[bucket]
      const material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: style.roughness,
        metalness: style.metalness,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.name = `walls-${bucket}`
      this.wallsGroup.add(mesh)
      this.wallOwnersByMesh.set(mesh, batch.owners)
    }
  }

  private buildFurniture(): void {
    const state = useProject.getState()
    const batch = emptyBatch()
    const modelRoots: THREE.Object3D[] = []

    for (const item of state.furniture) {
      if (item.model) {
        modelRoots.push(this.modelRoot(item))
        continue
      }
      const entry = catalogEntry(item)
      const sx = item.size.width / entry.size.width
      const sy = item.size.height / entry.size.height
      const sz = item.size.depth / entry.size.depth
      const cos = Math.cos(item.rotationY)
      const sin = Math.sin(item.rotationY)
      const place = (lx: number, lz: number): [number, number] => [
        item.position.x + lx * cos + lz * sin,
        item.position.z + -lx * sin + lz * cos,
      ]

      for (const part of entry.parts) {
        const color = new THREE.Color(part.color === 'accent' ? entry.accent : entry.color)
        const size: [number, number, number] = [part.size[0] * sx, part.size[1] * sy, part.size[2] * sz]
        const [wx, wz] = place(part.pos[0] * sx, part.pos[2] * sz)
        const bottom = item.elevation + part.pos[1] * sy
        pushBox(batch, [wx, bottom + size[1] / 2, wz], size, item.rotationY, color, item.id)
      }
    }

    disposeGroup(this.furnitureGroup)
    this.furnitureMesh = null
    this.furnitureOwners = []
    // i mobili con modello esterno non si fondono nel batch: sono gruppi a sé
    for (const root of modelRoots) this.furnitureGroup.add(root)
    if (!batch.positions.length) return

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(batch.positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(batch.normals, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(batch.colors, 3))
    geometry.computeBoundingSphere()
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      metalness: 0.05,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    this.furnitureGroup.add(mesh)
    this.furnitureMesh = mesh
    this.furnitureOwners = batch.owners
  }

  /**
   * Mobile con modello importato: clone del modello normalizzato (base a terra, centro
   * nell'origine) scalato sulla misura dell'arredo. Finché i byte non sono letti dalla
   * libreria compare un segnaposto della stessa misura, così trascinamento e selezione
   * funzionano subito.
   */
  private modelRoot(item: FurnitureItem): THREE.Object3D {
    const model = item.model!
    const group = new THREE.Group()
    group.userData.furnitureId = item.id
    group.userData.shared = true
    group.position.set(item.position.x, item.elevation, item.position.z)
    group.rotation.y = item.rotationY

    const cached = this.modelCache.get(model.id)
    if (cached) {
      const base = (cached.userData.size ?? model) as ModelSize
      const clone = cached.clone(true)
      clone.scale.multiply(
        new THREE.Vector3(
          base.width > 1e-3 ? item.size.width / base.width : 1,
          base.height > 1e-3 ? item.size.height / base.height : 1,
          base.depth > 1e-3 ? item.size.depth / base.depth : 1,
        ),
      )
      group.add(clone)
      return group
    }

    if (!this.modelFailed.has(model.id)) this.requestModel(model.id)
    this.placeholderGeometry ??= new THREE.BoxGeometry(1, 1, 1)
    this.placeholderMaterial ??= new THREE.MeshStandardMaterial({ color: '#8d95a5', roughness: 0.75, metalness: 0.05 })
    const placeholder = new THREE.Mesh(this.placeholderGeometry, this.placeholderMaterial)
    placeholder.scale.set(item.size.width, item.size.height, item.size.depth)
    placeholder.position.y = item.size.height / 2
    placeholder.castShadow = true
    placeholder.receiveShadow = true
    group.add(placeholder)
    return group
  }

  /** carica il glTF dalla libreria (una volta sola) e ricostruisce la scena */
  private requestModel(id: string): void {
    if (this.modelLoading.has(id) || this.modelCache.has(id)) return
    this.modelLoading.add(id)
    void (async () => {
      try {
        const stored = await getModel(id)
        if (!stored) {
          // arredo rimasto orfano: il modello è stato tolto dalla libreria
          this.modelFailed.add(id)
          console.warn('[modelli] modello assente dalla libreria', id)
          return
        }
        const root = await loadGltfScene(stored.data, stored.parts)
        const box = new THREE.Box3().setFromObject(root)
        const dims = box.getSize(new THREE.Vector3())
        root.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2)
        const wrap = new THREE.Group()
        wrap.add(root)
        wrap.userData.size = stored.size
        wrap.scale.set(
          dims.x > 1e-4 ? stored.size.width / dims.x : 1,
          dims.y > 1e-4 ? stored.size.height / dims.y : 1,
          dims.z > 1e-4 ? stored.size.depth / dims.z : 1,
        )
        wrap.traverse((object) => {
          const mesh = object as THREE.Mesh
          if (!mesh.isMesh) return
          mesh.castShadow = true
          mesh.receiveShadow = true
        })
        this.modelCache.set(id, wrap)
        this.modelRevision += 1
        this.sync()
        this.invalidate()
      } catch (error) {
        // il mobile resta col segnaposto: almeno il motivo si legge in console
        this.modelFailed.add(id)
        console.warn('[modelli] caricamento non riuscito', id, error)
      } finally {
        this.modelLoading.delete(id)
      }
    })()
  }

  /** id dell'arredo risalendo i padri (i modelli hanno mesh annidate) */
  private furnitureIdOf(object: THREE.Object3D | null): string | null {
    let node: THREE.Object3D | null = object
    while (node) {
      const id = node.userData?.furnitureId
      if (typeof id === 'string') return id
      node = node.parent
    }
    return null
  }

  private buildUnderlay(): void {
    const state = useProject.getState()
    if (!state.planImage || !state.imageSize || state.mode !== 'plan') {
      this.underlayGroup.visible = false
      return
    }
    this.underlayGroup.visible = true

    if (this.underlayUrl !== state.planImage) {
      disposeGroup(this.underlayGroup)
      this.underlayTexture?.dispose()
      const texture = new THREE.TextureLoader().load(state.planImage)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy())
      this.underlayTexture = texture
      this.underlayUrl = state.planImage

      const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.82, depthWrite: false })
      material.color.setRGB(1.3, 1.3, 1.3)
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material)
      mesh.rotation.x = -Math.PI / 2
      mesh.position.y = 0.001
      mesh.renderOrder = -1
      this.underlayGroup.add(mesh)
      this.underlayMesh = mesh
    }

    if (this.underlayMesh) {
      this.underlayMesh.scale.set(state.imageSize.width / state.pxPerMeter, state.imageSize.height / state.pxPerMeter, 1)
    }
  }

  private buildSelection(): void {
    const state = useProject.getState()
    disposeGroup(this.selectionGroup)
    const selection = state.selection
    if (!selection) return

    const points: number[] = []
    if (selection.kind === 'wall') {
      const wall = state.walls.find((w) => w.id === selection.id)
      if (!wall) return
      for (const box of wallBoxes(wall, state.openings.filter((o) => o.wallId === wall.id), this.joints.get(wall.id))) {
        pushBoxEdges(points, box.position, box.size, box.rotationY)
      }
    } else {
      const item = state.furniture.find((f) => f.id === selection.id)
      if (!item) return
      pushBoxEdges(
        points,
        [item.position.x, item.elevation + item.size.height / 2, item.position.z],
        [item.size.width, item.size.height, item.size.depth],
        item.rotationY,
      )
    }

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    const material = new THREE.LineBasicMaterial({ color: 0x8ab4ff, transparent: true, opacity: 0.95 })
    this.selectionGroup.add(new THREE.LineSegments(geometry, material))
  }

  /**
   * Anteprima del disegno: il muro che nascerà (già con gli agganci applicati, la
   * stessa funzione di addWall), il punto di aggancio sotto il cursore, la quota
   * live. E la linea della calibrazione con la sua misura.
   */
  private buildPreview(): void {
    const state = useProject.getState()
    disposeGroup(this.previewGroup)
    this.draftMeasures = []

    // in pianta i marcatori hanno una misura in pixel, non in metri
    const px = this.mode === 'plan' ? this.planMetersPerPixel() : 0.01
    const overlay = (object: THREE.Mesh | THREE.LineSegments) => {
      const material = object.material as THREE.Material
      material.depthTest = false
      object.renderOrder = 10
      this.previewGroup.add(object)
      return object
    }
    const dot = (p: Vec2, radius: number, color: number, ring = false) => {
      const geometry = ring ? new THREE.RingGeometry(radius * 0.62, radius, 24) : new THREE.CircleGeometry(radius, 20)
      const mesh = overlay(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color })))
      mesh.rotation.x = -Math.PI / 2
      mesh.position.set(p.x, 0.04, p.z)
    }

    if (state.tool === 'wall' && this.hover) {
      const accent = 0x4f8cff
      if (this.draftStart) {
        const draft = snapDraft(this.draftStart, this.hover, state.walls)
        const dx = draft.end.x - draft.start.x
        const dz = draft.end.z - draft.start.z
        const length = Math.hypot(dx, dz)
        if (length > 0.001) {
          // impronta del muro (10 cm) semitrasparente + linea d'asse
          const nx = (-dz / length) * 0.05
          const nz = (dx / length) * 0.05
          const corners = [
            [draft.start.x + nx, draft.start.z + nz],
            [draft.end.x + nx, draft.end.z + nz],
            [draft.end.x - nx, draft.end.z - nz],
            [draft.start.x - nx, draft.start.z - nz],
          ]
          const footprint = new THREE.BufferGeometry()
          footprint.setAttribute(
            'position',
            new THREE.Float32BufferAttribute(
              [0, 1, 2, 0, 2, 3].flatMap((i) => [corners[i][0], 0.035, corners[i][1]]),
              3,
            ),
          )
          overlay(
            new THREE.Mesh(
              footprint,
              new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.45, side: THREE.DoubleSide }),
            ),
          )
          const axis = new THREE.BufferGeometry()
          axis.setAttribute(
            'position',
            new THREE.Float32BufferAttribute([draft.start.x, 0.04, draft.start.z, draft.end.x, 0.04, draft.end.z], 3),
          )
          overlay(new THREE.LineSegments(axis, new THREE.LineBasicMaterial({ color: accent })))

          // angolo come lo si legge sullo schermo in pianta (su = -z)
          const degrees = (((Math.atan2(-dz, dx) * 180) / Math.PI) % 360 + 360) % 360
          this.draftMeasures.push({
            x: (draft.start.x + draft.end.x) / 2,
            z: (draft.start.z + draft.end.z) / 2,
            text: `${formatMeters(length)} · ${Math.round(degrees)}°`,
            kind: 'draft',
          })
        }
        dot(draft.start, 5 * px, accent)
        dot(draft.end, (draft.endHit ? 9 : 5) * px, draft.endHit ? 0x7dd3a0 : accent, draft.endHit)
      } else {
        const snap = snapDraft(this.hover, this.hover, state.walls)
        dot(snap.start, (snap.startHit ? 9 : 5) * px, snap.startHit ? 0x7dd3a0 : accent, snap.startHit)
      }
    }

    const pick = state.calibrationPick
    if (pick) {
      const points = [pick.a.x, 0.04, pick.a.z]
      if (pick.b) points.push(pick.b.x, 0.04, pick.b.z)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
      overlay(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xffc14d })))
      dot(pick.a, 6 * px, 0xffc14d)
      if (pick.b) {
        dot(pick.b, 6 * px, 0xffc14d)
        this.draftMeasures.push({
          x: (pick.a.x + pick.b.x) / 2,
          z: (pick.a.z + pick.b.z) / 2,
          text: formatMeters(Math.hypot(pick.b.x - pick.a.x, pick.b.z - pick.a.z)),
          kind: 'draft',
        })
      }
    }
  }

  private updateFloor(): void {
    const state = useProject.getState()
    const finish = finishOf(state.finishes.floor)
    const material = this.floorMesh.material as THREE.MeshStandardMaterial
    material.color.set(finish.color)
    material.roughness = finish.roughness
    material.metalness = finish.metalness
    const b = planBounds(state.walls, state.imageSize, state.pxPerMeter)
    this.floorMesh.position.set(b.centerX, -0.002, b.centerZ)
    this.floorMesh.scale.set(b.width + 2, b.depth + 2, 1)
  }

  private buildTarget(width: number, height: number, samples: number, depthBuffer: boolean): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(width, height, { samples, type: THREE.HalfFloatType, depthBuffer })
    target.texture.minFilter = THREE.LinearFilter
    target.texture.magFilter = THREE.LinearFilter
    target.texture.generateMipmaps = false
    return target
  }

  /**
   * I target dipendono da risoluzione e livello: il principale è HDR (half float),
   * con MSAA 4× a T2 e 2× a T1; SSAO lavora a metà risoluzione, il bloom a un quarto.
   */
  private ensureTargets(width: number, height: number, samples: number): void {
    if (!this.target || this.target.width !== width || this.target.height !== height || this.target.samples !== samples) {
      this.effectsReady = false
      this.target?.dispose()
      this.target = this.buildTarget(width, height, samples, true)
      this.quadMaterial.uniforms.tDiffuse.value = this.target.texture
      this.quadMaterial.uniforms.uTexel.value.set(1 / width, 1 / height)
      this.brightMaterial.uniforms.tDiffuse.value = this.target.texture
    }

    if (!this.depthTarget || this.depthTarget.width !== width || this.depthTarget.height !== height) {
      this.effectsReady = false
      this.depthTarget?.dispose()
      this.depthTarget = this.buildTarget(width, height, 0, true)
      this.ssaoMaterial.uniforms.tNormalDepth.value = this.depthTarget.texture
      this.ssaoMaterial.uniforms.uTexel.value.set(1 / width, 1 / height)
    }

    const aoWidth = Math.max(1, Math.round(width / 2))
    const aoHeight = Math.max(1, Math.round(height / 2))
    if (!this.aoTarget || this.aoTarget.width !== aoWidth || this.aoTarget.height !== aoHeight) {
      this.effectsReady = false
      this.aoTarget?.dispose()
      this.aoTarget = new THREE.WebGLRenderTarget(aoWidth, aoHeight, { depthBuffer: false })
      this.aoTarget.texture.minFilter = THREE.LinearFilter
      this.aoTarget.texture.magFilter = THREE.LinearFilter
      this.aoTarget.texture.generateMipmaps = false
      this.quadMaterial.uniforms.tAO.value = this.aoTarget.texture
    }

    const bloomWidth = Math.max(1, Math.round(width / 4))
    const bloomHeight = Math.max(1, Math.round(height / 4))
    if (!this.bloomA || this.bloomA.width !== bloomWidth || this.bloomA.height !== bloomHeight) {
      this.effectsReady = false
      this.bloomA?.dispose()
      this.bloomB?.dispose()
      this.bloomA = this.buildTarget(bloomWidth, bloomHeight, 0, false)
      this.bloomB = this.buildTarget(bloomWidth, bloomHeight, 0, false)
      this.quadMaterial.uniforms.tBloom.value = this.bloomA.texture
      this.blurMaterial.uniforms.uDirection.value.set(1 / bloomWidth, 0)
    }
  }

  /** Una passata full-screen con il proprio materiale, poi si torna al composito. */
  private runPass(material: THREE.Material, target: THREE.WebGLRenderTarget): void {
    this.quadMesh.material = material
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.quadScene, this.quadCamera)
    this.quadMesh.material = this.quadMaterial
  }

  private renderFrame(): void {
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    if (!width || !height) return

    const tier = this.effectiveTier
    const effects = tier === 'T2'
    const scale = this.quality.scale
    // DPR a livelli: 1× finché si disegna, 2× solo alla presentazione
    const dpr = Math.min(window.devicePixelRatio || 1, tier === 'T2' ? 2 : tier === 'T1' ? 1.5 : 1)
    this.lastDpr = Math.round(dpr * 100) / 100
    const targetWidth = Math.max(1, Math.round(width * dpr * scale))
    const targetHeight = Math.max(1, Math.round(height * dpr * scale))
    this.ensureTargets(targetWidth, targetHeight, tier === 'T2' ? 4 : tier === 'T1' ? 2 : 0)

    if (this.mode === '3d') this.orbitControls.update()
    else this.planControls.update()

    // in 3D le aperture danno su un cielo chiaro (una finestra nera sembra un buco);
    // in pianta lo sfondo resta scuro, per contrasto con il disegno
    this.scene.background = this.mode === '3d' && tier !== 'T0' ? this.dayBackground : this.darkBackground

    const camera = this.camera()
    this.renderer.info.reset()

    if (effects && this.depthTarget && this.aoTarget && this.bloomA && this.bloomB) {
      // 1) normali in vista + profondità: la base dell'occlusione ambientale
      const background = this.scene.background
      this.scene.background = null
      this.renderer.setClearColor(0x000000, 0)
      this.scene.overrideMaterial = this.prepassMaterial
      this.renderer.setRenderTarget(this.depthTarget)
      this.renderer.render(this.scene, camera)
      this.scene.overrideMaterial = null
      this.scene.background = background

      // 2) SSAO a metà risoluzione
      this.ssaoMaterial.uniforms.uProj.value.copy(camera.projectionMatrix)
      this.ssaoMaterial.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse)
      this.runPass(this.ssaoMaterial, this.aoTarget)

      // 3) scena HDR con MSAA
      this.renderer.setRenderTarget(this.target)
      this.renderer.render(this.scene, camera)
      this.renderer.setRenderTarget(null)

      // 4) bloom: bright pass a un quarto, poi due blur separabili
      this.runPass(this.brightMaterial, this.bloomA)
      this.blurMaterial.uniforms.tDiffuse.value = this.bloomA.texture
      this.blurMaterial.uniforms.uDirection.value.set(1 / this.bloomA.width, 0)
      this.runPass(this.blurMaterial, this.bloomB)
      this.blurMaterial.uniforms.tDiffuse.value = this.bloomB.texture
      this.blurMaterial.uniforms.uDirection.value.set(0, 1 / this.bloomB.height)
      this.runPass(this.blurMaterial, this.bloomA)
      this.effectsReady = true
    } else {
      this.renderer.setRenderTarget(this.target)
      this.renderer.render(this.scene, camera)
      this.renderer.setRenderTarget(null)
    }

    // 5) composito: upscale, sharpen, AO, bloom, ACES, sRGB
    // (si torna allo schermo: l'ultima blur lascia come target bloomA, che il
    // composito legge — disegnarci dentro sarebbe un feedback loop)
    this.renderer.setRenderTarget(null)
    const ready = effects && this.effectsReady
    this.quadMaterial.uniforms.uAO.value = ready ? 1 : 0
    this.quadMaterial.uniforms.uBloom.value = ready ? 1 : 0
    this.renderer.render(this.quadScene, this.quadCamera)
    this.lastInfo = {
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    }
    this.updateLabels()
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    if (this.paused || !this.needsRender) return

    this.needsRender = false
    const now = performance.now()
    const visible = typeof document === 'undefined' || document.visibilityState === 'visible'

    if (this.lastRenderAt > 0) {
      const frameMs = now - this.lastRenderAt
      // Il render è on-demand: un intervallo lungo può essere una pausa (scheda
      // nascosta, utente fermo) e non un frame lento. Oltre il secondo si scarta;
      // sotto, un frame lento vero vale come tale — anche 200 ms su una GPU debole.
      if (visible && frameMs < 1000) {
        // pannello: fino a 120 ms hanno senso (8 fps). La logica invece usa il tempo vero
        // del frame, anche quando è molto più lungo: è così che una GPU debole si riconosce.
        if (frameMs < 120) {
          this.lastFrameMs = frameMs
          this.fpsEma = this.fpsEma * 0.9 + (1000 / Math.max(1, frameMs)) * 0.1
        }
        if (!this.dragging) {
          const result = this.quality.push(frameMs)
          if (result.changed) this.invalidate()
        }
        this.trackTierHealth(frameMs, now)
      } else {
        this.slowFrames = 0
        this.slowSince = 0
      }
    }

    this.lastRenderAt = now
    this.quadMaterial.uniforms.uSharp.value = this.effectiveTier === 'T0' ? 0.5 : 0.3
    this.quadMaterial.uniforms.uExposure.value =
      this.effectiveTier === 'T2' ? 1.15 : this.effectiveTier === 'T1' ? 1.05 : 1.0

    this.renderFrame()
  }

  /**
   * Regola del piano, verificabile dal pannello: se per 4 secondi (e almeno 12 frame
   * consecutivi) i frame restano sopra 1,6× il budget **con la risoluzione adattiva
   * già al minimo**, si scende di un livello (T2 → T1 → T0, massimo due gradini).
   * Scendere ancora di pixel non aiuterebbe: è il livello di illuminazione che costa.
   *
   * La risalita è l'opposto, con isteresi larga: 8 s di frame sotto il budget per
   * l'80% **alla risoluzione piena** riportano su di un gradino. Così chi libera la
   * scena (o chiude la scheda pesante) non resta bloccato su T0 per sempre.
   */
  private trackTierHealth(frameMs: number, now: number): void {
    const state = useProject.getState()
    const budget = frameBudgetMs(this.touch)
    const fixed = state.quality === 'bassa'
    const slow = frameMs > budget * 1.6

    if (!slow || fixed || this.quality.levelIndex < 3) {
      this.slowFrames = 0
      this.slowSince = 0
    } else {
      if (!this.slowFrames) this.slowSince = now
      this.slowFrames += 1
      if (now - this.slowSince >= 4000 && this.slowFrames >= 12 && this.autoDrop < 2) {
        this.slowFrames = 0
        this.slowSince = 0
        this.autoDrop += 1
        this.sync()
        return
      }
    }

    const good = !slow && !fixed && frameMs < budget * 0.8 && this.quality.levelIndex === 0
    if (!good) {
      this.fastFrames = 0
      this.fastSince = 0
      return
    }
    if (!this.fastFrames) this.fastSince = now
    this.fastFrames += 1
    if (now - this.fastSince >= 8000 && this.fastFrames >= 30 && this.autoDrop > 0) {
      this.fastFrames = 0
      this.fastSince = 0
      this.autoDrop -= 1
      this.sync()
    }
  }
}

let current: Viewer | null = null

export function createViewer(container: HTMLElement): Viewer {
  current?.dispose()
  current = new Viewer(container)
  ;(window as unknown as { __casa3d?: { viewer: Viewer; store: typeof useProject } }).__casa3d = {
    viewer: current,
    store: useProject,
  }
  return current
}

export function getViewer(): Viewer | null {
  return current
}
