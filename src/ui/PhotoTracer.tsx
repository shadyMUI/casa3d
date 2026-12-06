import { useCallback, useEffect, useRef, useState } from 'react'
import { usePhoto } from '../state/photo'
import { useProject } from '../state/project'
import { fileSlug } from '../lib/project-file'

type Phase = 'preparing' | 'running' | 'done' | 'error'

interface Progress {
  samples: number
  total: number
  elapsedMs: number
  etaMs: number
}

interface Output {
  url: string
  width: number
  height: number
  samples: number
  elapsedMs: number
  bytes: number
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1).replace('.', ',')} s`

export default function PhotoTracer() {
  const open = usePhoto((state) => state.open)
  const run = usePhoto((state) => state.run)
  const closePhoto = usePhoto((state) => state.closePhoto)
  const rerun = usePhoto((state) => state.rerun)
  const setBusy = usePhoto((state) => state.setBusy)
  const projectName = useProject((state) => state.name)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sessionRef = useRef<{ cancel: () => void; dispose: () => void } | null>(null)
  const outputRef = useRef<Output | null>(null)
  const [phase, setPhase] = useState<Phase>('preparing')
  const [progress, setProgress] = useState<Progress>({ samples: 0, total: 0, elapsedMs: 0, etaMs: 0 })
  const [output, setOutput] = useState<Output | null>(null)
  const [message, setMessage] = useState('Preparo la scena…')

  const replaceOutput = useCallback((next: Output | null) => {
    if (outputRef.current) URL.revokeObjectURL(outputRef.current.url)
    outputRef.current = next
    setOutput(next)
  }, [])

  useEffect(() => {
    if (!open) return
    const canvas = canvasRef.current
    if (!canvas) return

    let disposed = false
    // l'editor resta in pausa per tutto il tempo in cui l'overlay è aperto, non solo
    // durante il render: altrimenti Canc o le frecce modificherebbero la scena sotto la foto
    let pausedViewer: { resume: () => void } | null = null
    setPhase('preparing')
    replaceOutput(null)
    setMessage('Preparo la scena…')
    setProgress({ samples: 0, total: 0, elapsedMs: 0, etaMs: 0 })
    setBusy(true)

    void (async () => {
      try {
        const [tracer, viewerModule, deviceModule] = await Promise.all([
          import('../scene/pathtrace/tracer'),
          import('../scene/viewer'),
          import('../scene/device'),
        ])
        if (disposed) return

        const viewer = viewerModule.getViewer()
        if (!viewer) throw new Error('La scena 3D non è pronta: disegna la casa prima della foto.')
        const stats = viewer.stats()
        const support = deviceModule.photoSupport(stats.deviceTier, stats.fps)
        if (!support.ok) throw new Error(support.reason)

        // in sviluppo: __photoTest permette prove rapide a bassa risoluzione
        const override = import.meta.env.DEV
          ? (window as unknown as { __photoTest?: Partial<{ width: number; height: number; samples: number }> })
              .__photoTest
          : undefined
        const width = override?.width ?? support.width
        const height = override?.height ?? support.height
        // campioni: quelli scelti a mano (64–512), altrimenti quelli proposti dal dispositivo
        const requested = usePhoto.getState().samples
        const samples = Math.max(64, Math.min(512, override?.samples ?? requested ?? support.samples))

        const scene = viewer.captureForPhoto(usePhoto.getState().framing)
        if (scene.triCount === 0) throw new Error('La scena è vuota: disegna almeno un muro.')

        viewer.pause()
        pausedViewer = viewer

        // lascia disegnare l'overlay prima della compilazione degli shader (che blocca)
        await new Promise((resolve) => setTimeout(resolve, 30))
        if (disposed) return

        const session = new tracer.PhotoSession(canvas, scene, {
          width,
          height,
          samples,
          onProgress: (next) => {
            if (disposed) return
            setProgress(next)
            setMessage(`${next.samples} / ${next.total} campioni · ${seconds(next.elapsedMs)} · ~${seconds(next.etaMs)} rimasti`)
          },
        })
        sessionRef.current = session
        setPhase('running')
        setMessage(`0 / ${samples} campioni`)

        const result = await session.start()
        if (disposed) return
        replaceOutput({
          url: URL.createObjectURL(result.blob),
          width: result.width,
          height: result.height,
          samples: result.samples,
          elapsedMs: result.elapsedMs,
          bytes: result.blob.size,
        })
        setPhase('done')
        setMessage(
          `${result.width}×${result.height} px · ${result.samples} campioni · ${result.triangles.toLocaleString('it-IT')} triangoli · ${seconds(result.elapsedMs)}`,
        )
      } catch (error) {
        if (disposed) return
        const text = error instanceof Error ? error.message : String(error)
        setPhase('error')
        setMessage(text === 'cancelled' ? 'Render annullato.' : text)
        if (text !== 'cancelled') console.error('[foto realistica]', error)
      } finally {
        if (!disposed) setBusy(false)
      }
    })()

    return () => {
      disposed = true
      sessionRef.current?.cancel()
      sessionRef.current?.dispose()
      sessionRef.current = null
      pausedViewer?.resume()
      setBusy(false)
    }
  }, [open, run, setBusy, replaceOutput])

  // l'URL della foto vive finché l'overlay è aperto
  useEffect(() => {
    if (!open) replaceOutput(null)
  }, [open, replaceOutput])

  const cancel = useCallback(() => {
    sessionRef.current?.cancel()
  }, [])

  const close = useCallback(() => {
    sessionRef.current?.cancel()
    closePhoto()
  }, [closePhoto])

  // Esc: durante il render annulla, dopo chiude
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (phase === 'running') cancel()
      else close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, phase, cancel, close])

  if (!open) return null

  const percent = progress.total > 0 ? Math.min(100, (progress.samples / progress.total) * 100) : 0
  const filename = `${fileSlug(projectName)}-foto.png`

  return (
    <div className="photo-overlay" role="dialog" aria-modal="true" aria-label="Foto realistica">
      <div className="photo-preview">
        <canvas ref={canvasRef} className="photo-canvas" />
      </div>
      <div className="photo-bar">
        <div className="photo-meta">
          <strong>Foto realistica · path tracing</strong>
          <span aria-live="polite">{message}</span>
        </div>
        <div className="photo-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
          <div className="photo-fill" style={{ width: `${percent}%` }} />
        </div>
        <div className="photo-actions">
          {phase === 'running' && (
            <button type="button" className="secondary" onClick={cancel}>
              Annulla
            </button>
          )}
          {phase === 'done' && output && (
            <a className="photo-download" href={output.url} download={filename}>
              Scarica PNG ({Math.round(output.bytes / 1024).toLocaleString('it-IT')} KB)
            </a>
          )}
          {(phase === 'done' || phase === 'error') && (
            <button type="button" className="secondary" onClick={rerun}>
              Scatta di nuovo
            </button>
          )}
          <button type="button" className="link" onClick={close}>
            Chiudi
          </button>
        </div>
      </div>
    </div>
  )
}
