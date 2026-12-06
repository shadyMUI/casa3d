import type { Opening, Vec2, Wall } from '../shared/plan-model'

export const SNAP_ANGLE_DEG = 15
export const SNAP_POINT_M = 0.25

export const dist = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.z - a.z)

export const angleOf = (a: Vec2, b: Vec2) => Math.atan2(b.z - a.z, b.x - a.x)

/** Aggancia al vertice esistente più vicino, se entro il raggio. */
export function snapPoint(p: Vec2, anchors: Vec2[], radius = SNAP_POINT_M): { point: Vec2; hit: boolean } {
  let best: Vec2 | null = null
  let bestDist = radius
  for (const anchor of anchors) {
    const d = dist(p, anchor)
    if (d <= bestDist) {
      best = anchor
      bestDist = d
    }
  }
  return { point: best ?? p, hit: best !== null }
}

/** Aggancia l'angolo a multipli di 15°, mantenendo la lunghezza. */
export function snapAngle(origin: Vec2, p: Vec2): Vec2 {
  const d = dist(origin, p)
  if (d < 0.01) return p
  const stepRad = (SNAP_ANGLE_DEG * Math.PI) / 180
  const a = Math.round(angleOf(origin, p) / stepRad) * stepRad
  return { x: origin.x + Math.cos(a) * d, z: origin.z + Math.sin(a) * d }
}

/**
 * Il muro che nascerà da due click: stessa regola per l'anteprima e per il muro vero,
 * così quello che si vede mentre si disegna è esattamente quello che si ottiene.
 */
export function snapDraft(
  a: Vec2,
  b: Vec2,
  walls: Wall[],
): { start: Vec2; end: Vec2; startHit: boolean; endHit: boolean } {
  const anchors = walls.flatMap((w) => [w.start, w.end])
  const start = snapPoint(a, anchors)
  const rawEnd = snapPoint(b, anchors)
  const end = rawEnd.hit ? rawEnd.point : snapAngle(start.point, rawEnd.point)
  return { start: start.point, end, startHit: start.hit, endHit: rawEnd.hit }
}

export const wallLength = (wall: Wall) => dist(wall.start, wall.end)

/** Prolungamento (positivo) o accorciamento (negativo) di un muro ai due estremi, in metri. */
export interface WallJoint {
  start: number
  end: number
}

const NO_JOINT: WallJoint = { start: 0, end: 0 }

/**
 * Giunti d'angolo: due muri che si toccano negli estremi lasciano una tacca vuota
 * sullo spigolo esterno (i box finiscono sulla linea d'asse). Ad angolo retto il
 * primo muro si allunga di mezzo spessore dell'altro e il secondo si accorcia di
 * mezzo spessore del primo: lo spigolo si chiude senza facce sovrapposte.
 * Negli altri casi (angoli obliqui, nodi con 3+ muri) i muri si allungano e basta.
 */
export function wallJoints(walls: Wall[]): Map<string, WallJoint> {
  const joints = new Map<string, WallJoint>()
  const nodes = new Map<string, Array<{ wall: Wall; end: 'start' | 'end'; index: number }>>()
  const keyOf = (p: Vec2) => `${Math.round(p.x * 500)},${Math.round(p.z * 500)}`

  walls.forEach((wall, index) => {
    if (wallLength(wall) < 0.02) return
    for (const end of ['start', 'end'] as const) {
      const key = keyOf(wall[end])
      const list = nodes.get(key) ?? []
      list.push({ wall, end, index })
      nodes.set(key, list)
    }
  })

  const add = (wall: Wall, end: 'start' | 'end', amount: number) => {
    const joint = joints.get(wall.id) ?? { start: 0, end: 0 }
    joint[end] += amount
    joints.set(wall.id, joint)
  }

  // direzione che esce dal nodo lungo il muro
  const away = (wall: Wall, end: 'start' | 'end'): Vec2 => {
    const length = wallLength(wall)
    const from = end === 'start' ? wall.start : wall.end
    const to = end === 'start' ? wall.end : wall.start
    return { x: (to.x - from.x) / length, z: (to.z - from.z) / length }
  }

  for (const list of nodes.values()) {
    if (list.length < 2) continue
    if (list.length === 2) {
      const [a, b] = list[0].index <= list[1].index ? list : [list[1], list[0]]
      const da = away(a.wall, a.end)
      const db = away(b.wall, b.end)
      const cos = da.x * db.x + da.z * db.z
      if (cos < -0.985) continue // collineari: si toccano già perfettamente
      if (Math.abs(cos) < 0.26) {
        add(a.wall, a.end, b.wall.thickness / 2)
        add(b.wall, b.end, -a.wall.thickness / 2)
      } else {
        add(a.wall, a.end, b.wall.thickness / 2)
        add(b.wall, b.end, a.wall.thickness / 2)
      }
      continue
    }
    const thickest = Math.max(...list.map((item) => item.wall.thickness))
    for (const item of list) add(item.wall, item.end, thickest / 2)
  }

  return joints
}

export interface WallBox {
  key: string
  position: [number, number, number]
  size: [number, number, number]
  rotationY: number
  part: 'segment' | 'sill' | 'lintel'
}

/**
 * Un muro con aperture diventa una lista di box: nessuna geometria booleana.
 * Porta  -> sinistra + architrave + destra
 * Finestra -> sinistra + davanzale + architrave + destra
 */
export function wallBoxes(wall: Wall, openings: Opening[], joint: WallJoint = NO_JOINT): WallBox[] {
  const length = wallLength(wall)
  if (length < 0.02) return []
  // il giunto non può mangiarsi più di metà muro
  const head = -Math.max(-length / 2, Math.min(joint.start, 1))
  const tail = length + Math.max(-length / 2, Math.min(joint.end, 1))

  const dirX = (wall.end.x - wall.start.x) / length
  const dirZ = (wall.end.z - wall.start.z) / length
  const rotationY = -Math.atan2(dirZ, dirX)

  const box = (
    from: number,
    alongLength: number,
    height: number,
    bottom: number,
    part: WallBox['part'],
  ): WallBox => {
    const center = from + alongLength / 2
    return {
      key: `${part}-${from.toFixed(3)}`,
      position: [wall.start.x + dirX * center, bottom + height / 2, wall.start.z + dirZ * center],
      size: [alongLength, height, wall.thickness],
      rotationY,
      part,
    }
  }

  const sorted = [...openings].sort((a, b) => a.positionAlongWall - b.positionAlongWall)
  const boxes: WallBox[] = []
  let cursor = head

  for (const opening of sorted) {
    // un'apertura rimasta fuori dal muro (muro accorciato, dati importati) non deve
    // generare box oltre l'estremo: si taglia sul muro, e se non resta niente si ignora
    const from = Math.max(cursor, Math.max(0, opening.positionAlongWall - opening.width / 2))
    const to = Math.min(length, opening.positionAlongWall + opening.width / 2)
    if (to - from < 0.01) continue
    const sill = Math.min(Math.max(0, opening.sillHeight), wall.height)
    const top = Math.min(wall.height, sill + Math.max(0, opening.height))

    if (from > cursor + 0.001) boxes.push(box(cursor, from - cursor, wall.height, 0, 'segment'))
    if (sill > 0.001) boxes.push(box(from, to - from, sill, 0, 'sill'))
    if (top < wall.height - 0.001) boxes.push(box(from, to - from, wall.height - top, top, 'lintel'))
    cursor = Math.max(cursor, to)
  }

  if (cursor < tail - 0.001) boxes.push(box(cursor, tail - cursor, wall.height, 0, 'segment'))

  return boxes
}

export interface PlanBounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  width: number
  depth: number
  centerX: number
  centerZ: number
}

/** Ingombro dell'intera scena: muri + area della foto caricata. */
export function planBounds(
  walls: Wall[],
  imageSize: { width: number; height: number } | null,
  pxPerMeter: number,
): PlanBounds {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity

  const include = (x: number, z: number) => {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }

  for (const wall of walls) {
    include(wall.start.x, wall.start.z)
    include(wall.end.x, wall.end.z)
  }

  if (imageSize && pxPerMeter > 0) {
    const w = imageSize.width / pxPerMeter
    const d = imageSize.height / pxPerMeter
    include(-w / 2, -d / 2)
    include(w / 2, d / 2)
  }

  if (!Number.isFinite(minX)) {
    return { minX: -5, maxX: 5, minZ: -4, maxZ: 4, width: 10, depth: 8, centerX: 0, centerZ: 0 }
  }

  return {
    minX,
    maxX,
    minZ,
    maxZ,
    width: Math.max(0.5, maxX - minX),
    depth: Math.max(0.5, maxZ - minZ),
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
  }
}

/** Distanza minima punto-segmento: serve per agganciare un click a un muro. */
export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const len2 = dx * dx + dz * dz
  if (len2 === 0) return dist(p, a)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2))
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz))
}
