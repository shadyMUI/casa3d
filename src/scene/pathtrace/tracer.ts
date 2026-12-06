import { packScene, TEX_WIDTH } from './pack'
import { ACCUM_FRAG, DISPLAY_FRAG, GBUFFER_FRAG, VERTEX_SHADER } from './shaders'
import type { PhotoScene } from './types'

export interface PhotoProgress {
  samples: number
  total: number
  elapsedMs: number
  etaMs: number
  spp: number
}

export interface PhotoResult {
  blob: Blob
  width: number
  height: number
  samples: number
  elapsedMs: number
  triangles: number
  /** come è stato misurato il carico GPU per frame: timer GPU o lettura sincrona di un pixel */
  timing: 'gpu-timer' | 'blocking-read'
}

export interface PhotoOptions {
  width: number
  height: number
  /** campioni totali garantiti prima di dichiarare la foto finita */
  samples: number
  onProgress?: (progress: PhotoProgress) => void
}

type Uniforms = Record<string, WebGLUniformLocation | null>

interface Target {
  texture: WebGLTexture
  framebuffer: WebGLFramebuffer
}

/** Errore con messaggio già pronto per l'utente. */
export class PhotoError extends Error {}

const SCENE_UNIFORMS = [
  'tGeo',
  'tAlbedo',
  'tNodes',
  'uRes',
  'uCamPos',
  'uCamRight',
  'uCamUp',
  'uCamFwd',
  'uTanHalf',
  'uTriCount',
  'uNodeCount',
  'uUseBvh',
]
const ACCUM_UNIFORMS = [...SCENE_UNIFORMS, 'tLights', 'tAccum', 'uSunDir', 'uSampleBase', 'uSpp', 'uBounces', 'uLightCount']
const DISPLAY_UNIFORMS = ['tAccum', 'tNormalDepth', 'tAlbedo', 'uSize', 'uExposure', 'uDenoise', 'uSigma', 'uStride']

const EXPOSURE = 0.55
const BOUNCES = 5
const MAX_SPP = 16
/** tempo GPU per frame a cui punta lo spp adattivo: UI fluida, lontano dal reset del driver (TDR, ~2 s) */
const TARGET_FRAME_MS = 30

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new PhotoError('Shader non creato: la GPU ha esaurito le risorse.')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'errore sconosciuto'
    gl.deleteShader(shader)
    throw new Error(`Shader non compilato: ${log.slice(0, 400)}`)
  }
  return shader
}

function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram()
  if (!program) throw new PhotoError('Programma GPU non creato.')
  const vs = compile(gl, gl.VERTEX_SHADER, vertex)
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragment)
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.bindAttribLocation(program, 0, 'aPos')
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'errore sconosciuto'
    gl.deleteProgram(program)
    throw new Error(`Programma non linkato: ${log.slice(0, 400)}`)
  }
  return program
}

function uniformsOf(gl: WebGL2RenderingContext, program: WebGLProgram, names: string[]): Uniforms {
  const uniforms: Uniforms = {}
  for (const name of names) uniforms[name] = gl.getUniformLocation(program, name)
  return uniforms
}

function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize(v: [number, number, number]): [number, number, number] {
  const length = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / length, v[1] / length, v[2] / length]
}

interface TimerExt {
  TIME_ELAPSED_EXT: number
  GPU_DISJOINT_EXT: number
}

/**
 * Path tracer progressivo su WebGL2 puro.
 *
 * - nessuna dipendenza: three non viene importato qui, il chunk non duplica il motore
 * - BVH in texture: il costo per raggio cresce col logaritmo dei triangoli, non col numero
 * - ogni frame aggiunge `spp` campioni all'accumulo (media progressiva in texture float);
 *   `spp` segue il tempo GPU misurato, non quello CPU (le draw call sono asincrone)
 * - il numero totale di campioni è garantito: la foto finisce quando li ha tutti
 * - annullabile in qualsiasi momento; alla fine produce un PNG alla risoluzione piena
 */
export class PhotoSession {
  private readonly scene: PhotoScene
  private readonly options: PhotoOptions
  private readonly canvas: HTMLCanvasElement
  private readonly gl: WebGL2RenderingContext

  private readonly accumProgram: WebGLProgram
  private readonly gbufferProgram: WebGLProgram
  private readonly displayProgram: WebGLProgram
  private readonly accumUniforms: Uniforms
  private readonly gbufferUniforms: Uniforms
  private readonly displayUniforms: Uniforms
  private readonly vao: WebGLVertexArrayObject
  private readonly vertexBuffer: WebGLBuffer
  private readonly textures: WebGLTexture[] = []
  private readonly framebuffers: WebGLFramebuffer[] = []
  private readonly targets: Target[] = []
  private readonly texGeo: WebGLTexture
  private readonly texAlbedo: WebGLTexture
  private readonly texNodes: WebGLTexture
  private readonly texLights: WebGLTexture
  private readonly gNormalDepth: WebGLTexture
  private readonly gAlbedo: WebGLTexture
  private readonly gFramebuffer: WebGLFramebuffer
  private readonly triCount: number
  private readonly nodeCount: number
  private readonly useBvh: boolean

  private readonly timer: TimerExt | null
  private readonly pendingQueries: Array<{ query: WebGLQuery; spp: number }> = []
  private readonly probe = new Float32Array(4)
  /** senza accumulo a 32 bit la lettura float non è garantita: si resta prudenti */
  private maxSpp = MAX_SPP

  private readonly totalSamples: number
  private startedAt = 0
  private samples = 0
  private spp = 1
  private writeIndex = 0
  private gbufferReady = false
  private cancelled = false
  private finished = false
  private contextLost = false
  private raf = 0
  private timeout: ReturnType<typeof setTimeout> | undefined

  private resolveStart: ((result: PhotoResult) => void) | null = null
  private rejectStart: ((error: Error) => void) | null = null

  private readonly onContextLost = (event: Event) => {
    event.preventDefault()
    this.contextLost = true
    this.fail(
      new PhotoError(
        'La GPU ha interrotto il render (il driver si è ripristinato). Chiudi altre app pesanti e riprova, oppure scegli la qualità "Media".',
      ),
    )
  }

  constructor(canvas: HTMLCanvasElement, scene: PhotoScene, options: PhotoOptions) {
    this.scene = scene
    this.options = options
    this.canvas = canvas
    this.totalSamples = Math.max(8, Math.round(options.samples))

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    if (!gl) throw new PhotoError('WebGL2 non disponibile in questo browser.')
    this.gl = gl
    canvas.addEventListener('webglcontextlost', this.onContextLost)

    canvas.width = options.width
    canvas.height = options.height

    const floats = gl.getExtension('EXT_color_buffer_float')
    const halves = floats ? null : gl.getExtension('EXT_color_buffer_half_float')
    if (!floats && !halves) {
      throw new PhotoError('La GPU non sa accumulare campioni in virgola mobile (manca EXT_color_buffer_float).')
    }
    const internalFormat = floats ? gl.RGBA32F : gl.RGBA16F
    if (!floats) this.maxSpp = 4
    const uploadType = floats ? gl.FLOAT : gl.HALF_FLOAT
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null

    this.accumProgram = link(gl, VERTEX_SHADER, ACCUM_FRAG)
    this.gbufferProgram = link(gl, VERTEX_SHADER, GBUFFER_FRAG)
    this.displayProgram = link(gl, VERTEX_SHADER, DISPLAY_FRAG)
    this.accumUniforms = uniformsOf(gl, this.accumProgram, ACCUM_UNIFORMS)
    this.gbufferUniforms = uniformsOf(gl, this.gbufferProgram, SCENE_UNIFORMS)
    this.displayUniforms = uniformsOf(gl, this.displayProgram, DISPLAY_UNIFORMS)

    this.vao = gl.createVertexArray() as WebGLVertexArrayObject
    this.vertexBuffer = gl.createBuffer() as WebGLBuffer
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    const packed = packScene(scene)
    this.triCount = packed.triCount
    this.nodeCount = packed.nodeCount
    // in sviluppo window.__photoLinear = true forza l'intersezione lineare (riferimento)
    const forceLinear =
      import.meta.env.DEV && !!(window as unknown as { __photoLinear?: boolean }).__photoLinear
    this.useBvh = !forceLinear

    const maxTexels = TEX_WIDTH * gl.getParameter(gl.MAX_TEXTURE_SIZE)
    if (packed.triCount * 3 > maxTexels || packed.nodeCount * 2 > maxTexels) {
      throw new PhotoError('La scena è troppo grande per la memoria della GPU.')
    }
    this.texGeo = this.makeDataTexture(packed.geo, packed.triCount * 3)
    this.texAlbedo = this.makeDataTexture(packed.albedo, packed.triCount)
    this.texNodes = this.makeDataTexture(packed.nodes, packed.nodeCount * 2)
    this.texLights = this.makeDataTexture(scene.lights, scene.lightCount * 3)

    const makeTarget = (): WebGLTexture => {
      const texture = gl.createTexture() as WebGLTexture
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, options.width, options.height, 0, gl.RGBA, uploadType, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      this.textures.push(texture)
      return texture
    }
    const checkFramebuffer = () => {
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new PhotoError(`La GPU non riesce a renderizzare su texture float (status ${status}).`)
      }
    }

    for (let i = 0; i < 2; i += 1) {
      const texture = makeTarget()
      const framebuffer = gl.createFramebuffer() as WebGLFramebuffer
      this.framebuffers.push(framebuffer)
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      checkFramebuffer()
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      this.targets.push({ texture, framebuffer })
    }

    // G-buffer: due uscite nello stesso passaggio (MRT)
    this.gNormalDepth = makeTarget()
    this.gAlbedo = makeTarget()
    this.gFramebuffer = gl.createFramebuffer() as WebGLFramebuffer
    this.framebuffers.push(this.gFramebuffer)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gFramebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.gNormalDepth, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.gAlbedo, 0)
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
    checkFramebuffer()

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
  }

  private makeDataTexture(data: Float32Array, texelCount: number): WebGLTexture {
    const gl = this.gl
    // larghezza SEMPRE TEX_WIDTH: gli shader indicizzano con index % 1024
    const width = TEX_WIDTH
    const height = Math.max(1, Math.ceil(Math.max(1, texelCount) / width))
    const padded = new Float32Array(width * height * 4)
    padded.set(data.subarray(0, Math.min(data.length, padded.length)))
    const texture = gl.createTexture() as WebGLTexture
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, padded)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.textures.push(texture)
    return texture
  }

  start(): Promise<PhotoResult> {
    return new Promise<PhotoResult>((resolve, reject) => {
      this.resolveStart = resolve
      this.rejectStart = reject
      this.startedAt = performance.now()
      this.schedule()
    })
  }

  cancel(): void {
    if (this.finished || this.cancelled) return
    this.cancelled = true
    this.unschedule()
    this.rejectStart?.(new Error('cancelled'))
    this.rejectStart = null
    this.resolveStart = null
  }

  dispose(): void {
    this.unschedule()
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost)
    const gl = this.gl
    if (!gl.isContextLost()) {
      for (const pending of this.pendingQueries) gl.deleteQuery(pending.query)
      for (const framebuffer of this.framebuffers) gl.deleteFramebuffer(framebuffer)
      for (const texture of this.textures) gl.deleteTexture(texture)
      gl.deleteProgram(this.accumProgram)
      gl.deleteProgram(this.gbufferProgram)
      gl.deleteProgram(this.displayProgram)
      gl.deleteBuffer(this.vertexBuffer)
      gl.deleteVertexArray(this.vao)
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  /**
   * Prossimo frame. A scheda nascosta il browser sospende requestAnimationFrame:
   * si prosegue con un timer, così una foto lunga non si ferma se si cambia scheda
   * (il browser rallenta i timer in background, ma il render va avanti).
   */
  private schedule(): void {
    if (typeof document !== 'undefined' && document.hidden) {
      this.timeout = setTimeout(this.frame, 0)
    } else {
      this.raf = requestAnimationFrame(this.frame)
    }
  }

  private unschedule(): void {
    cancelAnimationFrame(this.raf)
    clearTimeout(this.timeout)
  }

  private fail(error: Error): void {
    if (this.finished || this.cancelled) return
    this.cancelled = true
    this.unschedule()
    this.rejectStart?.(error)
    this.rejectStart = null
    this.resolveStart = null
  }

  private readonly frame = (): void => {
    if (this.cancelled || this.finished || this.contextLost) return

    try {
      if (!this.gbufferReady) {
        this.renderGBuffer()
        this.gbufferReady = true
      }

      // A scheda nascosta non c'è niente da presentare e il browser concede un tick
      // al secondo: si fanno più passate per tick, ognuna sempre entro il budget GPU.
      const passes = document.hidden ? 8 : 1
      let spp = this.spp
      for (let pass = 0; pass < passes; pass += 1) {
        const remaining = this.totalSamples - this.samples
        if (remaining <= 0) break
        spp = Math.max(1, Math.min(this.spp, remaining))
        const start = performance.now()
        this.renderAccumulation(spp)
        this.samples += spp
        if (!this.timer && this.maxSpp === MAX_SPP) this.measureBlocking(start, spp)
      }
      if (this.timer) this.readTimerQueries()

      if (this.samples >= this.totalSamples) {
        void this.complete()
        return
      }
      this.renderDisplay(null)

      const elapsedMs = performance.now() - this.startedAt
      const perSample = elapsedMs / Math.max(1, this.samples)
      this.options.onProgress?.({
        samples: this.samples,
        total: this.totalSamples,
        elapsedMs,
        etaMs: Math.max(0, perSample * (this.totalSamples - this.samples)),
        spp,
      })

      this.schedule()
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)))
    }
  }

  /** sale con prudenza (+2 alla volta), scende subito */
  private retune(perSampleMs: number): void {
    const ideal = Math.floor(TARGET_FRAME_MS / Math.max(0.05, perSampleMs))
    this.spp = Math.max(1, Math.min(this.maxSpp, ideal < this.spp ? ideal : Math.min(ideal, this.spp + 2)))
  }

  /** Timer GPU (EXT_disjoint_timer_query_webgl2): misura esatta e non bloccante, arriva qualche frame dopo. */
  private readTimerQueries(): void {
    const gl = this.gl
    const timer = this.timer
    if (!timer) return
    const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) as boolean
    while (this.pendingQueries.length) {
      const pending = this.pendingQueries[0]
      if (!gl.getQueryParameter(pending.query, gl.QUERY_RESULT_AVAILABLE)) break
      this.pendingQueries.shift()
      const ns = gl.getQueryParameter(pending.query, gl.QUERY_RESULT) as number
      gl.deleteQuery(pending.query)
      if (!disjoint && ns > 0) this.retune(ns / 1e6 / pending.spp)
    }
  }

  /**
   * Senza timer GPU (spesso disattivato dai browser) si legge un pixel appena scritto:
   * readPixels aspetta la fine della passata, quindi il tempo trascorso è il tempo GPU
   * vero. La GPU è comunque il collo di bottiglia, l'attesa della CPU non costa campioni.
   */
  private measureBlocking(start: number, spp: number): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[this.writeIndex].framebuffer)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, this.probe)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.retune((performance.now() - start) / spp)
  }

  private cameraBasis() {
    const camera = this.scene.camera
    const eye = camera.position
    const target = camera.target
    const forward = normalize([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]])
    let right = normalize(cross(forward, [0, 1, 0]))
    // camera che guarda a piombo: "destra" presa dall'asse x del mondo
    if (Math.abs(forward[1]) > 0.999) right = [1, 0, 0]
    const up = cross(right, forward)
    return { eye, forward, right, up, tanHalf: Math.tan((camera.fovDeg * Math.PI) / 360) }
  }

  private setSceneUniforms(u: Uniforms): void {
    const gl = this.gl
    const { width, height } = this.options
    const basis = this.cameraBasis()
    this.bindTexture(0, this.texGeo, u.tGeo)
    this.bindTexture(1, this.texAlbedo, u.tAlbedo)
    this.bindTexture(2, this.texNodes, u.tNodes)
    gl.uniform2f(u.uRes, width, height)
    gl.uniform3f(u.uCamPos, basis.eye[0], basis.eye[1], basis.eye[2])
    gl.uniform3f(u.uCamRight, basis.right[0], basis.right[1], basis.right[2])
    gl.uniform3f(u.uCamUp, basis.up[0], basis.up[1], basis.up[2])
    gl.uniform3f(u.uCamFwd, basis.forward[0], basis.forward[1], basis.forward[2])
    gl.uniform1f(u.uTanHalf, basis.tanHalf)
    gl.uniform1i(u.uTriCount, this.triCount)
    gl.uniform1i(u.uNodeCount, this.nodeCount)
    gl.uniform1i(u.uUseBvh, this.useBvh ? 1 : 0)
  }

  private drawQuad(): void {
    const gl = this.gl
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
  }

  private renderGBuffer(): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gFramebuffer)
    gl.viewport(0, 0, this.options.width, this.options.height)
    gl.useProgram(this.gbufferProgram)
    this.setSceneUniforms(this.gbufferUniforms)
    this.drawQuad()
  }

  private renderAccumulation(spp: number): void {
    const gl = this.gl
    const read = this.targets[this.writeIndex]
    const write = this.targets[1 - this.writeIndex]
    gl.bindFramebuffer(gl.FRAMEBUFFER, write.framebuffer)
    gl.viewport(0, 0, this.options.width, this.options.height)
    gl.useProgram(this.accumProgram)

    const u = this.accumUniforms
    this.setSceneUniforms(u)
    this.bindTexture(3, this.texLights, u.tLights)
    this.bindTexture(4, read.texture, u.tAccum)
    const sun = normalize([0.42, 0.78, 0.46])
    gl.uniform3f(u.uSunDir, sun[0], sun[1], sun[2])
    gl.uniform1i(u.uSampleBase, this.samples)
    gl.uniform1i(u.uSpp, spp)
    gl.uniform1i(u.uBounces, BOUNCES)
    gl.uniform1i(u.uLightCount, this.scene.lightCount)

    let query: WebGLQuery | null = null
    if (this.timer && this.pendingQueries.length < 4) {
      query = gl.createQuery()
      if (query) gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query)
    }
    this.drawQuad()
    if (query && this.timer) {
      gl.endQuery(this.timer.TIME_ELAPSED_EXT)
      this.pendingQueries.push({ query, spp })
    }

    this.writeIndex = 1 - this.writeIndex
  }

  private renderDisplay(framebuffer: WebGLFramebuffer | null): void {
    const gl = this.gl
    const { width, height } = this.options
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.viewport(0, 0, width, height)
    gl.useProgram(this.displayProgram)
    const u = this.displayUniforms
    this.bindTexture(0, this.targets[this.writeIndex].texture, u.tAccum)
    this.bindTexture(1, this.gNormalDepth, u.tNormalDepth)
    this.bindTexture(2, this.gAlbedo, u.tAlbedo)
    gl.uniform2i(u.uSize, width, height)
    gl.uniform1f(u.uExposure, EXPOSURE)
    gl.uniform1f(u.uDenoise, 1)
    // pochi campioni: filtro largo e tollerante; tanti campioni: quasi niente
    const samples = Math.max(1, this.samples)
    gl.uniform1f(u.uSigma, Math.min(2.5, Math.max(0.12, 2.5 / Math.sqrt(samples))))
    gl.uniform1i(u.uStride, samples < 48 ? 2 : 1)
    this.drawQuad()
  }

  private async complete(): Promise<void> {
    if (this.finished) return
    this.finished = true
    this.unschedule()

    try {
      this.renderDisplay(null)
      const blob = await this.createPng()
      this.resolveStart?.({
        blob,
        width: this.options.width,
        height: this.options.height,
        samples: this.samples,
        elapsedMs: performance.now() - this.startedAt,
        triangles: this.triCount,
        timing: this.timer ? 'gpu-timer' : 'blocking-read',
      })
    } catch (error) {
      this.rejectStart?.(error instanceof Error ? error : new Error(String(error)))
    }
    this.resolveStart = null
    this.rejectStart = null
  }

  private async createPng(): Promise<Blob> {
    const gl = this.gl
    const { width, height } = this.options

    const texture = gl.createTexture() as WebGLTexture
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    const framebuffer = gl.createFramebuffer() as WebGLFramebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)

    this.renderDisplay(framebuffer)
    const pixels = new Uint8Array(width * height * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(framebuffer)
    gl.deleteTexture(texture)

    const flat = document.createElement('canvas')
    flat.width = width
    flat.height = height
    const context = flat.getContext('2d')
    if (!context) throw new PhotoError('Canvas 2D non disponibile per il PNG.')
    const image = context.createImageData(width, height)
    const rowBytes = width * 4
    for (let y = 0; y < height; y += 1) {
      const source = (height - 1 - y) * rowBytes
      image.data.set(pixels.subarray(source, source + rowBytes), y * rowBytes)
    }
    context.putImageData(image, 0, 0)

    const blob = await new Promise<Blob | null>((resolve) => flat.toBlob(resolve, 'image/png'))
    if (!blob) throw new PhotoError('Export PNG non riuscito.')
    return blob
  }

  private bindTexture(unit: number, texture: WebGLTexture, location: WebGLUniformLocation | null): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(location, unit)
  }
}
