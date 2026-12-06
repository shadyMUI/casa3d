import type { QualityPreference } from '../lib/storage'

export type Tier = 'T0' | 'T1' | 'T2'

const debug = { name: '', vendor: '' }

function readGpu(): void {
  if (typeof document === 'undefined' || debug.name) return
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    if (!gl) return
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))
    const vendor = String(ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR))
    debug.name = name.toLowerCase()
    debug.vendor = vendor.toLowerCase()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    // nessuna informazione: restano gli altri indizi
  }
}

export function gpuInfo(): { name: string; vendor: string } {
  readGpu()
  return { ...debug }
}

export function isTouchDevice(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
}

/**
 * Stima iniziale del livello, solo da indizi (GPU, core, RAM, touch).
 * Non è la verità: la misura dei frame in quality.ts può abbassarla.
 */
export function guessDeviceTier(): Tier {
  if (typeof window === 'undefined') return 'T1'
  const { name } = gpuInfo()
  const cores = navigator.hardwareConcurrency || 4
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0

  if (!name || /swiftshader|llvmpipe|software|basic render/.test(name)) return 'T0'
  if (isTouchDevice()) return 'T0' // telefono: T0 per scelta del piano
  if (memory && memory <= 4) return 'T1'
  if (/intel.*(hd|uhd) graphics/.test(name)) return 'T0'
  if (/nvidia|geforce|rtx|radeon rx|rx \d{3,4}|apple m[1-9]/.test(name)) return 'T2'
  if (cores <= 2) return 'T0'
  if (cores >= 8) return 'T2'
  return 'T1'
}

export function tierRank(tier: Tier): number {
  return tier === 'T0' ? 0 : tier === 'T1' ? 1 : 2
}

export function rankTier(rank: number): Tier {
  return rank <= 0 ? 'T0' : rank === 1 ? 'T1' : 'T2'
}

export function minTier(a: Tier, b: Tier): Tier {
  return tierRank(a) <= tierRank(b) ? a : b
}

export interface PhotoSupport {
  ok: boolean
  reason: string
  samples: number
  width: number
  height: number
}

let photoProbe: { webgl2: boolean; float: boolean } | null = null

/** Una sola sonda per sessione: creare un contesto WebGL2 non è gratis. */
function probePhotoRenderer(): { webgl2: boolean; float: boolean } {
  if (photoProbe) return photoProbe
  let webgl2 = false
  let float = false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (gl) {
      webgl2 = true
      float = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  } catch {
    // nessun WebGL2: il path tracer resta spento
  }
  photoProbe = { webgl2, float }
  return photoProbe
}

/**
 * T3 non è per tutti: servono WebGL2, accumulo float e un dispositivo che regge
 * l'editing. Gli indizi scelgono, la misura dei frame conferma (fps reali).
 */
export function photoSupport(deviceTier: Tier, measuredFps: number, touch = isTouchDevice()): PhotoSupport {
  const off: PhotoSupport = { ok: false, reason: '', samples: 0, width: 0, height: 0 }
  if (typeof document === 'undefined') return { ...off, reason: 'Serve un browser con WebGL2.' }

  const probe = probePhotoRenderer()
  if (!probe.webgl2) return { ...off, reason: 'Questo browser non espone WebGL2: il path tracing non può girare.' }
  if (!probe.float) {
    return { ...off, reason: 'La GPU non sa accumulare campioni in virgola mobile (manca EXT_color_buffer_float).' }
  }
  if (touch) {
    return { ...off, reason: 'Su telefono/tablet un path tracer impiegherebbe minuti: apri il progetto sul PC per la foto realistica.' }
  }
  if (deviceTier === 'T0') {
    return { ...off, reason: 'GPU troppo modesta per il path tracing: la foto richiederebbe troppo tempo.' }
  }
  if (measuredFps > 0 && measuredFps < 20) {
    return { ...off, reason: `Editing a ${Math.round(measuredFps)} fps: troppo lento per la foto realistica.` }
  }

  const high = deviceTier === 'T2'
  return {
    ok: true,
    reason: high
      ? 'Pronta: 512 campioni a 1536×960, denoise, PNG scaricabile.'
      : 'Versione leggera: 256 campioni a 1024×640, denoise, PNG scaricabile.',
    samples: high ? 512 : 256,
    width: high ? 1536 : 1024,
    height: high ? 960 : 640,
  }
}

export interface TierPlan {
  cap: Tier
  auto: boolean
}

/** La preferenza dell'utente fissa il tetto; "auto" lascia decidere al dispositivo. */
export function tierPlan(
  quality: QualityPreference,
  realisticLights: boolean,
  deviceTier: Tier,
): TierPlan {
  if (!realisticLights) return { cap: 'T0', auto: false }
  if (quality === 'bassa') return { cap: 'T0', auto: false }
  if (quality === 'media') return { cap: 'T1', auto: false }
  if (quality === 'alta') return { cap: 'T2', auto: false }
  return { cap: deviceTier, auto: true }
}
