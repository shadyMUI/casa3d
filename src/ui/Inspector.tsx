import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useProject } from '../state/project'
import { usePhoto } from '../state/photo'
import { guessDeviceTier, photoSupport, type PhotoSupport, type Tier } from '../scene/device'
import { CATALOG, CATALOG_KEYS } from '../lib/catalog'
import { deleteModel, listModels, saveModel, type ModelInfo } from '../lib/model-library'
const ModelCatalog = lazy(() => import('./ModelCatalog'))
import { wallLength } from '../lib/geometry'
import { FINISHES, MATERIAL_KEYS, type MaterialKey } from '../scene/materials'
import type { QualityPreference } from '../lib/storage'
import Num from './NumberField'

/** Il gate T3 segue la misura del dispositivo, non lo User-Agent: indizi + fps reali. */
function usePhotoSupport(): PhotoSupport | null {
  const [support, setSupport] = useState<PhotoSupport | null>(null)
  useEffect(() => {
    const read = () => {
      const handle = (
        window as unknown as { __casa3d?: { viewer: { stats: () => { deviceTier: Tier; fps: number } } } }
      ).__casa3d
      const stats = handle?.viewer.stats()
      setSupport(photoSupport(stats?.deviceTier ?? guessDeviceTier(), stats?.fps ?? 0))
    }
    read()
    const timer = setTimeout(read, 1600)
    return () => clearTimeout(timer)
  }, [])
  return support
}

function Presentation() {
  const quality = useProject((s) => s.quality)
  const setQuality = useProject((s) => s.setQuality)
  const realisticLights = useProject((s) => s.realisticLights)
  const setRealisticLights = useProject((s) => s.setRealisticLights)
  const floor = useProject((s) => s.finishes.floor)
  const wallFinish = useProject((s) => s.finishes.wall)
  const setFloorFinish = useProject((s) => s.setFloorFinish)
  const setDefaultWallFinish = useProject((s) => s.setDefaultWallFinish)
  const openPhoto = usePhoto((s) => s.openPhoto)
  const photoBusy = usePhoto((s) => s.busy)
  const framing = usePhoto((s) => s.framing)
  const setFraming = usePhoto((s) => s.setFraming)
  const samples = usePhoto((s) => s.samples)
  const setSamples = usePhoto((s) => s.setSamples)
  const hasWalls = useProject((s) => s.walls.length > 0)
  const support = usePhotoSupport()

  return (
    <section className="block">
      <h3>Presentazione</h3>

      <label className="check">
        <input
          type="checkbox"
          checked={realisticLights}
          onChange={(event) => setRealisticLights(event.target.checked)}
        />
        <span>
          Luci realistiche
          <small>IBL, materiali PBR, ombre morbide. Se il dispositivo è lento, la qualità scende da sola.</small>
        </span>
      </label>

      <label className="field">
        <span>Qualità</span>
        <select value={quality} onChange={(event) => setQuality(event.target.value as QualityPreference)}>
          <option value="auto">Auto (in base al dispositivo)</option>
          <option value="alta">Alta (presentazione)</option>
          <option value="media">Media (studio)</option>
          <option value="bassa">Bassa (essentials)</option>
        </select>
      </label>

      <label className="field">
        <span>Pareti (tutte)</span>
        <select value={wallFinish} onChange={(event) => setDefaultWallFinish(event.target.value as MaterialKey)}>
          {MATERIAL_KEYS.map((key) => (
            <option key={key} value={key}>
              {FINISHES[key].label}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Pavimento</span>
        <select value={floor} onChange={(event) => setFloorFinish(event.target.value as MaterialKey)}>
          {MATERIAL_KEYS.map((key) => (
            <option key={key} value={key}>
              {FINISHES[key].label}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Inquadratura della foto</span>
        <select value={framing} onChange={(event) => setFraming(event.target.value as typeof framing)}>
          <option value="auto">Vista d'insieme (automatica)</option>
          <option value="view">Vista 3D attuale</option>
        </select>
      </label>

      <label className="field">
        <span>Campioni della foto</span>
        <select
          value={samples === null ? 'auto' : String(samples)}
          onChange={(event) => setSamples(event.target.value === 'auto' ? null : Number(event.target.value))}
        >
          <option value="auto">Auto{support?.ok ? ` (${support.samples})` : ''}</option>
          {[64, 128, 256, 512].map((count) => (
            <option key={count} value={count}>
              {count} campioni
            </option>
          ))}
        </select>
      </label>

      <button type="button" className="primary" disabled={!support?.ok || photoBusy || !hasWalls} onClick={openPhoto}>
        {photoBusy ? 'Foto in corso…' : 'Foto realistica (path tracing)'}
      </button>
      <p className="muted small">
        {!hasWalls ? 'Disegna almeno un muro per scattare la foto.' : support ? support.reason : 'Controllo la GPU…'}
      </p>
      <p className="muted small">
        Path tracing progressivo: campioni accumulati finché l'immagine è pulita, poi PNG. Non è ray tracing hardware e non è in tempo reale.
      </p>
    </section>
  )
}

const modelSize = (size: ModelInfo['size']) =>
  `${size.width.toFixed(2).replace('.', ',')} × ${size.depth.toFixed(2).replace('.', ',')} × ${size.height.toFixed(2).replace('.', ',')} m`

/**
 * Libreria: gli 8 arredi parametrici più i modelli importati (.glb/.gltf).
 * I modelli esterni vivono in IndexedDB (un glTF pesa più di quanto localStorage
 * possa tenere) e si aggiungono alla casa alla loro misura reale.
 */
function Library() {
  const addFurniture = useProject((s) => s.addFurniture)
  const addModelFurniture = useProject((s) => s.addModelFurniture)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(async () => {
    try {
      setModels(await listModels())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Libreria dei modelli non leggibile.')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const importFiles = async (list: FileList | null) => {
    const files = [...(list ?? [])]
    if (!files.length) return
    setBusy(true)
    setError(null)
    try {
      // il lettore dei modelli (e i suoi messaggi) sta in un chunk a parte: non serve alla prima schermata
      const { readModelFiles } = await import('../lib/model-import')
      const imported = await readModelFiles(files)
      const saved = await saveModel(imported)
      await refresh()
      addModelFurniture(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import del modello non riuscito.')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const remove = async (id: string) => {
    try {
      await deleteModel(id)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Eliminazione non riuscita.')
    }
  }

  return (
    <section className="block">
      <h3>Libreria</h3>
      <div className="library">
        {CATALOG_KEYS.map((key) => (
          <button key={key} type="button" className="lib-item" onClick={() => addFurniture(key)}>
            <span className="lib-color" style={{ background: CATALOG[key].color }} />
            {CATALOG[key].label}
          </button>
        ))}
      </div>

      <div className="model-block">
        <button type="button" className="lib-item model-add" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? 'Leggo il modello…' : '+ Importa modello .glb / .gltf'}
        </button>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept=".glb,.gltf,.bin,.ktx2,image/png,image/jpeg,image/webp,model/gltf-binary,model/gltf+json,image/ktx2"
          hidden
          onChange={(event) => void importFiles(event.target.files)}
        />
        {error && <p className="error small">{error}</p>}
        <p className="muted small">
          Modelli glTF 2.0 (in metri): misuro l'ingombro reale e lo aggiungo alla casa, dove si sposta e si scala come gli altri mobili. Per un <b>.gltf</b> multiparte seleziona insieme al file il suo <b>.bin</b> e le sue <b>texture</b>. Restano in questo browser e viaggiano dentro il file di progetto.
        </p>
        <button
          type="button"
          className="lib-item model-add"
          aria-expanded={catalogOpen}
          onClick={() => setCatalogOpen((open) => !open)}
        >
          {catalogOpen ? '− Cataloghi online' : '+ Cataloghi online (Poly Haven, CC0)'}
        </button>
        {catalogOpen && (
          <Suspense fallback={<p className="muted small">Apro il catalogo…</p>}>
            <ModelCatalog
              onImported={(saved) => {
                void refresh()
                addModelFurniture(saved)
              }}
            />
          </Suspense>
        )}
        {models.length > 0 && (
          <div className="model-list">
            {models.map((model) => (
              <div key={model.id} className="model-row">
                <button type="button" className="lib-item" onClick={() => addModelFurniture(model)}>
                  <span className="lib-color model-dot" />
                  {model.name}
                </button>
                <span className="muted small">
                  {modelSize(model.size)} · {Math.max(1, Math.round(model.bytes / 1024))} KB
                </span>
                <button
                  type="button"
                  className="ghost tiny"
                  aria-label={`Elimina ${model.name}`}
                  onClick={() => void remove(model.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function WallPanel({ id }: { id: string }) {
  const wall = useProject((s) => s.walls.find((w) => w.id === id))
  // selettore stabile: filtrare dentro lo store creerebbe un array nuovo a ogni
  // lettura e zustand va in loop ("getSnapshot should be cached")
  const allOpenings = useProject((s) => s.openings)
  const openings = allOpenings.filter((o) => o.wallId === id)
  const setWallLength = useProject((s) => s.setWallLength)
  const updateWall = useProject((s) => s.updateWall)
  const setWallFinish = useProject((s) => s.setWallFinish)
  const addOpening = useProject((s) => s.addOpening)
  const updateOpening = useProject((s) => s.updateOpening)
  const deleteOpening = useProject((s) => s.deleteOpening)
  const deleteWall = useProject((s) => s.deleteWall)

  if (!wall) return <p className="muted">Muro non trovato.</p>

  return (
    <section className="block">
      <h3>Muro</h3>
      <Num label="Lunghezza" value={wallLength(wall)} min={0.2} max={30} onChange={(value) => setWallLength(id, value)} />
      <div className="grid-2">
        <Num
          label="Spessore"
          value={wall.thickness}
          min={0.05}
          max={0.6}
          step={0.01}
          onChange={(value) => updateWall(id, { thickness: value })}
        />
        <Num
          label="Altezza"
          value={wall.height}
          min={1.8}
          max={6}
          onChange={(value) => updateWall(id, { height: value })}
        />
      </div>

      <label className="field">
        <span>Materiale</span>
        <select
          value={wall.finish ?? 'auto'}
          onChange={(event) => setWallFinish(id, event.target.value as MaterialKey | 'auto')}
        >
          <option value="auto">Come il resto della casa</option>
          {MATERIAL_KEYS.map((key) => (
            <option key={key} value={key}>
              {FINISHES[key].label}
            </option>
          ))}
        </select>
      </label>

      <div className="row-buttons">
        <button type="button" className="secondary" onClick={() => addOpening(id, 'door')}>
          + Porta
        </button>
        <button type="button" className="secondary" onClick={() => addOpening(id, 'window')}>
          + Finestra
        </button>
      </div>

      {openings.length > 0 && (
        <div className="openings">
          {openings.map((opening) => (
            <div key={opening.id} className="opening">
              <div className="row-between">
                <strong>{opening.type === 'door' ? 'Porta' : 'Finestra'}</strong>
                <button type="button" className="link" onClick={() => deleteOpening(opening.id)}>
                  elimina
                </button>
              </div>
              <div className="grid-2">
                <Num
                  label="Larghezza"
                  value={opening.width}
                  min={0.3}
                  max={4}
                  onChange={(value) => updateOpening(opening.id, { width: value })}
                />
                <Num
                  label="Altezza"
                  value={opening.height}
                  min={0.3}
                  max={3}
                  onChange={(value) => updateOpening(opening.id, { height: value })}
                />
                <Num
                  label="Davanzale"
                  value={opening.sillHeight}
                  min={0}
                  max={2}
                  onChange={(value) => updateOpening(opening.id, { sillHeight: value })}
                />
                <Num
                  label="Posizione"
                  value={opening.positionAlongWall}
                  min={0}
                  max={50}
                  onChange={(value) => updateOpening(opening.id, { positionAlongWall: value })}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      <button type="button" className="danger" onClick={() => deleteWall(id)}>
        Elimina muro
      </button>
    </section>
  )
}

function FurniturePanel({ id }: { id: string }) {
  const item = useProject((s) => s.furniture.find((f) => f.id === id))
  const updateFurniture = useProject((s) => s.updateFurniture)
  const deleteFurniture = useProject((s) => s.deleteFurniture)
  const duplicateFurniture = useProject((s) => s.duplicateFurniture)

  if (!item) return <p className="muted">Mobile non trovato.</p>
  const entry = CATALOG[item.kind as keyof typeof CATALOG]
  const label = entry?.label ?? item.kind
  const degrees = Math.round((item.rotationY * 180) / Math.PI)

  return (
    <section className="block">
      <h3>{label}</h3>
      <div className="grid-3">
        <Num
          label="Larghezza"
          value={item.size.width}
          min={0.2}
          max={5}
          onChange={(value) => updateFurniture(id, { size: { ...item.size, width: value } })}
        />
        <Num
          label="Profondità"
          value={item.size.depth}
          min={0.2}
          max={5}
          onChange={(value) => updateFurniture(id, { size: { ...item.size, depth: value } })}
        />
        <Num
          label="Altezza"
          value={item.size.height}
          min={0.1}
          max={3}
          onChange={(value) => updateFurniture(id, { size: { ...item.size, height: value } })}
        />
      </div>

      <label className="field">
        <span>Rotazione</span>
        <div className="input-row">
          <input
            type="range"
            min={0}
            max={359}
            step={5}
            value={((degrees % 360) + 360) % 360}
            onChange={(event) => updateFurniture(id, { rotationY: (Number(event.target.value) * Math.PI) / 180 })}
          />
          <em>{((degrees % 360) + 360) % 360}°</em>
        </div>
      </label>
      <div className="row-buttons">
        <button
          type="button"
          className="secondary"
          onClick={() => updateFurniture(id, { rotationY: (item.rotationY + Math.PI / 2) % (Math.PI * 2) })}
        >
          Ruota 90°
        </button>
        <button type="button" className="secondary" onClick={() => duplicateFurniture(id)}>
          Duplica
        </button>
      </div>

      <div className="grid-2">
        <Num
          label="X"
          value={item.position.x}
          min={-100}
          max={100}
          onChange={(value) => updateFurniture(id, { position: { ...item.position, x: value } })}
        />
        <Num
          label="Z"
          value={item.position.z}
          min={-100}
          max={100}
          onChange={(value) => updateFurniture(id, { position: { ...item.position, z: value } })}
        />
      </div>

      <p className="muted small">Trascina il mobile nella scena, oppure usa le frecce (Shift = 50 cm). R ruota di 90°.</p>

      <button type="button" className="danger" onClick={() => deleteFurniture(id)}>
        Elimina mobile
      </button>
    </section>
  )
}

export default function Inspector() {
  const selection = useProject((s) => s.selection)

  return (
    <div className="inspector">
      {selection ? (
        selection.kind === 'wall' ? (
          <WallPanel id={selection.id} />
        ) : (
          <FurniturePanel id={selection.id} />
        )
      ) : (
        <Library />
      )}
      <Presentation />
    </div>
  )
}
