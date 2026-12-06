import { lazy, Suspense, useRef, useState } from 'react'
import { useProject } from '../state/project'
import { normalizePlanImage } from '../lib/image'
import { dist } from '../lib/geometry'
import NumberField from './NumberField'

// il riconoscitore (rete + pulizia geometrica) arriva solo quando c'è una foto da leggere:
// la prima schermata resta leggera
const PlanRecognizer = lazy(() => import('./PlanRecognizer'))

function meters(value: number): string {
  return `${value.toFixed(2)} m`
}

export default function Wizard() {
  const step = useProject((s) => s.step)
  const setStep = useProject((s) => s.setStep)
  const planImage = useProject((s) => s.planImage)
  const imageSize = useProject((s) => s.imageSize)
  const planBytes = useProject((s) => s.planBytes)
  const setPlanImage = useProject((s) => s.setPlanImage)
  const pxPerMeter = useProject((s) => s.pxPerMeter)
  const pick = useProject((s) => s.calibrationPick)
  const clearCalibration = useProject((s) => s.clearCalibration)
  const applyCalibration = useProject((s) => s.applyCalibration)
  const heights = useProject((s) => s.heights)
  const setHeights = useProject((s) => s.setHeights)
  const walls = useProject((s) => s.walls)
  const furniture = useProject((s) => s.furniture)
  const tool = useProject((s) => s.tool)
  const setTool = useProject((s) => s.setTool)

  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [realMeters, setRealMeters] = useState('')

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      const image = await normalizePlanImage(file)
      setPlanImage(image.dataUrl, image.width, image.height, image.bytes)
      setRealMeters('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Non riesco a leggere questa immagine.')
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const measured = pick?.b ? dist(pick.a, pick.b) : null
  // accetta la virgola decimale: "3,40" è il modo naturale di scriverlo in italiano
  const realValue = Number(realMeters.trim().replace(',', '.'))
  const realValid = realMeters.trim() !== '' && Number.isFinite(realValue) && realValue >= 0.2 && realValue <= 100

  if (step === 'pianta') {
    return (
      <div className="wizard">
        <h2>Carica la pianta</h2>
        <p className="muted">
          Una foto, uno screenshot o la scansione della planimetria. Se non ce l'hai, puoi disegnare i muri a mano più avanti.
        </p>

        <label className="dropzone">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={(event) => void onFile(event.target.files?.[0])}
          />
          <strong>{busy ? 'Sto preparando l\'immagine…' : 'Scegli un\'immagine'}</strong>
          <span className="muted">JPG o PNG · la riduco a 2000 px per tenerla leggera</span>
        </label>

        {error && <p className="error">{error}</p>}

        {planImage && imageSize && (
          <div className="card">
            <div className="row-between">
              <strong>Pianta caricata</strong>
              <span className="muted">
                {imageSize.width}×{imageSize.height} px
                {planBytes ? ` · ${Math.round(planBytes / 1024)} KB` : ''}
              </span>
            </div>
            <img className="thumb" src={planImage} alt="Planimetria caricata" />
            <button type="button" className="primary" onClick={() => setStep('scala')}>
              Avanti: definisci la scala
            </button>
            <button type="button" className="ghost" onClick={() => inputRef.current?.click()}>
              Sostituisci immagine
            </button>
          </div>
        )}

        {planImage && imageSize && (
          <Suspense fallback={<p className="muted small">Carico il riconoscimento…</p>}>
            <PlanRecognizer />
          </Suspense>
        )}

        <p className="muted small">
          Senza foto puoi comunque andare avanti e disegnare i muri sul vuoto: all'inizio 1 metro vale 100 px, poi correggi con la scala.
        </p>
        <button type="button" className="ghost" onClick={() => setStep('scala')}>
          Salta la foto
        </button>
      </div>
    )
  }

  if (step === 'scala') {
    return (
      <div className="wizard">
        <h2>Definisci la scala</h2>
        <p className="muted">
          Clicca i due estremi di una parete di cui conosci la lunghezza (una porta larga 80 cm è un buon riferimento) e dimmi quanto è lunga davvero.
        </p>

        <ol className="steps-list">
          <li className={pick?.a ? 'done' : ''}>Click sul primo estremo</li>
          <li className={pick?.b ? 'done' : ''}>Click sul secondo estremo</li>
          <li className={measured ? 'done' : ''}>Scrivi la lunghezza reale</li>
        </ol>

        {measured && (
          <div className="card">
            <p className="muted small">
              Nel progetto questa parete misura <b>{meters(measured)}</b>. Quanto è nella realtà?
            </p>
            <label className="field">
              <span>Lunghezza reale</span>
              <div className="input-row">
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={realMeters}
                  placeholder="es. 3,40"
                  onChange={(event) => setRealMeters(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && realValid) applyCalibration(realValue)
                  }}
                />
                <em>m</em>
              </div>
            </label>
            <button
              type="button"
              className="primary"
              disabled={!realValid}
              onClick={() => applyCalibration(realValue)}
            >
              Applica la scala
            </button>
            <button type="button" className="ghost" onClick={clearCalibration}>
              Rifai i due click
            </button>
          </div>
        )}

        <p className="muted small">
          Scala attuale: 1 m = {Math.round(pxPerMeter)} px dell'immagine. Se sbagli, torna qui: il modello si riscala insieme.
        </p>
        <button type="button" className="ghost" onClick={() => setStep('altezze')}>
          Salta per ora
        </button>
      </div>
    )
  }

  if (step === 'altezze') {
    return (
      <div className="wizard">
        <h2>Altezze</h2>
        <p className="muted">Una volta sola: valgono per tutta la casa e puoi cambiarle quando vuoi.</p>

        <NumberField
          label="Altezza del soffitto"
          value={heights.wallHeight}
          min={1.8}
          max={6}
          onChange={(value) => setHeights({ wallHeight: value })}
        />
        <NumberField
          label="Altezza delle porte"
          value={heights.doorHeight}
          min={1.5}
          max={3}
          onChange={(value) => setHeights({ doorHeight: value })}
        />
        <div className="grid-2">
          <NumberField
            label="Altezza finestre"
            value={heights.windowHeight}
            min={0.3}
            max={3}
            onChange={(value) => setHeights({ windowHeight: value })}
          />
          <NumberField
            label="Davanzale"
            value={heights.windowSill}
            min={0}
            max={2}
            onChange={(value) => setHeights({ windowSill: value })}
          />
        </div>
        <p className="muted small">
          Cambiandole si aggiornano i muri, le porte e le finestre che usano ancora questi valori; quelli ritoccati a mano restano come sono.
        </p>

        <button
          type="button"
          className="primary"
          onClick={() => {
            setStep('muri')
            setTool('wall')
          }}
        >
          Inizia a disegnare i muri
        </button>
      </div>
    )
  }

  if (step === 'muri') {
    return (
      <div className="wizard">
        <h2>Muri</h2>
        <p className="muted">
          Click sul primo punto, poi sui successivi: i muri si disegnano a catena, con lo spessore di 10 cm, e la quota compare mentre muovi il mouse. Si agganciano agli estremi già disegnati (25 cm, anello verde) e agli angoli di 15°. Chiudendo su un vertice esistente la catena finisce; Esc annulla il muro in corso, un secondo Esc esce.
        </p>

        <div className="card">
          <div className="row-between">
            <span>Muri disegnati</span>
            <b>{walls.length}</b>
          </div>
          <div className="row-between">
            <span>Modalità</span>
            <b>{tool === 'wall' ? 'Disegno' : 'Selezione'}</b>
          </div>
        </div>

        <button
          type="button"
          className={tool === 'wall' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'wall' ? 'select' : 'wall')}
        >
          {tool === 'wall' ? 'Ho finito di disegnare' : 'Disegna un muro'}
        </button>

        <p className="muted small">
          Seleziona un muro (in pianta basta cliccarci vicino) per cambiarne lunghezza, spessore, altezza e materiale, e per aggiungere porte e finestre. Canc elimina, Ctrl+Z annulla, Ctrl+Y ripete.
        </p>

        <button type="button" className="secondary" onClick={() => setStep('arredi')}>
          Vai agli arredi
        </button>
      </div>
    )
  }

  return (
    <div className="wizard">
      <h2>Arredi</h2>
      <p className="muted">
        Scegli un mobile dalla libreria a destra: compare al centro della casa. Trascinalo sul pavimento, ruotalo dal pannello.
      </p>

      <div className="card">
        <div className="row-between">
          <span>Mobili in casa</span>
          <b>{furniture.length}</b>
        </div>
        <div className="row-between">
          <span>Vista</span>
          <b>3D</b>
        </div>
      </div>

      <p className="muted small">
        Quando la casa è pronta, apri <b>Presentazione</b> nel pannello di destra per accendere le luci realistiche.
      </p>

      <button type="button" className="ghost" onClick={() => setStep('muri')}>
        Torna ai muri
      </button>
    </div>
  )
}
