import { useRef, useState } from 'react'
import { useProject } from '../state/project'
import type { Step } from '../lib/storage'
import { downloadProjectFile, parseProjectFile, ProjectFileError, restoreProjectModels } from '../lib/project-file'

const STEPS: Array<{ key: Step; label: string }> = [
  { key: 'pianta', label: '1 · Pianta' },
  { key: 'scala', label: '2 · Scala' },
  { key: 'altezze', label: '3 · Altezze' },
  { key: 'muri', label: '4 · Muri' },
  { key: 'arredi', label: '5 · Arredi' },
]

const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform)
const mod = isMac ? '⌘' : 'Ctrl+'

export default function TopBar() {
  const step = useProject((s) => s.step)
  const mode = useProject((s) => s.mode)
  const name = useProject((s) => s.name)
  const setName = useProject((s) => s.setName)
  const setStep = useProject((s) => s.setStep)
  const setMode = useProject((s) => s.setMode)
  const reset = useProject((s) => s.reset)
  const undo = useProject((s) => s.undo)
  const redo = useProject((s) => s.redo)
  const canUndo = useProject((s) => s.canUndo)
  const canRedo = useProject((s) => s.canRedo)
  const hasWalls = useProject((s) => s.walls.length > 0)
  const fileRef = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)

  const flash = (text: string, error = false) => {
    setNotice({ text, error })
    setTimeout(() => setNotice((current) => (current?.text === text ? null : current)), 4000)
  }

  const exportJson = () => {
    const state = useProject.getState()
    void downloadProjectFile(state.name, state)
      .then(({ models, skipped }) => {
        if (!models && !skipped) flash('Progetto esportato in .json')
        else if (!skipped) flash(`Progetto esportato con ${models} ${models === 1 ? 'modello' : 'modelli'} 3D dentro`)
        else flash(`Progetto esportato: ${skipped} modelli troppo grandi non sono stati inclusi`, true)
      })
      .catch(() => flash('Export non riuscito.', true))
  }

  const importJson = async (file: File | undefined) => {
    if (!file) return
    try {
      if (file.size > 20 * 1024 * 1024) throw new ProjectFileError('File troppo grande per un progetto (oltre 20 MB).')
      const doc = parseProjectFile(await file.text())
      const state = useProject.getState()
      // prima i modelli 3D nella libreria, poi il documento che li cita
      if (doc.models.length) await restoreProjectModels(doc.models)
      state.loadDocument(doc)
      if (state.step === 'pianta' || state.step === 'scala') state.setStep('muri')
      const extra = doc.models.length ? `, e ${doc.models.length} modelli 3D` : ''
      flash(`Importati ${doc.walls.length} muri, ${doc.openings.length} aperture, ${doc.furniture.length} arredi${extra}. ${mod}Z per annullare.`)
    } catch (error) {
      flash(error instanceof ProjectFileError ? error.message : 'Import non riuscito.', true)
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <header className="topbar">
      <div className="brand">
        Casa <span>3D</span>
      </div>

      <input
        className="project-name"
        type="text"
        value={name}
        aria-label="Nome del progetto"
        maxLength={80}
        onChange={(event) => setName(event.target.value)}
        onBlur={(event) => {
          if (!event.target.value.trim()) setName('Casa senza nome')
        }}
      />

      <nav className="steps">
        {STEPS.map((item) => (
          <button
            key={item.key}
            className={step === item.key ? 'step active' : 'step'}
            onClick={() => setStep(item.key)}
            type="button"
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="topbar-right">
        {notice && <span className={notice.error ? 'notice error' : 'notice'}>{notice.text}</span>}
        <div className="toggle">
          <button type="button" onClick={undo} disabled={!canUndo} title={`Annulla (${mod}Z)`} aria-label="Annulla">
            ↶
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canRedo}
            title={`Ripeti (${mod}${isMac ? '⇧Z' : 'Y'})`}
            aria-label="Ripeti"
          >
            ↷
          </button>
        </div>
        <div className="toggle">
          <button type="button" className={mode === 'plan' ? 'on' : ''} onClick={() => setMode('plan')}>
            Pianta
          </button>
          <button type="button" className={mode === '3d' ? 'on' : ''} onClick={() => setMode('3d')}>
            3D
          </button>
        </div>
        <div className="toggle">
          <button type="button" onClick={exportJson} disabled={!hasWalls} title="Scarica il progetto come .json">
            Esporta
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} title="Apri un progetto .json">
            Importa
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void importJson(event.target.files?.[0])}
        />
        <button
          type="button"
          className="ghost"
          onClick={() => {
            if (confirm('Ricominciare da zero? Il progetto salvato in questo browser viene perso (esportalo prima, se ti serve).')) reset()
          }}
        >
          Ricomincia
        </button>
      </div>
    </header>
  )
}
