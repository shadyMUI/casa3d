import type { FurnitureItem, Opening, ScaleSource, Vec2, Wall } from '../shared/plan-model'
import type { PlanReading, RoomKind } from '../shared/plan-reading'
import type { DocumentState } from '../state/project'
import type { Finishes, Heights } from './storage'
import { CATALOG, type CatalogKey } from './catalog'
import { wallLength } from './geometry'

/**
 * Lettura AI → documento pulito in metri.
 *
 * Un modello di visione legge bene "cosa" c'è, male "dove" al centimetro: le
 * coordinate sono approssimate, i muri storti di qualche grado, gli angoli non si
 * chiudono, soprattutto nei disegni a mano. Qui si corregge in modo deterministico:
 *
 * 1. raddrizza: quasi orizzontale → orizzontale, quasi verticale → verticale
 * 2. allinea: muri sulla stessa linea (stessa facciata) prendono la stessa quota
 * 3. salda: gli estremi vicini a un muro perpendicolare ci si attaccano (L e T)
 * 4. unisce i tratti collineari spezzati (anche attraverso porte e finestre)
 * 5. scala: dalle quote scritte, se no dalle porte (80 cm), se no una stima
 * 6. aggancia ogni apertura al muro che la ospita
 * 7. arredi letti dal disegno + proposte per le stanze vuote (facoltative)
 *
 * Le coordinate finali coincidono con la foto sotto (stessa convenzione del viewer:
 * immagine centrata nell'origine, 1 m = pxPerMeter pixel), così la bozza si
 * sovrappone al disegno e si controlla a colpo d'occhio.
 */

interface P {
  x: number
  y: number
}

interface Seg {
  a: P
  b: P
  orient: 'h' | 'v' | 'd'
  exterior: boolean
  confidence: number
}

export interface CleanupOptions {
  image: { width: number; height: number }
  heights: Heights
  finishes: Finishes
  /** arredi tipici nelle stanze riconosciute ma senza mobili disegnati */
  proposeFurniture: boolean
}

export interface CleanupReport {
  imageKind: PlanReading['imageKind']
  scale: { source: ScaleSource; confidence: number; pxPerMeter: number; detail: string }
  walls: number
  openings: number
  furnitureRead: number
  furnitureProposed: number
  rooms: Array<{ label: string; kind: RoomKind; declaredArea: number | null }>
  /** elementi con confidenza < 0,6: da controllare */
  uncertain: number
  dropped: { walls: number; openings: number; furniture: number }
  notes: string
  warnings: string[]
}

export class CleanupError extends Error {}

export const LOW_CONFIDENCE = 0.6

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const clamp01 = (value: number) => clamp(Number.isFinite(value) ? value : 0.5, 0, 1)
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const segLength = (s: { a: P; b: P }) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)

function distanceToSeg(p: P, a: P, b: P): { d: number; t: number } {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1) : 0
  return { d: Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)), t }
}

/** raggruppa valori vicini (tolleranza tol) e restituisce, per ognuno, la media pesata del suo gruppo */
function clusterValues(values: Array<{ v: number; w: number }>, tol: number): number[] {
  const order = values.map((_, i) => i).sort((i, j) => values[i].v - values[j].v)
  const result = new Array<number>(values.length)
  let group: number[] = []
  const flush = () => {
    if (!group.length) return
    const weight = group.reduce((sum, i) => sum + values[i].w, 0) || 1
    const mean = group.reduce((sum, i) => sum + values[i].v * values[i].w, 0) / weight
    for (const i of group) result[i] = mean
    group = []
  }
  for (const i of order) {
    if (group.length && values[i].v - values[group[group.length - 1]].v > tol) flush()
    group.push(i)
  }
  flush()
  return result
}

// ---------------------------------------------------------------------------

export function cleanupReading(
  reading: PlanReading,
  options: CleanupOptions,
): { doc: DocumentState; report: CleanupReport } {
  const W = Math.max(1, options.image.width)
  const H = Math.max(1, options.image.height)
  const span = Math.max(W, H)
  const toPx = (x: number, y: number): P => ({ x: (clamp(x, 0, 1000) / 1000) * W, y: (clamp(y, 0, 1000) / 1000) * H })
  const warnings: string[] = []
  const dropped = { walls: 0, openings: 0, furniture: 0 }

  // --- 1. muri in pixel, raddrizzati ------------------------------------------
  const minLen = 0.012 * span
  let segs: Seg[] = []
  for (const w of reading.walls) {
    const a = toPx(w.x1, w.y1)
    const b = toPx(w.x2, w.y2)
    if (Math.hypot(b.x - a.x, b.y - a.y) < minLen) {
      dropped.walls += 1
      continue
    }
    const angle = ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 180) % 180
    let orient: Seg['orient'] = 'd'
    if (angle < 10 || angle > 170) {
      orient = 'h'
      const y = (a.y + b.y) / 2
      a.y = y
      b.y = y
    } else if (Math.abs(angle - 90) < 10) {
      orient = 'v'
      const x = (a.x + b.x) / 2
      a.x = x
      b.x = x
    }
    // estremi ordinati: sinistra→destra, alto→basso
    const [p, q] = orient === 'v' ? (a.y <= b.y ? [a, b] : [b, a]) : a.x <= b.x ? [a, b] : [b, a]
    segs.push({ a: p, b: q, orient, exterior: w.exterior, confidence: clamp01(w.confidence) })
  }

  // --- 2. allineamento delle linee -----------------------------------------
  const alignTol = 0.012 * span
  const align = (orient: 'h' | 'v') => {
    const list = segs.filter((s) => s.orient === orient)
    const key = (s: Seg) => (orient === 'h' ? s.a.y : s.a.x)
    const means = clusterValues(list.map((s) => ({ v: key(s), w: segLength(s) })), alignTol)
    list.forEach((s, i) => {
      if (orient === 'h') s.a.y = s.b.y = means[i]
      else s.a.x = s.b.x = means[i]
    })
  }
  align('h')
  align('v')

  // --- 3. saldature a L e a T ------------------------------------------------
  const joinTol = 0.035 * span
  for (let pass = 0; pass < 2; pass += 1) {
    for (const s of segs) {
      if (s.orient === 'd') continue
      for (const end of ['a', 'b'] as const) {
        const e = s[end]
        let best: { seg: Seg; d: number } | null = null
        for (const o of segs) {
          if (o === s || o.orient === s.orient || o.orient === 'd') continue
          if (s.orient === 'h') {
            // estremo di un orizzontale → linea x di un verticale che copre la sua y
            const d = Math.abs(o.a.x - e.x)
            if (d <= joinTol && e.y >= o.a.y - joinTol && e.y <= o.b.y + joinTol && (!best || d < best.d)) best = { seg: o, d }
          } else {
            const d = Math.abs(o.a.y - e.y)
            if (d <= joinTol && e.x >= o.a.x - joinTol && e.x <= o.b.x + joinTol && (!best || d < best.d)) best = { seg: o, d }
          }
        }
        if (!best) continue
        if (s.orient === 'h') {
          e.x = best.seg.a.x
          // il verticale, se finiva poco prima o poco dopo, arriva a questa linea
          if (Math.abs(best.seg.a.y - e.y) <= joinTol) best.seg.a.y = e.y
          else if (Math.abs(best.seg.b.y - e.y) <= joinTol) best.seg.b.y = e.y
        } else {
          e.y = best.seg.a.y
          if (Math.abs(best.seg.a.x - e.x) <= joinTol) best.seg.a.x = e.x
          else if (Math.abs(best.seg.b.x - e.x) <= joinTol) best.seg.b.x = e.x
        }
      }
    }
  }
  // gli obliqui si saldano al vertice più vicino
  const vertices = segs.filter((s) => s.orient !== 'd').flatMap((s) => [s.a, s.b])
  for (const s of segs.filter((seg) => seg.orient === 'd')) {
    for (const end of ['a', 'b'] as const) {
      let best: P | null = null
      let bestD = joinTol
      for (const v of vertices) {
        const d = Math.hypot(v.x - s[end].x, v.y - s[end].y)
        if (d <= bestD) {
          best = v
          bestD = d
        }
      }
      if (best) s[end] = { ...best }
    }
  }

  // --- aperture in pixel (servono anche per unire i muri spezzati) ----------
  const openingsPx = reading.openings.map((o) => {
    const a = toPx(o.x1, o.y1)
    const b = toPx(o.x2, o.y2)
    return { type: o.type, a, b, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, confidence: clamp01(o.confidence) }
  })

  // --- 4. unione dei tratti collineari --------------------------------------
  const merged: Seg[] = []
  for (const orient of ['h', 'v'] as const) {
    const lines = new Map<number, Seg[]>()
    for (const s of segs.filter((seg) => seg.orient === orient)) {
      const key = Math.round(orient === 'h' ? s.a.y : s.a.x)
      lines.set(key, [...(lines.get(key) ?? []), s])
    }
    for (const list of lines.values()) {
      const along = (p: P) => (orient === 'h' ? p.x : p.y)
      list.sort((s, t) => along(s.a) - along(t.a))
      let current = { ...list[0], a: { ...list[0].a }, b: { ...list[0].b } }
      for (const next of list.slice(1)) {
        const gapFrom = along(current.b)
        const gapTo = along(next.a)
        const line = orient === 'h' ? current.a.y : current.a.x
        // un'apertura nel varco vuol dire che il muro continua attraverso
        const openingInGap = openingsPx.some((o) => {
          const pos = along(o.mid)
          const off = Math.abs((orient === 'h' ? o.mid.y : o.mid.x) - line)
          return off <= joinTol && pos >= gapFrom - joinTol && pos <= gapTo + joinTol
        })
        if (gapTo - gapFrom <= joinTol * 0.5 || openingInGap) {
          if (along(next.b) > along(current.b)) current.b = { ...next.b }
          current.exterior = current.exterior || next.exterior
          current.confidence = Math.max(current.confidence, next.confidence)
        } else {
          merged.push(current)
          current = { ...next, a: { ...next.a }, b: { ...next.b } }
        }
      }
      merged.push(current)
    }
  }
  segs = [...merged, ...segs.filter((s) => s.orient === 'd')].filter((s) => {
    if (segLength(s) >= minLen) return true
    dropped.walls += 1
    return false
  })
  if (!segs.length) throw new CleanupError('Non ho riconosciuto nessun muro in questa immagine.')

  // --- 5. scala ---------------------------------------------------------------
  const extentPx = (() => {
    const xs = segs.flatMap((s) => [s.a.x, s.b.x])
    const ys = segs.flatMap((s) => [s.a.y, s.b.y])
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  })()
  const plausible = (ppm: number) => {
    const meters = extentPx / ppm
    return meters >= 2.5 && meters <= 60
  }

  let scale: CleanupReport['scale'] | null = null
  const dimensionScales = reading.dimensions
    .map((d) => {
      const pxLen = segLength({ a: toPx(d.x1, d.y1), b: toPx(d.x2, d.y2) })
      return d.meters >= 0.3 && d.meters <= 60 && pxLen >= 0.03 * span ? pxLen / d.meters : NaN
    })
    .filter((v) => Number.isFinite(v))
  if (dimensionScales.length) {
    const m = median(dimensionScales)
    const agreeing = dimensionScales.filter((v) => Math.abs(v - m) / m <= 0.15).length
    if (plausible(m)) {
      // una quota sola determina la scala esattamente: il rischio è solo che il modello
      // abbia letto male gli estremi, non che le misure non concordino tra loro
      const single = dimensionScales.length === 1
      const consistent = single || agreeing / dimensionScales.length >= 0.6
      scale = {
        source: 'written_sizes',
        confidence: single ? 0.8 : consistent ? 0.85 : 0.55,
        pxPerMeter: m,
        detail: single
          ? 'da una quota scritta sulla pianta'
          : `dalle quote scritte (${agreeing} su ${dimensionScales.length} concordano)`,
      }
    } else {
      warnings.push('Le quote lette danno una casa di dimensioni impossibili: le ho ignorate.')
    }
  }
  if (!scale) {
    const doors = openingsPx.filter((o) => o.type === 'door').map((o) => segLength(o))
    if (doors.length) {
      const m = median(doors) / 0.8
      if (plausible(m)) {
        scale = {
          source: 'doors',
          confidence: doors.length >= 3 ? 0.5 : 0.35,
          pxPerMeter: m,
          detail: `dalla larghezza delle porte (${doors.length}, considerate da 80 cm)`,
        }
      }
    }
  }
  if (!scale) {
    scale = {
      source: 'ai_estimate',
      confidence: 0.15,
      pxPerMeter: extentPx / 10,
      detail: 'stimata: casa larga circa 10 m (non c\'erano quote né porte leggibili)',
    }
  }
  if (scale.source !== 'written_sizes' || scale.confidence < 0.8) {
    warnings.push(`Scala ${scale.detail}: verificala nel passo Scala con una misura che conosci.`)
  }
  const ppm = scale.pxPerMeter
  const toM = (p: P): Vec2 => ({ x: (p.x - W / 2) / ppm, z: (p.y - H / 2) / ppm })

  // --- muri in metri ----------------------------------------------------------
  const walls: Wall[] = segs.map((s) => ({
    id: crypto.randomUUID(),
    levelId: 'p0',
    start: toM(s.a),
    end: toM(s.b),
    thickness: s.exterior ? 0.3 : 0.1,
    height: options.heights.wallHeight,
    kind: s.exterior ? 'external' : 'partition',
    meta: { source: 'ai', confidence: Math.round(s.confidence * 100) / 100 },
  }))

  // --- 6. aperture sui muri ---------------------------------------------------
  const openings: Opening[] = []
  const attachTol = Math.max(0.045 * span, 0.6 * ppm)
  for (const o of openingsPx) {
    let best: { index: number; d: number } | null = null
    segs.forEach((s, index) => {
      const { d } = distanceToSeg(o.mid, s.a, s.b)
      if (d <= attachTol && (!best || d < best.d)) best = { index, d }
    })
    if (!best) {
      dropped.openings += 1
      continue
    }
    const { index } = best as { index: number; d: number }
    const s = segs[index]
    const wall = walls[index]
    const length = wallLength(wall)
    const tA = distanceToSeg(o.a, s.a, s.b).t * length
    const tB = distanceToSeg(o.b, s.a, s.b).t * length
    const defaults = { door: 0.8, window: 1.2, passage: 0.9 }
    let width = Math.abs(tB - tA)
    if (width < 0.4 || width > 3.5) width = defaults[o.type]
    width = Math.min(width, Math.max(0.3, length - 0.1))
    const half = width / 2
    const window = o.type === 'window'
    openings.push({
      id: crypto.randomUUID(),
      wallId: wall.id,
      type: o.type,
      positionAlongWall: clamp((tA + tB) / 2, half, Math.max(half, length - half)),
      width: Math.round(width * 100) / 100,
      height: window ? options.heights.windowHeight : options.heights.doorHeight,
      sillHeight: window ? options.heights.windowSill : 0,
      meta: { source: 'ai', confidence: Math.round(o.confidence * 100) / 100 },
    })
  }
  // due aperture sovrapposte sullo stesso muro: resta la più sicura
  const keptOpenings = openings
    .sort((a, b) => (b.meta?.confidence ?? 0) - (a.meta?.confidence ?? 0))
    .filter((o, i, list) => {
      const clash = list.slice(0, i).some(
        (k) => k.wallId === o.wallId && Math.abs(k.positionAlongWall - o.positionAlongWall) < (k.width + o.width) / 2,
      )
      if (clash) dropped.openings += 1
      return !clash
    })

  // --- 7. arredi -------------------------------------------------------------
  const furniture: FurnitureItem[] = []
  for (const f of reading.furniture) {
    if (f.kind === 'altro' || !(f.kind in CATALOG)) {
      dropped.furniture += 1
      continue
    }
    const entry = CATALOG[f.kind as CatalogKey]
    const a = toM(toPx(f.x1, f.y1))
    const b = toM(toPx(f.x2, f.y2))
    const quarter = (((Math.round(f.rotationDeg / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3
    const boxW = Math.abs(b.x - a.x)
    const boxD = Math.abs(b.z - a.z)
    const [w, d] = quarter % 2 ? [boxD, boxW] : [boxW, boxD]
    const fits = (measured: number, nominal: number) => measured >= nominal * 0.5 && measured <= nominal * 2
    const round = (v: number) => Math.round(v * 20) / 20
    furniture.push({
      id: crypto.randomUUID(),
      kind: f.kind,
      position: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 },
      elevation: 0,
      // nell'immagine "0" = fronte verso il basso (+z), poi in senso orario:
      // in three il fronte (+z locale) ruotato di θ punta a (sin θ, cos θ)
      rotationY: ((((-quarter * Math.PI) / 2) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI),
      size: {
        width: fits(w, entry.size.width) ? round(w) : entry.size.width,
        depth: fits(d, entry.size.depth) ? round(d) : entry.size.depth,
        height: entry.size.height,
      },
      meta: { source: 'ai' },
    })
  }
  const furnitureRead = furniture.length

  const rooms = reading.rooms.map((r) => ({ ...r, point: toM(toPx(r.x, r.y)) }))
  let furnitureProposed = 0
  if (options.proposeFurniture) {
    for (const room of rooms) {
      const box = roomBox(room.point, walls)
      // solo le stanze vuote: se il disegno ha già dei mobili lì, il modello li ha letti
      const occupied = furniture.some(
        (f) =>
          f.position.x >= box.left - 0.3 &&
          f.position.x <= box.right + 0.3 &&
          f.position.z >= box.top - 0.3 &&
          f.position.z <= box.bottom + 0.3,
      )
      if (occupied) continue
      const placed = proposeForRoom(room.kind, box)
      furniture.push(...placed)
      furnitureProposed += placed.length
    }
  }

  const uncertain =
    walls.filter((w) => (w.meta?.confidence ?? 1) < LOW_CONFIDENCE).length +
    keptOpenings.filter((o) => (o.meta?.confidence ?? 1) < LOW_CONFIDENCE).length
  if (reading.imageKind === 'disegno_a_mano') {
    warnings.push('Disegno a mano: ho raddrizzato e allineato i muri, controlla soprattutto gli angoli.')
  }
  if (dropped.openings) warnings.push(`${dropped.openings} aperture non agganciate a nessun muro sono state scartate.`)

  return {
    doc: {
      walls,
      openings: keptOpenings,
      furniture,
      heights: options.heights,
      finishes: options.finishes,
      pxPerMeter: ppm,
    },
    report: {
      imageKind: reading.imageKind,
      scale,
      walls: walls.length,
      openings: keptOpenings.length,
      furnitureRead,
      furnitureProposed,
      rooms: rooms.map(({ label, kind, declaredArea }) => ({ label, kind, declaredArea })),
      uncertain,
      dropped,
      notes: reading.notes.trim(),
      warnings,
    },
  }
}

// ---------------------------------------------------------------------------
// Proposte di arredo: la stanza si misura "a raggi" dal punto dell'etichetta fino
// ai muri nelle quattro direzioni; i mobili si appoggiano alle pareti e si mettono
// solo se ci stanno con 15 cm di margine.

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

function roomBox(p: Vec2, walls: Wall[]): Box {
  let left = -Infinity
  let right = Infinity
  let top = -Infinity
  let bottom = Infinity
  for (const w of walls) {
    const half = w.thickness / 2
    const dx = w.end.x - w.start.x
    const dz = w.end.z - w.start.z
    if (Math.abs(dz) < 1e-6) {
      // orizzontale: limita sopra/sotto se copre la x del punto
      if (p.x < Math.min(w.start.x, w.end.x) || p.x > Math.max(w.start.x, w.end.x)) continue
      const z = w.start.z
      if (z < p.z) top = Math.max(top, z + half)
      else bottom = Math.min(bottom, z - half)
    } else if (Math.abs(dx) < 1e-6) {
      if (p.z < Math.min(w.start.z, w.end.z) || p.z > Math.max(w.start.z, w.end.z)) continue
      const x = w.start.x
      if (x < p.x) left = Math.max(left, x + half)
      else right = Math.min(right, x - half)
    }
  }
  const fallback = 1.6
  return {
    left: Number.isFinite(left) ? left : p.x - fallback,
    right: Number.isFinite(right) ? right : p.x + fallback,
    top: Number.isFinite(top) ? top : p.z - fallback,
    bottom: Number.isFinite(bottom) ? bottom : p.z + fallback,
  }
}

function proposeForRoom(kind: RoomKind, box: Box): FurnitureItem[] {
  const margin = 0.15
  const items: FurnitureItem[] = []
  const make = (key: CatalogKey, x: number, z: number, rotationY: number): FurnitureItem => ({
    id: crypto.randomUUID(),
    kind: key,
    position: { x, z },
    elevation: 0,
    rotationY,
    size: { ...CATALOG[key].size },
    meta: { source: 'ai' },
  })
  // ingombro a terra di un mobile ruotato di 0 o 90°
  const footprint = (key: CatalogKey, rotated: boolean) => {
    const s = CATALOG[key].size
    return rotated ? { w: s.depth, d: s.width } : { w: s.width, d: s.depth }
  }
  const inside = (x: number, z: number, w: number, d: number) =>
    x - w / 2 >= box.left + margin - 1e-6 &&
    x + w / 2 <= box.right - margin + 1e-6 &&
    z - d / 2 >= box.top + margin - 1e-6 &&
    z + d / 2 <= box.bottom - margin + 1e-6
  const centerX = (box.left + box.right) / 2
  const centerZ = (box.top + box.bottom) / 2
  // schiena contro la parete in alto (fronte verso +z): rotazione 0
  const againstTop = (key: CatalogKey, x: number) => {
    const { w, d } = footprint(key, false)
    const z = box.top + margin + d / 2
    if (inside(x, z, w, d)) items.push(make(key, x, z, 0))
  }

  if (kind === 'camera') {
    againstTop('letto', centerX)
    // armadio con la schiena alla parete di sinistra (fronte verso +x: rotazione 90°)
    const { w, d } = footprint('armadio', true)
    const x = box.left + margin + w / 2
    const z = box.bottom - margin - d / 2
    if (inside(x, z, w, d) && !items.some((i) => Math.abs(i.position.x - x) < w / 2 + 0.8 && Math.abs(i.position.z - z) < d / 2 + 1)) {
      items.push(make('armadio', x, z, Math.PI / 2))
    }
  } else if (kind === 'soggiorno') {
    againstTop('divano', centerX)
    const t = footprint('tavolo', false)
    const z = Math.min(box.bottom - margin - t.d / 2, centerZ + 0.9)
    if (inside(centerX, z, t.w, t.d) && z - t.d / 2 > box.top + margin + CATALOG.divano.size.depth + 0.6) {
      items.push(make('tavolo', centerX, z, 0))
    }
  } else if (kind === 'cucina') {
    const cucina = footprint('cucina', false)
    const frigo = footprint('frigo', false)
    againstTop('cucina', box.left + margin + cucina.w / 2)
    againstTop('frigo', box.left + margin + cucina.w + 0.05 + frigo.w / 2)
    const t = footprint('tavolo', false)
    const z = box.bottom - margin - t.d / 2 - 0.5
    if (inside(centerX, z, t.w, t.d) && z - t.d / 2 > box.top + margin + cucina.d + 0.8) items.push(make('tavolo', centerX, z, 0))
  } else if (kind === 'studio') {
    againstTop('tavolo', centerX)
    const s = footprint('sedia', false)
    const z = box.top + margin + CATALOG.tavolo.size.depth + 0.1 + s.d / 2
    // la sedia guarda il tavolo: fronte verso -z
    if (items.length && inside(centerX, z, s.w, s.d)) items.push(make('sedia', centerX, z, Math.PI))
  }
  return items
}
