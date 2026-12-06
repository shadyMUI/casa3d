import { useEffect, useMemo, useRef, useState } from 'react'
import { saveModel, type ModelInfo } from '../lib/model-library'
import type { CatalogModel, CatalogQuality } from '../lib/polyhaven'

interface Busy {
  id: string
  loaded: number
  total: number
  step: string
}

const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.round(bytes / 1024)} KB`)

const polycount = (n?: number) => (n ? `${Math.round(n / 1000)}k triangoli` : '')

/**
 * Catalogo online dentro la Libreria: si sfoglia, si cerca e si aggiunge un modello
 * CC0 di Poly Haven senza uscire dall'app. Il download (glTF + .bin + texture) e
 * l'import passano dagli stessi moduli dell'import manuale, quindi il modello finisce
 * in IndexedDB e in casa come qualunque altro, alla sua misura reale.
 */
export default function ModelCatalog({ onImported }: { onImported: (model: ModelInfo) => void }) {
  const [list, setList] = useState<CatalogModel[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [quality, setQuality] = useState<CatalogQuality>('1k')
  const [busy, setBusy] = useState<Busy | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  // il catalogo si carica al primo render del pannello (che compare solo quando lo apri)
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setLoading(true)
      setError(null)
      try {
        const { listCatalogModels } = await import('../lib/polyhaven')
        const models = await listCatalogModels()
        if (!cancelled) setList(models)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Catalogo non disponibile.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const add = async (model: CatalogModel) => {
    if (busy) return
    const controller = new AbortController()
    abortRef.current = controller
    setError(null)
    setBusy({ id: model.id, loaded: 0, total: 0, step: 'modello' })
    try {
      const [{ downloadCatalogModel }, { readModelFiles }] = await Promise.all([
        import('../lib/polyhaven'),
        import('../lib/model-import'),
      ])
      const files = await downloadCatalogModel(model, {
        quality,
        signal: controller.signal,
        onProgress: (progress) => setBusy({ id: model.id, ...progress }),
      })
      const imported = await readModelFiles(files)
      const saved = await saveModel(imported)
      onImported(saved)
      setBusy(null)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Modello non scaricato.')
      setBusy(null)
    } finally {
      abortRef.current = null
    }
  }

  const filtered = useMemo(() => {
    if (!list) return []
    const needle = query.trim().toLowerCase()
    if (!needle) return list
    return list.filter((model) =>
      `${model.name} ${model.tags.join(' ')} ${model.categories.join(' ')}`.toLowerCase().includes(needle),
    )
  }, [list, query])

  // le miniature caricano subito (loading="lazy" dentro un pannello chiuso non parte mai),
  // quindi se ne mostrano poche per volta: la ricerca serve a trovare il resto
  const shown = filtered.slice(0, 36)
  const percent = busy && busy.total > 0 ? Math.round((busy.loaded / busy.total) * 100) : 0

  return (
    <div className="catalog">
      <div className="catalog-body">
          <div className="catalog-tools">
            <input
              type="search"
              className="catalog-search"
              placeholder="Cerca: divano, lampada, pianta…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Cerca nel catalogo"
            />
            <select
              className="catalog-quality"
              value={quality}
              onChange={(event) => setQuality(event.target.value as CatalogQuality)}
              aria-label="Qualità delle texture"
            >
              <option value="1k">Texture 1K · leggero</option>
              <option value="2k">Texture 2K · più dettaglio</option>
            </select>
          </div>

          {loading && <p className="muted small">Carico il catalogo…</p>}
          {error && <p className="error small">{error}</p>}
          {busy && (
            <p className="muted small catalog-progress">
              <progress value={busy.loaded} max={busy.total || undefined} />
              Scarico {busy.step} · {percent}% {busy.total ? `di ${kb(busy.total)}` : ''}
            </p>
          )}

          {list && !busy && (
            <p className="muted small">
              {filtered.length} modelli{query ? ` per «${query}»` : ' per interni'}
              {filtered.length > shown.length ? ` · i primi ${shown.length}` : ''}
            </p>
          )}

          <div className="catalog-grid">
            {shown.map((model) => (
              <figure key={model.id} className="catalog-card">
                {model.thumb ? (
                  <img src={model.thumb} alt="" decoding="async" width={512} height={512} />
                ) : (
                  <span className="catalog-thumb-empty" aria-hidden="true" />
                )}
                <figcaption>
                  <b>{model.name}</b>
                  <span className="muted small">{polycount(model.polycount)}</span>
                  <button
                    type="button"
                    className="catalog-add"
                    disabled={Boolean(busy)}
                    onClick={() => void add(model)}
                  >
                    {busy?.id === model.id ? `${percent}%` : 'Aggiungi'}
                  </button>
                </figcaption>
              </figure>
            ))}
          </div>

                  <p className="muted small catalog-credit">
          Modelli <b>CC0</b> di{' '}
          <a href="https://polyhaven.com/models" target="_blank" rel="noreferrer">
            Poly Haven
          </a>
          : gratis anche per uso commerciale, nessuna attribuzione obbligatoria. Il download parte dal sito
          dell'autore e finisce solo in questo browser.
        </p>
      </div>
    </div>
  )
}
