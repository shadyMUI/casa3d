import type { FurnitureItem, Opening, PlanDocument, Vec2, Wall } from '../shared/plan-model'
import type { ModelPart } from './model-library'
import type { DocumentState } from '../state/project'
import { emptySnapshot, type Finishes, type Heights } from './storage'
import { planBounds, wallLength } from './geometry'
import { FINISHES, type MaterialKey } from '../scene/materials'
import { getModel, saveModel } from './model-library'
import { normalizeSize } from './model-size'
import { measureModelData } from '../scene/model-measure'

/**
 * File di progetto `.json`: un `PlanDocument` standard (ARCHITETTURA D5) più le
 * impostazioni dell'app in `casa3d`. La foto della pianta non viaggia nel file:
 * è pesante e resta nel browser; i muri sono già in metri.
 */
export interface ProjectFile extends PlanDocument {
  casa3d: {
    app: 'planimetria3d'
    name: string
    heights: Heights
    finishes: Finishes
    pxPerMeter: number
    /** modelli 3D importati e citati dagli arredi, in base64: il file resta autonomo */
    models?: ProjectModelPayload[]
  }
}

export interface ProjectModelPayload {
  id: string
  name: string
  mime: string
  data: string
  /** .bin e texture di un .gltf multiparte, con il percorso citato dal file */
  parts?: { path: string; mime: string; data: string }[]
}

/** oltre questo l'export rinuncia ai modelli (meglio un .json leggero che uno da 100 MB) */
const MAX_EXPORT_MODELS_BYTES = 20 * 1024 * 1024

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function fromBase64(value: string): ArrayBuffer {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export function buildProjectFile(name: string, doc: DocumentState): ProjectFile {
  const bounds = planBounds(doc.walls, null, doc.pxPerMeter)
  return {
    schemaVersion: 1,
    units: 'meters',
    coordinateSystem: { up: 'y', groundPlane: 'xz', rotation: 'radians' },
    meta: { provider: 'manual', createdAt: new Date().toISOString(), revision: 1 },
    scale: { source: 'set_by_hand', confidence: null },
    levels: [{ id: 'p0', name: 'Piano terra', elevation: 0, height: doc.heights.wallHeight }],
    walls: doc.walls,
    openings: doc.openings,
    rooms: [],
    furniture: doc.furniture,
    dimensions: [],
    bounds: { width: bounds.width, depth: bounds.depth },
    casa3d: { app: 'planimetria3d', name, heights: doc.heights, finishes: doc.finishes, pxPerMeter: doc.pxPerMeter },
  }
}

/**
 * Esporta il progetto. I modelli 3D importati che gli arredi usano vengono
 * incorporati in base64, così il file si apre intero su un altro computer.
 * Oltre 20 MB di modelli si esporta senza: il chiamante lo dice all'utente.
 */
export async function downloadProjectFile(
  name: string,
  doc: DocumentState,
): Promise<{ models: number; skipped: number }> {
  const file = buildProjectFile(name, doc)
  const ids = [...new Set(doc.furniture.map((item) => item.model?.id).filter((id): id is string => !!id))]
  const models: ProjectModelPayload[] = []
  let total = 0
  let skipped = 0
  for (const id of ids) {
    try {
      const stored = await getModel(id)
      const parts = stored?.parts ?? []
      const size = (stored?.data.byteLength ?? 0) + parts.reduce((sum, part) => sum + part.data.byteLength, 0)
      if (!stored || total + size > MAX_EXPORT_MODELS_BYTES) {
        skipped += 1
        continue
      }
      total += size
      models.push({
        id,
        name: stored.name,
        mime: stored.mime,
        data: toBase64(stored.data),
        ...(parts.length
          ? { parts: parts.map((part) => ({ path: part.path, mime: part.mime, data: toBase64(part.data) })) }
          : {}),
      })
    } catch {
      skipped += 1
    }
  }
  if (models.length) file.casa3d.models = models

  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${fileSlug(name)}.json`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  return { models: models.length, skipped }
}

/** rimette nella libreria locale i modelli arrivati da un file di progetto */
export async function restoreProjectModels(models: ProjectModelPayload[]): Promise<number> {
  let restored = 0
  for (const model of models) {
    if (!model || typeof model.data !== 'string' || model.data.length > 34_000_000) continue
    if (model.mime !== 'model/gltf-binary' && model.mime !== 'model/gltf+json') continue
    try {
      const data = fromBase64(model.data)
      // .bin e texture del .gltf multiparte, se il file di progetto li porta con sé
      const parts = (Array.isArray(model.parts) ? model.parts : [])
        .filter(
          (part) =>
            part &&
            typeof part.path === 'string' &&
            typeof part.mime === 'string' &&
            typeof part.data === 'string' &&
            part.data.length > 0 &&
            part.data.length <= 34_000_000,
        )
        .map((part) => ({ path: part.path.slice(0, 200), mime: part.mime.slice(0, 60), data: fromBase64(part.data) }))
      // la misura vera si ricava dal file, così la libreria mostra l'ingombro giusto
      let size = { width: 1, depth: 1, height: 1 }
      try {
        const measured = await measureModelData(data, parts.length ? parts : undefined)
        if (measured) size = normalizeSize(measured.size)
      } catch {
        // modello senza geometria misurabile: resta il cubo di 1 m
      }
      await saveModel({
        id: model.id.slice(0, 64),
        name: typeof model.name === 'string' ? model.name : 'Modello',
        mime: model.mime,
        data,
        ...(parts.length ? { parts } : {}),
        size,
      })
      restored += 1
    } catch {
      // un modello illeggibile non deve far fallire l'import del progetto
    }
  }
  return restored
}

/** Nome di file sicuro su ogni sistema: "Casa al mare (2)" → "casa-al-mare-2". */
export function fileSlug(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug || 'casa-3d'
}

// --- import: il file arriva da fuori, ogni campo si controlla -------------------

const num = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

const str = (value: unknown, fallback: string): string => (typeof value === 'string' && value ? value.slice(0, 120) : fallback)

const vec = (value: unknown): Vec2 | null => {
  const v = value as Partial<Vec2> | null
  if (!v || typeof v.x !== 'number' || typeof v.z !== 'number' || !Number.isFinite(v.x) || !Number.isFinite(v.z)) return null
  return { x: num(v.x, -1000, 1000, 0), z: num(v.z, -1000, 1000, 0) }
}

const finish = (value: unknown): MaterialKey | undefined =>
  typeof value === 'string' && value in FINISHES ? (value as MaterialKey) : undefined

export class ProjectFileError extends Error {}

export function parseProjectFile(text: string): DocumentState & { name: string; models: ProjectModelPayload[] } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ProjectFileError('Il file non è un JSON valido.')
  }
  const data = raw as Partial<ProjectFile>
  if (!data || data.units !== 'meters' || !Array.isArray(data.walls)) {
    throw new ProjectFileError('Il file non è un progetto Casa 3D (manca la lista dei muri in metri).')
  }

  const defaults = emptySnapshot()
  const app = (data.casa3d ?? {}) as Partial<ProjectFile['casa3d']>
  const h = (app.heights ?? {}) as Partial<Heights>
  const heights: Heights = {
    wallHeight: num(h.wallHeight, 1.8, 6, defaults.heights.wallHeight),
    doorHeight: num(h.doorHeight, 1.5, 3, defaults.heights.doorHeight),
    windowSill: num(h.windowSill, 0, 2, defaults.heights.windowSill),
    windowHeight: num(h.windowHeight, 0.3, 3, defaults.heights.windowHeight),
  }
  const f = (app.finishes ?? {}) as Partial<Finishes>
  const finishes: Finishes = {
    wall: finish(f.wall) ?? defaults.finishes.wall,
    floor: finish(f.floor) ?? defaults.finishes.floor,
  }

  const seen = new Set<string>()
  const id = (value: unknown): string => {
    let next = typeof value === 'string' && value && !seen.has(value) ? value.slice(0, 64) : crypto.randomUUID()
    if (seen.has(next)) next = crypto.randomUUID()
    seen.add(next)
    return next
  }

  const walls: Wall[] = []
  for (const item of data.walls as unknown[]) {
    const w = item as Partial<Wall>
    const start = vec(w?.start)
    const end = vec(w?.end)
    if (!start || !end) continue
    const wall: Wall = {
      id: id(w.id),
      levelId: 'p0',
      start,
      end,
      thickness: num(w.thickness, 0.05, 0.6, 0.1),
      height: num(w.height, 1.8, 6, heights.wallHeight),
      kind: w.kind === 'external' || w.kind === 'railing' ? w.kind : 'partition',
      finish: finish(w.finish),
      meta: { source: 'human' },
    }
    if (wallLength(wall) >= 0.05) walls.push(wall)
  }
  if (!walls.length) throw new ProjectFileError('Nel file non c\'è nessun muro valido.')

  const wallById = new Map(walls.map((w) => [w.id, w]))
  const openings: Opening[] = []
  for (const item of Array.isArray(data.openings) ? (data.openings as unknown[]) : []) {
    const o = item as Partial<Opening>
    const wall = typeof o?.wallId === 'string' ? wallById.get(o.wallId) : undefined
    if (!wall) continue
    const type = o.type === 'door' || o.type === 'window' || o.type === 'passage' ? o.type : 'door'
    const length = wallLength(wall)
    const width = num(o.width, 0.3, Math.max(0.3, length), 0.8)
    openings.push({
      id: id(o.id),
      wallId: wall.id,
      type,
      positionAlongWall: num(o.positionAlongWall, width / 2, Math.max(width / 2, length - width / 2), length / 2),
      width,
      height: num(o.height, 0.3, 3, type === 'window' ? heights.windowHeight : heights.doorHeight),
      sillHeight: num(o.sillHeight, 0, 2, type === 'window' ? heights.windowSill : 0),
      meta: { source: 'human' },
    })
  }

  const furniture: FurnitureItem[] = []
  for (const item of Array.isArray(data.furniture) ? (data.furniture as unknown[]) : []) {
    const it = item as Partial<FurnitureItem>
    const position = vec(it?.position)
    if (!position || typeof it.kind !== 'string') continue
    const size = (it.size ?? {}) as Partial<FurnitureItem['size']>
    const raw = it.model as { id?: unknown; name?: unknown } | undefined
    const model =
      raw && typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= 64
        ? { id: raw.id, name: typeof raw.name === 'string' ? raw.name.slice(0, 60) : 'Modello' }
        : undefined
    furniture.push({
      id: id(it.id),
      kind: it.kind.slice(0, 40),
      ...(model ? { model } : {}),
      position,
      elevation: num(it.elevation, 0, 5, 0),
      rotationY: num(it.rotationY, -100, 100, 0),
      size: { width: num(size.width, 0.1, 10, 1), depth: num(size.depth, 0.1, 10, 1), height: num(size.height, 0.05, 5, 1) },
      meta: { source: 'catalog' },
    })
  }

  const models: ProjectModelPayload[] = []
  for (const entry of Array.isArray(app.models) ? (app.models as unknown[]) : []) {
    const m = entry as Partial<ProjectModelPayload>
    if (!m || typeof m.id !== 'string' || typeof m.data !== 'string' || !m.data) continue
    if (m.mime !== 'model/gltf-binary' && m.mime !== 'model/gltf+json') continue
    if (m.data.length > 34_000_000) continue
    const parts = (Array.isArray(m.parts) ? m.parts : [])
      .filter(
        (part): part is { path: string; mime: string; data: string } =>
          !!part &&
          typeof part.path === 'string' &&
          typeof part.mime === 'string' &&
          typeof part.data === 'string' &&
          part.data.length > 0 &&
          part.data.length <= 34_000_000,
      )
      .map((part) => ({ path: part.path.slice(0, 200), mime: part.mime.slice(0, 60), data: part.data }))
    models.push({
      id: m.id.slice(0, 64),
      name: str(m.name, 'Modello'),
      mime: m.mime,
      data: m.data,
      ...(parts.length ? { parts } : {}),
    })
  }

  return {
    name: str(app.name, 'Casa importata'),
    walls,
    openings,
    furniture,
    heights,
    finishes,
    pxPerMeter: num(app.pxPerMeter, 1, 100000, defaults.pxPerMeter),
    models,
  }
}
