import { extMime, modelRefKey, MAX_MODEL_BYTES } from './model-import'

/**
 * Cataloghi online: Poly Haven (polyhaven.com).
 *
 * Perché questa fonte e non un marketplace: i modelli sono **CC0** (nessuna attribuzione
 * obbligatoria, uso commerciale libero), sono fotogrammetrici — quindi realistici, non
 * low-poly — e l'API pubblica non chiede chiavi e risponde con `Access-Control-Allow-Origin: *`,
 * quindi il browser può scaricarli senza passare da un server nostro.
 *
 * Il download di un modello è un `.gltf` **multiparte**: il file JSON, un `.bin` e le
 * immagini. L'endpoint `/v2/files/<id>` elenca proprio quei file con URL e dimensione,
 * così si può mostrare l'avanzamento prima di importare. I file arrivano poi
 * all'importer che userebbe un `.gltf` scelto a mano (`readModelFiles`).
 */

const API = 'https://api.polyhaven.com'

/** le categorie che servono a una casa: mobili, soprammobili, lampade, piante, elettrodomestici */
export const CATALOG_CATEGORIES = ['furniture', 'decorative', 'lighting', 'plants', 'appliances'] as const

export const CATALOG_CREDIT = {
  name: 'Poly Haven',
  url: 'https://polyhaven.com/models',
  license: 'CC0',
} as const

export type CatalogQuality = '1k' | '2k'

export interface CatalogModel {
  id: string
  name: string
  thumb: string
  categories: string[]
  tags: string[]
  polycount?: number
  /** dimensioni dichiarate dall'autore, in metri */
  dimensions?: [number, number, number]
}

export class CatalogError extends Error {}

interface AssetEntry {
  name?: string
  categories?: string[]
  tags?: string[]
  thumbnail_url?: string
  polycount?: number
  dimensions?: [number, number, number]
  download_count?: number
}

interface FileNode {
  url?: string
  size?: number
  include?: Record<string, { url?: string; size?: number }>
}

const listCache = new Map<string, CatalogModel[]>()

const withThumbSize = (url: string) => url.replace(/width=\d+/, 'width=512').replace(/height=\d+/, 'height=512')

function toModel(id: string, entry: AssetEntry): CatalogModel {
  return {
    id,
    name: entry.name ?? id.replace(/[_-]+/g, ' '),
    thumb: entry.thumbnail_url ? withThumbSize(entry.thumbnail_url) : '',
    categories: entry.categories ?? [],
    tags: entry.tags ?? [],
    ...(typeof entry.polycount === 'number' ? { polycount: entry.polycount } : {}),
    ...(Array.isArray(entry.dimensions) && entry.dimensions.length === 3 ? { dimensions: entry.dimensions } : {}),
  }
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, { signal })
  } catch (error) {
    if (signal?.aborted) throw new CatalogError('Download annullato.')
    throw new CatalogError(
      'Cataloghi non raggiungibili: serve la connessione. Controlla la rete e riprova (il firewall o una VPN possono bloccare polyhaven.com).',
    )
  }
  if (!response.ok) throw new CatalogError(`Il catalogo ha risposto ${response.status}: riprova fra poco.`)
  try {
    return (await response.json()) as T
  } catch {
    throw new CatalogError('Risposta del catalogo illeggibile: riprova.')
  }
}

/**
 * Elenco dei modelli per interni, ordinato per popolarità. Le categorie si chiedono in
 * parallelo (l'API non accetta una lista) e i doppioni — una sedia è in `furniture` e in
 * `seating` — si scartano per id.
 */
export async function listCatalogModels(category: string = '', signal?: AbortSignal): Promise<CatalogModel[]> {
  const wanted = category || CATALOG_CATEGORIES.join(',')
  const cached = listCache.get(wanted)
  if (cached) return cached

  const groups = category ? [category] : [...CATALOG_CATEGORIES]
  const results = await Promise.all(
    groups.map(async (group) => {
      const entries = await fetchJson<Record<string, AssetEntry>>(
        `${API}/assets?t=models&c=${encodeURIComponent(group)}`,
        signal,
      )
      return Object.entries(entries).map(([id, entry]) => toModel(id, entry))
    }),
  )

  const byId = new Map<string, CatalogModel>()
  for (const model of results.flat()) if (!byId.has(model.id)) byId.set(model.id, model)
  const list = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'))
  listCache.set(wanted, list)
  return list
}

interface FilesResponse {
  /** per ogni formato (`gltf`, `blend`, `fbx`…) le varianti di qualità, ognuna col suo file */
  data?: { gltf?: Record<string, { gltf?: FileNode }> } & Record<string, unknown>
}

/** il glTF della qualità richiesta, o la più vicina disponibile */
function pickGltf(data: { gltf?: Record<string, { gltf?: FileNode }> }, quality: CatalogQuality): FileNode {
  const order = quality === '2k' ? ['2k', '1k', '4k'] : ['1k', '2k', '4k', '8k']
  for (const key of order) {
    const node = data.gltf?.[key]?.gltf
    if (node?.url) return node
  }
  throw new CatalogError('Questo modello non ha una versione glTF scaricabile.')
}

/** i riferimenti esterni del .gltf, quando l'API non elenca già i file (include) */
function refsFromGltf(json: unknown): string[] {
  const gltf = json as { buffers?: { uri?: string }[]; images?: { uri?: string }[] }
  const refs: string[] = []
  for (const item of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
    const uri = item?.uri
    if (typeof uri !== 'string' || !uri) continue
    if (uri.startsWith('data:') || /^[a-z][a-z0-9+.-]*:\/\//i.test(uri)) continue
    refs.push(uri)
  }
  return [...new Set(refs)]
}

export interface CatalogProgress {
  loaded: number
  total: number
  step: string
}

const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1).replace('.', ',')

/**
 * Scarica un modello come file, pronti per `readModelFiles`: il `.gltf` e i suoi file
 * (parti e texture) con il percorso che il glTF cita, così l'importer li risolve come
 * se l'utente li avesse selezionati a mano.
 */
export async function downloadCatalogModel(
  model: CatalogModel,
  options: { quality: CatalogQuality; onProgress?: (progress: CatalogProgress) => void; signal?: AbortSignal },
): Promise<File[]> {
  const { quality, onProgress, signal } = options

  const payload = await fetchJson<FilesResponse>(`${API}/v2/files/${encodeURIComponent(model.id)}`, signal)
  const gltfNode = pickGltf(payload.data ?? {}, quality)
  const gltfUrl = gltfNode.url as string

  let response: Response
  try {
    response = await fetch(gltfUrl, { signal })
  } catch {
    if (signal?.aborted) throw new CatalogError('Download annullato.')
    throw new CatalogError('Scaricamento non riuscito: controlla la connessione.')
  }
  if (!response.ok) throw new CatalogError(`Il file del modello ha risposto ${response.status}: riprova.`)
  const gltfBuffer = await response.arrayBuffer()

  let gltfJson: unknown = null
  try {
    gltfJson = JSON.parse(new TextDecoder().decode(gltfBuffer))
  } catch {
    throw new CatalogError('Il catalogo ha restituito un .gltf illeggibile: riprova.')
  }

  // il nome del file porta la qualità (`ArmChair_01_1k.gltf`): nell'app non serve
  const rawName = decodeURIComponent(gltfUrl.split('/').pop() ?? `${model.id}.gltf`)
  const name = rawName.replace(/[_.](?:1k|2k|4k|8k)(?=\.gltf$)/i, '')
  const files: File[] = [new File([gltfBuffer], name, { type: 'model/gltf+json' })]

  // l'API di solito elenca i file con URL e peso (include); se manca, si risolvono
  // i riferimenti sul posto del .gltf, come farebbe un browser
  const include = gltfNode.include ?? null
  const parts: { path: string; url: string; size?: number }[] = include
    ? Object.entries(include)
        .filter(([, node]) => Boolean(node?.url))
        .map(([path, node]) => ({ path, url: node.url as string, size: node.size }))
    : refsFromGltf(gltfJson).map((ref) => ({ path: ref, url: new URL(ref, gltfUrl).toString() }))

  const declared = (gltfNode.size ?? gltfBuffer.byteLength) + parts.reduce((sum, part) => sum + (part.size ?? 0), 0)
  if (declared > MAX_MODEL_BYTES) {
    throw new CatalogError(
      `Questo modello pesa ${mb(declared)} MB a ${quality.toUpperCase()}: oltre il limite di ${mb(MAX_MODEL_BYTES)} MB.`,
    )
  }

  let loaded = gltfBuffer.byteLength
  const total = declared || loaded
  onProgress?.({ loaded, total, step: 'testo del modello' })

  for (const part of parts) {
    if (signal?.aborted) throw new CatalogError('Download annullato.')
    let partResponse: Response
    try {
      partResponse = await fetch(part.url, { signal })
    } catch {
      if (signal?.aborted) throw new CatalogError('Download annullato.')
      throw new CatalogError(`Non riesco a scaricare ${part.path}: controlla la connessione.`)
    }
    if (!partResponse.ok) throw new CatalogError(`Non riesco a scaricare ${part.path} (${partResponse.status}).`)
    const buffer = await partResponse.arrayBuffer()
    loaded += buffer.byteLength
    onProgress?.({ loaded, total, step: part.path.slice(part.path.lastIndexOf('/') + 1) })
    files.push(new File([buffer], modelRefKey(part.path), { type: extMime(part.path) }))
  }

  return files
}
