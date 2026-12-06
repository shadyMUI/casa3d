import { useEffect, useRef, useState } from 'react'
import type { ViewerStats } from './scene/viewer'
import { useProject } from './state/project'
import TopBar from './ui/TopBar'
import Wizard from './ui/Wizard'
import Inspector from './ui/Inspector'
import PhotoTracer from './ui/PhotoTracer'

type ViewerHandle = { stats: () => ViewerStats }

function StatsPanel() {
  const [stats, setStats] = useState<ViewerStats | null>(null)
  useEffect(() => {
    const timer = setInterval(() => {
      const handle = (window as unknown as { __casa3d?: { viewer: ViewerHandle } }).__casa3d
      setStats(handle?.viewer.stats() ?? null)
    }, 600)
    return () => clearInterval(timer)
  }, [])
  if (!stats) return null
  return (
    <div className="stats">
      <div>
        <b>{stats.fps}</b> fps · {stats.frameMs} ms
      </div>
      <div>
        scala <b>{stats.scale.toFixed(2)}</b> · draw call <b>{stats.drawCalls}</b>
      </div>
      <div>
        triangoli <b>{stats.triangles.toLocaleString('it-IT')}</b> · texture {stats.textures}
      </div>
      <div>
        livello <b>{stats.tier}</b> (dispositivo {stats.deviceTier}) · dpr <b>{stats.dpr}</b>
        {stats.autoDrop > 0 ? ` · declassato ${stats.autoDrop} per frame lenti` : ''}
      </div>
      <div>
        post <b>{stats.post}</b> · ibl <b>{stats.ibl}</b>
      </div>
      <div className="stats-gpu">{stats.gpu}</div>
    </div>
  )
}

export default function App() {
  const stageRef = useRef<HTMLDivElement>(null)
  const [showStats, setShowStats] = useState(false)
  const [ready, setReady] = useState(false)
  const saveFailed = useProject((s) => s.saveFailed)
  const tool = useProject((s) => s.tool)
  const mode = useProject((s) => s.mode)
  const hasImage = useProject((s) => !!s.planImage)
  const step = useProject((s) => s.step)

  // Il motore 3D (three.js, ~200 KB) viaggia in un chunk separato: la prima schermata
  // — quella dell'upload — non lo scarica finché non serve davvero.
  const needsViewer = hasImage || step !== 'pianta'

  useEffect(() => {
    if (!needsViewer || !stageRef.current) return
    let cancelled = false
    let viewer: { dispose: () => void } | null = null
    void import('./scene/viewer').then((module) => {
      if (cancelled || !stageRef.current) return
      viewer = module.createViewer(stageRef.current)
      setReady(true)
    })
    return () => {
      cancelled = true
      viewer?.dispose()
      setReady(false)
    }
  }, [needsViewer])

  useEffect(() => {
    const toggle = () => setShowStats((value) => !value)
    window.addEventListener('casa3d:toggle-stats', toggle)
    return () => window.removeEventListener('casa3d:toggle-stats', toggle)
  }, [])

  return (
    <div className="app">
      <TopBar />
      <main className="layout">
        <aside className="panel side">
          <Wizard />
        </aside>

        <section className="stage">
          <div className="stage-host" ref={stageRef} />
          {!ready && (
            <div className="stage-placeholder">
              <strong>Qui nascerà la casa 3D</strong>
              <span>Carica la pianta (o salta il passaggio) per iniziare.</span>
            </div>
          )}
          <div className="stage-hint">
            {mode === 'plan'
              ? tool === 'wall'
                ? 'Click sul primo punto, poi sul secondo. Esc per uscire.'
                : tool === 'calibrate'
                  ? 'Click sui due estremi di una parete che conosci.'
                  : 'Trascina con il tasto destro per spostarti, rotella per lo zoom.'
              : 'Trascina per orbitare, rotella per lo zoom, trascina un mobile per spostarlo.'}
          </div>
          {showStats && <StatsPanel />}
          <PhotoTracer />
          {saveFailed && <div className="save-warning">Spazio del browser esaurito: il progetto resta in memoria ma non viene salvato. Esportalo o usa una foto più piccola.</div>}
        </section>

        <aside className="panel side right">
          <Inspector />
        </aside>
      </main>
    </div>
  )
}
