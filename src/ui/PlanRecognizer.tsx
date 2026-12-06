import { useEffect, useRef, useState } from 'react'
import { useProject, type DocumentState } from '../state/project'
import { cleanupReading, CleanupError, type CleanupReport } from '../lib/plan-cleanup'
import { recognizeImage } from '../lib/recognize-client'
import type { PlanReading, RoomKind } from '../shared/plan-reading'

interface Draft {
  doc: DocumentState
  report: CleanupReport
  model: string
  elapsedMs: number
}

const ROOM_LABEL: Record<RoomKind, string> = {
  soggiorno: 'soggiorno',
  cucina: 'cucina',
  camera: 'camera',
  bagno: 'bagno',
  corridoio: 'corridoio',
  ingresso: 'ingresso',
  studio: 'studio',
  ripostiglio: 'ripostiglio',
  balcone: 'balcone',
  altro: 'altro',
}

const SCALE_LABEL: Record<CleanupReport['scale']['source'], string> = {
  cad_file: 'dal file CAD',
  written_sizes: 'dalle quote scritte',
  doors: 'dalla larghezza delle porte',
  ai_estimate: 'stimata',
  set_by_hand: 'impostata a mano',
  unknown: 'sconosciuta',
}

const percent = (value: number) => `${Math.round(value * 100)}%`
const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`

/**
 * Riconoscimento della pianta: la foto va al modello dal server, che la riscrive in
 * geometria. Il codice (plan-cleanup) raddrizza, allinea, salda e calcola la scala,
 * e la bozza si mostra prima di applicarla: una lettura AI va sempre guardata.
 */
export default function PlanRecognizer() {
  const planImage = useProject((s) => s.planImage)
  const imageSize = useProject((s) => s.imageSize)
  const heights = useProject((s) => s.heights)
  const finishes = useProject((s) => s.finishes)
  const walls = useProject((s) => s.walls)
  const applyRecognition = useProject((s) => s.applyRecognition)

  const [consent, setConsent] = useState(false)
  const [proposeFurniture, setProposeFurniture] = useState(true)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // chiudendo il passo (o la pagina) la richiesta in corso si annulla: niente
  // lavoro pagato che arriva quando non serve più
  useEffect(() => () => abortRef.current?.abort(), [])

  /** lettura del modello → documento pulito */
  const makeDraft = (reading: PlanReading, model: string, elapsedMs: number) => {
    if (!imageSize) return
    const { doc, report } = cleanupReading(reading, { image: imageSize, heights, finishes, proposeFurniture })
    setDraft({ doc, report, model, elapsedMs })
  }

  const run = async () => {
    if (!planImage || !imageSize || running) return
    setRunning(true)
    setError(null)
    setDraft(null)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const result = await recognizeImage(planImage, controller.signal)
      makeDraft(result.reading, result.model, result.elapsedMs)
    } catch (err) {
      if (controller.signal.aborted) setError('Riconoscimento annullato.')
      else if (err instanceof CleanupError) setError(err.message)
      else setError(err instanceof Error ? err.message : 'Riconoscimento non riuscito.')
    } finally {
      abortRef.current = null
      setRunning(false)
    }
  }

  const cancel = () => {
    abortRef.current?.abort()
    setRunning(false)
  }

  const apply = () => {
    if (!draft) return
    applyRecognition(draft.doc)
    setDraft(null)
    setConsent(false)
  }

  if (!planImage || !imageSize) return null

  const report = draft?.report

  return (
    <div className="card recog">
      <div className="row-between">
        <strong>Riconoscimento AI</strong>
        <span className="muted small">sperimentale</span>
      </div>
      <p className="muted small">
        Un modello di visione legge muri, aperture, stanze e arredi disegnati. Poi il codice raddrizza gli angoli,
        chiude i giunti e ricava la scala. Funziona anche su un disegno a mano; la bozza va sempre controllata.
      </p>

      <label className="check">
        <input type="checkbox" checked={proposeFurniture} onChange={(e) => setProposeFurniture(e.target.checked)} />
        <span>
          Proponi arredi nelle stanze vuote
          <small>Divano in soggiorno, letto e armadio in camera, cucina e frigo in cucina: poi li sposti o li togli.</small>
        </span>
      </label>

      {!draft && (
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>
            La foto lascia questo computer
            <small>
              Va al fornitore del modello, che la legge e restituisce la geometria. L'app non la conserva: dal progetto
              resta solo la geometria.
            </small>
          </span>
        </label>
      )}

      {error && <p className="error">{error}</p>}

      {!draft && (
        <>
          <div className="row-buttons">
            <button type="button" className="primary" disabled={!consent || running} onClick={() => void run()}>
              {running ? 'Sto leggendo la pianta…' : 'Riconosci con AI'}
            </button>
            {running && (
              <button type="button" className="ghost" onClick={cancel}>
                Annulla
              </button>
            )}
          </div>
          {running && (
            <p className="muted small">
              Può richiedere da 20 a 60 secondi: il modello guarda l'immagine e riscrive la geometria.
            </p>
          )}
          <p className="muted small">
            Serve <code>ANTHROPIC_API_KEY</code> nel file <code>.env</code>: la chiave resta sul server, non nel browser.
          </p>
        </>
      )}

      {report && draft && (
        <div className="recog-report">
          <div className="recog-grid">
            <span>Muri</span>
            <b>{report.walls}</b>
            <span>Aperture</span>
            <b>{report.openings}</b>
            <span>Arredi</span>
            <b>
              {report.furnitureRead}
              {report.furnitureProposed ? ` + ${report.furnitureProposed} proposti` : ''}
            </b>
            <span>Stanze</span>
            <b>{report.rooms.length}</b>
            <span>Scala</span>
            <b>
              {SCALE_LABEL[report.scale.source]} · {percent(report.scale.confidence)}
            </b>
            <span>Da controllare</span>
            <b>{report.uncertain}</b>
          </div>

          {report.rooms.length > 0 && (
            <p className="muted small">
              {report.rooms
                .map((r) => `${r.label || ROOM_LABEL[r.kind]}${r.declaredArea ? ` (${r.declaredArea} m²)` : ''}`)
                .join(' · ')}
            </p>
          )}

          <p className="muted small">{report.scale.detail}</p>
          {report.warnings.map((warning) => (
            <p key={warning} className="recog-warn small">
              {warning}
            </p>
          ))}
          {report.notes && <p className="recog-note small">Note del modello: {report.notes}</p>}
          <p className="muted small">
            {draft.model} · {seconds(draft.elapsedMs)}
          </p>

          <div className="row-buttons">
            <button type="button" className="primary" onClick={apply} disabled={walls.length > 0}>
              {walls.length > 0 ? 'Svuota prima i muri attuali' : 'Usa questa bozza'}
            </button>
            <button type="button" className="ghost" onClick={() => setDraft(null)}>
              Scarta
            </button>
          </div>
          {walls.length > 0 && (
            <p className="muted small">
              Hai già {walls.length} muri disegnati: la bozza li sostituirebbe. Azzera il progetto dal menu, oppure
              scarta la bozza e continua a mano.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
