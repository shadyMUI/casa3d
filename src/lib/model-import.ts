import { measureModelData } from '../scene/model-measure'
import type { ModelPart, ModelSize } from './model-library'
import { normalizeSize } from './model-size'

/**
 * Lettura di un modello esterno e misura del suo ingombro reale.
 *
 * Due formati, la stessa strada:
 * - `.glb`: un file, dentro c'è tutto;
 * - `.gltf`: un JSON che cita un `.bin` e delle immagini con percorsi relativi
 *   (`scene.bin`, `textures/legno.jpg`). Chi scarica un modello dal web trova quasi
 *   sempre questa forma: qui i file selezionati insieme al `.gltf` vengono risolti per
 *   nome, quindi non serve convertirli a mano in `.glb`.
 *
 * glTF è in metri per specifica, ma i file in giro arrivano anche in centimetri o con
 * un fattore di scala sbagliato: la misura (bounding box) la fa il viewer, che ha già
 * three; qui si leggono i byte.
 */

export const MAX_MODEL_BYTES = 25 * 1024 * 1024
/** estensioni che compongono un modello multiparte, oltre al .gltf stesso */
const ENTRY = /\.(glb|gltf)$/i

export class ModelImportError extends Error {}

export interface ImportedModel {
  name: string
  mime: string
  data: ArrayBuffer
  /** .bin e texture del .gltf, con il percorso che il file cita */
  parts?: ModelPart[]
  size: ModelSize
}

const MIME_BY_EXT: Record<string, string> = {
  bin: 'application/octet-stream',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ktx2: 'image/ktx2',
  basis: 'image/basis',
  gif: 'image/gif',
  avif: 'image/avif',
}

export function extMime(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/** chiave di confronto per un riferimento: minuscola, senza `./`, senza query */
export function modelRefKey(ref: string): string {
  let path = ref.split('?')[0].split('#')[0]
  try {
    path = decodeURIComponent(path)
  } catch {
    // riferimento non codificato: si usa così com'è
  }
  return path.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()
}

export function modelRefName(ref: string): string {
  const key = modelRefKey(ref)
  return key.slice(key.lastIndexOf('/') + 1)
}

export function modelLabel(fileName: string): string {
  return fileName.replace(/\.(glb|gltf)$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 60) || 'Modello'
}

interface GltfJson {
  buffers?: { uri?: string }[]
  images?: { uri?: string }[]
  extensionsRequired?: string[]
  extensionsUsed?: string[]
}

/** il JSON dentro un .glb (chunk 0), senza scompattare nulla */
function glbJson(data: ArrayBuffer): GltfJson | null {
  if (data.byteLength < 20) return null
  const view = new DataView(data)
  if (view.getUint32(0, true) !== 0x46546c67) return null
  if (view.getUint32(16, true) !== 0x4e4f534a) return null
  const length = view.getUint32(12, true)
  try {
    return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, Math.min(length, data.byteLength - 20))))
  } catch {
    return null
  }
}

/** riferimenti esterni dal .gltf: tutto tranne data URI e URL assoluti */
function externalRefs(gltf: GltfJson): string[] {
  const refs: string[] = []
  for (const item of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
    const uri = item?.uri
    if (typeof uri !== 'string' || !uri) continue
    if (uri.startsWith('data:') || /^[a-z][a-z0-9+.-]*:\/\//i.test(uri)) continue
    refs.push(uri)
  }
  return [...new Set(refs)]
}

/**
 * Importa un modello da una selezione di file: un `.glb` da solo, oppure un `.gltf`
 * con il suo `.bin` e le sue immagini. I riferimenti relativi del `.gltf` vengono
 * risolti sui file forniti (per percorso, poi per nome), non scaricati da nessuna parte.
 */
export async function readModelFiles(files: File[]): Promise<ImportedModel> {
  const entries = files.filter((file) => ENTRY.test(file.name))
  if (!entries.length) {
    throw new ModelImportError('Serve un file .glb o .gltf: selezionalo insieme al suo .bin e alle sue texture.')
  }
  if (entries.length > 1) {
    throw new ModelImportError("Nella selezione c'è più di un .glb/.gltf: importa un modello alla volta.")
  }

  const entry = entries[0]
  const binary = /\.glb$/i.test(entry.name)
  const total = files.reduce((sum, file) => sum + file.size, 0)
  if (total > MAX_MODEL_BYTES) {
    throw new ModelImportError('Modello troppo grande (oltre 25 MB, contando .gltf, .bin e texture).')
  }

  const data = await entry.arrayBuffer()
  let gltf: GltfJson | null = null
  if (binary) {
    gltf = glbJson(data)
  } else {
    try {
      gltf = JSON.parse(new TextDecoder().decode(data)) as GltfJson
    } catch {
      throw new ModelImportError('Il file .gltf non è un JSON valido: forse è un .glb rinominato.')
    }
  }

  const parts: ModelPart[] = []
  if (!binary && gltf) {
    const byKey = new Map<string, File>()
    for (const file of files) {
      if (file === entry) continue
      byKey.set(modelRefKey(file.name), file)
      const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath
      if (relative) byKey.set(modelRefKey(relative), file)
    }
    const missing: string[] = []
    for (const ref of externalRefs(gltf)) {
      const file = byKey.get(modelRefKey(ref)) ?? byKey.get(modelRefName(ref))
      if (!file) {
        missing.push(ref)
        continue
      }
      parts.push({ path: modelRefKey(ref), mime: extMime(file.name), data: await file.arrayBuffer() })
    }
    if (missing.length) {
      const list = missing.slice(0, 3).join(', ')
      throw new ModelImportError(
        `Manca${missing.length === 1 ? ' il file' : 'no i file'} ${list}${missing.length > 3 ? ` e altri ${missing.length - 3}` : ''} citat${missing.length === 1 ? 'o' : 'i'} dal .gltf. Seleziona il .gltf insieme al suo .bin e alle sue texture.`,
      )
    }
  }

  let measured: { size: ModelSize; unitScale: number } | null = null
  try {
    measured = await measureModelData(data, parts.length ? parts : undefined)
  } catch (error) {
    if (error instanceof ModelImportError) throw error
    throw new ModelImportError('Il file non è un glTF valido o usa estensioni non supportate.')
  }

  // senza viewer (misura non disponibile) si parte da un cubo di 1 m, corretto al primo disegno
  const size = measured ? normalizeSize(measured.size) : { width: 1, depth: 1, height: 1 }
  return {
    name: modelLabel(entry.name),
    mime: binary ? 'model/gltf-binary' : 'model/gltf+json',
    data,
    ...(parts.length ? { parts } : {}),
    size,
  }
}

/** comodità per un singolo file (`.glb`, o `.gltf` con buffer incorporati) */
export function readModelFile(file: File): Promise<ImportedModel> {
  return readModelFiles([file])
}
