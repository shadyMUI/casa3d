import { create } from 'zustand'
import type { FurnitureItem, Opening, Vec2, Wall } from '../shared/plan-model'
import { dist, planBounds, snapDraft, wallLength } from '../lib/geometry'
import { CATALOG, type CatalogKey } from '../lib/catalog'
import {
  emptySnapshot,
  loadSnapshot,
  saveSnapshot,
  type Finishes,
  type Heights,
  type ProjectSnapshot,
  type QualityPreference,
  type Selection,
  type Step,
  type Tool,
  type ViewMode,
} from '../lib/storage'
import type { MaterialKey } from '../scene/materials'

export interface CalibrationPick {
  a: Vec2
  b: Vec2 | null
}

export interface ProjectState {
  step: Step
  mode: ViewMode
  tool: Tool
  selection: Selection
  draggingId: string | null
  name: string
  planImage: string | null
  imageSize: { width: number; height: number } | null
  planBytes: number
  pxPerMeter: number
  heights: Heights
  finishes: Finishes
  quality: QualityPreference
  realisticLights: boolean
  walls: Wall[]
  openings: Opening[]
  furniture: FurnitureItem[]
  calibrationPick: CalibrationPick | null
  saveFailed: boolean
  pendingFoto: boolean
  canUndo: boolean
  canRedo: boolean

  setStep: (step: Step) => void
  setMode: (mode: ViewMode) => void
  setTool: (tool: Tool) => void
  select: (selection: Selection) => void
  setName: (name: string) => void

  setPlanImage: (dataUrl: string, width: number, height: number, bytes: number) => void
  setPxPerMeter: (pxPerMeter: number) => void
  pickCalibrationPoint: (p: Vec2) => void
  clearCalibration: () => void
  applyCalibration: (realMeters: number) => void
  setHeights: (patch: Partial<Heights>) => void

  setQuality: (quality: QualityPreference) => void
  setRealisticLights: (on: boolean) => void
  setFloorFinish: (key: MaterialKey) => void
  setDefaultWallFinish: (key: MaterialKey) => void
  setWallFinish: (id: string, key: MaterialKey | 'auto') => void
  requestFoto: () => void
  dismissFoto: () => void

  /** restituisce l'estremo finale reale (dopo gli agganci) e se il muro ha chiuso su un vertice esistente */
  addWall: (a: Vec2, b: Vec2) => { end: Vec2; closed: boolean } | null
  setWallLength: (id: string, meters: number) => void
  updateWall: (id: string, patch: Partial<Pick<Wall, 'thickness' | 'height'>>) => void
  deleteWall: (id: string) => void

  addOpening: (wallId: string, type: 'door' | 'window') => void
  updateOpening: (id: string, patch: Partial<Opening>) => void
  deleteOpening: (id: string) => void

  addFurniture: (kind: CatalogKey) => void
  /** aggiunge un mobile con modello 3D importato, alla misura reale del file */
  addModelFurniture: (model: { id: string; name: string; size: { width: number; depth: number; height: number } }) => void
  moveFurniture: (id: string, x: number, z: number) => void
  updateFurniture: (id: string, patch: Partial<FurnitureItem>) => void
  deleteFurniture: (id: string) => void
  duplicateFurniture: (id: string) => void
  beginDrag: (id: string) => void
  endDrag: () => void
  deleteSelection: () => void

  undo: () => void
  redo: () => void
  /** sostituisce il documento (import .json): annullabile come ogni altra modifica */
  loadDocument: (doc: DocumentState & { name?: string }) => void
  /** bozza AI: sostituisce il documento e apre la revisione dei muri (Ctrl+Z la annulla) */
  applyRecognition: (doc: DocumentState) => void
  reset: () => void
}

/** La parte del progetto che è "il documento": è ciò che undo/redo ripristina. */
export interface DocumentState {
  walls: Wall[]
  openings: Opening[]
  furniture: FurnitureItem[]
  heights: Heights
  finishes: Finishes
  pxPerMeter: number
}

const DOC_KEYS = ['walls', 'openings', 'furniture', 'heights', 'finishes', 'pxPerMeter'] as const

const docOf = (s: DocumentState): DocumentState => ({
  walls: s.walls,
  openings: s.openings,
  furniture: s.furniture,
  heights: s.heights,
  finishes: s.finishes,
  pxPerMeter: s.pxPerMeter,
})

/** Riporta un'apertura dentro il suo muro (dopo un accorciamento o un import). */
export function fitOpening(opening: Opening, length: number): Opening {
  const width = Math.max(0.3, Math.min(opening.width, length))
  const half = width / 2
  return { ...opening, width, positionAlongWall: Math.max(half, Math.min(opening.positionAlongWall, length - half)) }
}

const HISTORY_LIMIT = 120
const past: DocumentState[] = []
const future: DocumentState[] = []

const saved = loadSnapshot()
const scalePoint = (p: Vec2, k: number): Vec2 => ({ x: p.x * k, z: p.z * k })

export const useProject = create<ProjectState>((set, get) => ({
  step: saved.step,
  mode: 'plan',
  tool: saved.step === 'muri' ? 'wall' : 'select',
  selection: null,
  draggingId: null,
  name: saved.name,
  planImage: saved.planImage,
  imageSize: saved.imageSize,
  planBytes: 0,
  pxPerMeter: saved.pxPerMeter,
  heights: saved.heights,
  finishes: saved.finishes,
  quality: saved.quality,
  realisticLights: saved.realisticLights,
  walls: saved.walls,
  openings: saved.openings,
  furniture: saved.furniture,
  calibrationPick: null,
  saveFailed: false,
  pendingFoto: false,
  canUndo: false,
  canRedo: false,

  setStep: (step) =>
    set({
      step,
      mode: step === 'arredi' ? '3d' : 'plan',
      tool: step === 'muri' ? 'wall' : step === 'scala' ? 'calibrate' : 'select',
      selection: null,
    }),
  setMode: (mode) => set({ mode }),
  setTool: (tool) => set({ tool, selection: tool === 'wall' ? null : get().selection }),
  select: (selection) => set({ selection }),
  setName: (name) => set({ name: name.slice(0, 80) }),

  // FIX: la scala parte sempre dalla nuova immagine (10 m di larghezza come stima),
  // non da un pxPerMeter vecchio che rendeva la casa 3 volte troppo grande.
  setPlanImage: (dataUrl, width, height, bytes) =>
    set({
      planImage: dataUrl,
      imageSize: { width, height },
      planBytes: bytes,
      pxPerMeter: width / 10,
      step: 'scala',
      mode: 'plan',
      tool: 'calibrate',
      calibrationPick: null,
    }),

  setPxPerMeter: (pxPerMeter) => {
    const previous = get().pxPerMeter
    if (!Number.isFinite(pxPerMeter) || pxPerMeter <= 0) return
    if (!Number.isFinite(previous) || previous <= 0) {
      set({ pxPerMeter })
      return
    }
    const k = previous / pxPerMeter
    set((s) => ({
      pxPerMeter,
      walls: s.walls.map((w) => ({ ...w, start: scalePoint(w.start, k), end: scalePoint(w.end, k) })),
      openings: s.openings.map((o) => ({ ...o, positionAlongWall: o.positionAlongWall * k })),
      furniture: s.furniture.map((f) => ({ ...f, position: scalePoint(f.position, k) })),
      calibrationPick: null,
    }))
  },

  // FIX: stato a due fasi esplicito (b === null), non "distanza > 0".
  pickCalibrationPoint: (p) =>
    set((s) => {
      if (!s.calibrationPick || s.calibrationPick.b) return { calibrationPick: { a: p, b: null } }
      return { calibrationPick: { a: s.calibrationPick.a, b: p } }
    }),

  clearCalibration: () => set({ calibrationPick: null }),

  applyCalibration: (realMeters) => {
    const { calibrationPick, pxPerMeter, step } = get()
    if (!calibrationPick || !calibrationPick.b) return
    const measured = dist(calibrationPick.a, calibrationPick.b)
    if (measured < 0.05 || realMeters <= 0.1) return
    const k = realMeters / measured
    set((s) => ({
      pxPerMeter: pxPerMeter / k,
      walls: s.walls.map((w) => ({ ...w, start: scalePoint(w.start, k), end: scalePoint(w.end, k) })),
      openings: s.openings.map((o) => ({ ...o, positionAlongWall: o.positionAlongWall * k })),
      furniture: s.furniture.map((f) => ({ ...f, position: scalePoint(f.position, k) })),
      calibrationPick: null,
      tool: 'select',
      step: step === 'scala' ? 'altezze' : step,
    }))
  },

  // Le altezze di progetto sono i valori di default: seguono il cambio solo i muri e
  // le aperture che li usavano ancora; un muro o una finestra ritoccati a mano restano.
  setHeights: (patch) =>
    set((s) => {
      const clean: Partial<Heights> = {}
      for (const key of Object.keys(patch) as Array<keyof Heights>) {
        const value = patch[key]
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) clean[key] = value
      }
      const old = s.heights
      const heights = { ...old, ...clean }
      const same = (a: number, b: number) => Math.abs(a - b) < 1e-6
      return {
        heights,
        walls: s.walls.map((w) => (same(w.height, old.wallHeight) ? { ...w, height: heights.wallHeight } : w)),
        openings: s.openings.map((o) => {
          if (o.type === 'door') return same(o.height, old.doorHeight) ? { ...o, height: heights.doorHeight } : o
          if (o.type !== 'window') return o
          return {
            ...o,
            height: same(o.height, old.windowHeight) ? heights.windowHeight : o.height,
            sillHeight: same(o.sillHeight, old.windowSill) ? heights.windowSill : o.sillHeight,
          }
        }),
      }
    }),

  setQuality: (quality) => set({ quality }),
  setRealisticLights: (on) => set({ realisticLights: on }),
  setFloorFinish: (key) => set((s) => ({ finishes: { ...s.finishes, floor: key } })),
  setDefaultWallFinish: (key) => set((s) => ({ finishes: { ...s.finishes, wall: key } })),
  setWallFinish: (id, key) =>
    set((s) => ({
      walls: s.walls.map((w) => (w.id === id ? { ...w, finish: key === 'auto' ? undefined : key } : w)),
    })),

  requestFoto: () => set({ pendingFoto: false }),
  dismissFoto: () => set({ pendingFoto: false }),

  addWall: (a, b) => {
    const { walls, heights } = get()
    const draft = snapDraft(a, b, walls)
    if (dist(draft.start, draft.end) < 0.15) return null

    const wall: Wall = {
      id: crypto.randomUUID(),
      levelId: 'p0',
      start: draft.start,
      end: draft.end,
      thickness: 0.1,
      height: heights.wallHeight,
      kind: 'partition',
      meta: { source: 'human' },
    }
    // resta in modalità disegno: si tracciano più muri di fila, Esc esce
    set((s) => ({ walls: [...s.walls, wall], selection: { kind: 'wall', id: wall.id }, step: 'muri' }))
    return { end: draft.end, closed: draft.endHit }
  },

  // le aperture del muro si riadattano: accorciandolo non devono restare oltre l'estremo
  setWallLength: (id, meters) =>
    set((s) => {
      const wall = s.walls.find((w) => w.id === id)
      if (!wall || !Number.isFinite(meters)) return {}
      const current = wallLength(wall)
      if (current < 0.001 || meters < 0.15) return {}
      const k = meters / current
      const end = { x: wall.start.x + (wall.end.x - wall.start.x) * k, z: wall.start.z + (wall.end.z - wall.start.z) * k }
      return {
        walls: s.walls.map((w) => (w.id === id ? { ...w, end } : w)),
        openings: s.openings.map((o) => (o.wallId === id ? fitOpening(o, meters) : o)),
      }
    }),

  updateWall: (id, patch) =>
    set((s) => ({ walls: s.walls.map((w) => (w.id === id ? { ...w, ...patch } : w)) })),

  deleteWall: (id) =>
    set((s) => ({
      walls: s.walls.filter((w) => w.id !== id),
      openings: s.openings.filter((o) => o.wallId !== id),
      selection: s.selection?.id === id ? null : s.selection,
    })),

  // FIX: append semplice. Prima riordinava e troncava le aperture di tutti i muri.
  addOpening: (wallId, type) => {
    const { walls, openings, heights } = get()
    const wall = walls.find((w) => w.id === wallId)
    if (!wall) return
    const length = wallLength(wall)
    const width = Math.min(type === 'door' ? 0.8 : 1.2, Math.max(0.5, length - 0.2))
    const opening: Opening = {
      id: crypto.randomUUID(),
      wallId,
      type,
      positionAlongWall: Math.min(Math.max(length / 2, width / 2), Math.max(width / 2, length - width / 2)),
      width,
      height: type === 'door' ? heights.doorHeight : heights.windowHeight,
      sillHeight: type === 'door' ? 0 : heights.windowSill,
      meta: { source: 'human' },
    }
    set({ openings: [...openings, opening] })
  },

  updateOpening: (id, patch) =>
    set((s) => ({
      openings: s.openings.map((o) => {
        if (o.id !== id) return o
        const merged = { ...o, ...patch }
        const wall = s.walls.find((w) => w.id === merged.wallId)
        return wall ? fitOpening(merged, wallLength(wall)) : merged
      }),
    })),

  deleteOpening: (id) => set((s) => ({ openings: s.openings.filter((o) => o.id !== id) })),

  addFurniture: (kind) => {
    const entry = CATALOG[kind]
    if (!entry) return
    const { walls, imageSize, pxPerMeter, furniture } = get()
    const bounds = planBounds(walls, imageSize, pxPerMeter)
    const item: FurnitureItem = {
      id: crypto.randomUUID(),
      kind,
      position: { x: bounds.centerX, z: bounds.centerZ },
      elevation: 0,
      rotationY: 0,
      size: { ...entry.size },
      meta: { source: 'catalog' },
    }
    set({ furniture: [...furniture, item], selection: { kind: 'furniture', id: item.id }, step: 'arredi', mode: '3d' })
  },

  addModelFurniture: (model) => {
    const { walls, imageSize, pxPerMeter, furniture } = get()
    const bounds = planBounds(walls, imageSize, pxPerMeter)
    const item: FurnitureItem = {
      id: crypto.randomUUID(),
      kind: 'modello',
      model: { id: model.id, name: model.name },
      position: { x: bounds.centerX, z: bounds.centerZ },
      elevation: 0,
      rotationY: 0,
      size: { ...model.size },
      meta: { source: 'human' },
    }
    set({ furniture: [...furniture, item], selection: { kind: 'furniture', id: item.id }, step: 'arredi', mode: '3d' })
  },

  moveFurniture: (id, x, z) =>
    set((s) => ({ furniture: s.furniture.map((f) => (f.id === id ? { ...f, position: { x, z } } : f)) })),

  updateFurniture: (id, patch) =>
    set((s) => ({ furniture: s.furniture.map((f) => (f.id === id ? { ...f, ...patch } : f)) })),

  deleteFurniture: (id) =>
    set((s) => ({
      furniture: s.furniture.filter((f) => f.id !== id),
      selection: s.selection?.id === id ? null : s.selection,
      draggingId: s.draggingId === id ? null : s.draggingId,
    })),

  // la copia nasce spostata di 30 cm in diagonale, già selezionata: si vede subito
  duplicateFurniture: (id) => {
    const item = get().furniture.find((f) => f.id === id)
    if (!item) return
    const copy: FurnitureItem = {
      ...item,
      id: crypto.randomUUID(),
      position: { x: item.position.x + 0.3, z: item.position.z + 0.3 },
      size: { ...item.size },
    }
    set((s) => ({ furniture: [...s.furniture, copy], selection: { kind: 'furniture', id: copy.id } }))
  },

  beginDrag: (id) => set({ draggingId: id }),
  endDrag: () => set({ draggingId: null }),

  deleteSelection: () => {
    const { selection } = get()
    if (!selection) return
    if (selection.kind === 'wall') get().deleteWall(selection.id)
    else get().deleteFurniture(selection.id)
  },

  undo: () => {
    const previous = past.pop()
    if (!previous) return
    future.push(docOf(get()))
    restore(previous)
  },

  redo: () => {
    const next = future.pop()
    if (!next) return
    past.push(docOf(get()))
    restore(next)
  },

  loadDocument: (doc) =>
    set({
      ...docOf(doc),
      ...(doc.name ? { name: doc.name.slice(0, 80) } : {}),
      selection: null,
      draggingId: null,
      calibrationPick: null,
    }),

  // una bozza AI è un solo passo di undo: se non convince, Ctrl+Z riporta la casa com'era
  applyRecognition: (doc) =>
    set({
      ...docOf(doc),
      step: 'muri',
      mode: 'plan',
      tool: 'select',
      selection: null,
      draggingId: null,
      calibrationPick: null,
    }),

  reset: () => {
    past.length = 0
    future.length = 0
    const fresh = emptySnapshot()
    set({
      step: fresh.step,
      mode: 'plan',
      tool: 'select',
      selection: null,
      draggingId: null,
      name: fresh.name,
      planImage: null,
      imageSize: null,
      planBytes: 0,
      pxPerMeter: fresh.pxPerMeter,
      heights: fresh.heights,
      finishes: fresh.finishes,
      quality: fresh.quality,
      realisticLights: fresh.realisticLights,
      walls: [],
      openings: [],
      furniture: [],
      calibrationPick: null,
      saveFailed: false,
      canUndo: false,
      canRedo: false,
    })
  },
}))

// ---------------------------------------------------------------------------
// Undo/redo a livello di documento (ARCHITETTURA D5): si salvano riferimenti agli
// array immutabili, non copie, quindi 120 passi costano pochi KB.
// Un trascinamento è un solo passo; ritocchi rapidi dello stesso campo (digitare
// "3,40") si fondono in uno; aggiungere o togliere elementi è sempre un passo a sé.

let restoring = false
let dragRecorded = false
let lastChange = { at: 0, signature: '' }

function restore(doc: DocumentState): void {
  restoring = true
  const s = useProject.getState()
  const alive = (id: string) => doc.walls.some((w) => w.id === id) || doc.furniture.some((f) => f.id === id)
  useProject.setState({
    ...doc,
    selection: s.selection && alive(s.selection.id) ? s.selection : null,
    draggingId: null,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  })
  restoring = false
  lastChange = { at: 0, signature: '' }
}

function changeSignature(a: DocumentState, b: DocumentState): string {
  const counts = (d: DocumentState) => `${d.walls.length}/${d.openings.length}/${d.furniture.length}`
  // aggiunte e cancellazioni non si fondono mai
  if (counts(a) !== counts(b)) return `struct-${performance.now()}`
  return DOC_KEYS.filter((key) => a[key] !== b[key]).join(',')
}

useProject.subscribe((state, previous) => {
  if (restoring) return
  if (!state.draggingId) dragRecorded = false
  const before = docOf(previous)
  const after = docOf(state)
  if (DOC_KEYS.every((key) => before[key] === after[key])) return

  let record = true
  if (state.draggingId) {
    record = !dragRecorded
    dragRecorded = true
  } else {
    const signature = changeSignature(before, after)
    const now = performance.now()
    if (signature === lastChange.signature && now - lastChange.at < 700) record = false
    lastChange = { at: now, signature }
  }

  if (record) {
    past.push(before)
    if (past.length > HISTORY_LIMIT) past.shift()
    future.length = 0
  }
  if (state.canUndo !== past.length > 0 || state.canRedo !== future.length > 0) {
    useProject.setState({ canUndo: past.length > 0, canRedo: future.length > 0 })
  }
})

export function snapshotOf(state: ProjectState): ProjectSnapshot {
  return {
    version: 2,
    name: state.name,
    step: state.step,
    planImage: state.planImage,
    imageSize: state.imageSize,
    pxPerMeter: state.pxPerMeter,
    heights: state.heights,
    finishes: state.finishes,
    quality: state.quality,
    realisticLights: state.realisticLights,
    walls: state.walls,
    openings: state.openings,
    furniture: state.furniture,
  }
}

// autosave con debounce, solo quando cambia qualcosa che si salva (non selezione,
// hover o flag di UI); segnala in UI se il browser rifiuta (quota piena) e toglie
// l'avviso appena un salvataggio torna a riuscire
const PERSISTED_KEYS = [...DOC_KEYS, 'name', 'step', 'planImage', 'imageSize', 'quality', 'realisticLights'] as const
let saveTimer: ReturnType<typeof setTimeout> | undefined
useProject.subscribe((state, previous) => {
  if (PERSISTED_KEYS.every((key) => state[key] === previous[key])) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const ok = saveSnapshot(snapshotOf(useProject.getState()))
    if (ok === useProject.getState().saveFailed) useProject.setState({ saveFailed: !ok })
  }, 500)
})
