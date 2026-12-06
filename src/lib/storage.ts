import type { FurnitureItem, Opening, Wall } from '../shared/plan-model'
import type { MaterialKey } from '../scene/materials'

export const STORAGE_KEY = 'planimetria3d.project.v2'

export type Step = 'pianta' | 'scala' | 'altezze' | 'muri' | 'arredi'
export type ViewMode = 'plan' | '3d'
export type Tool = 'select' | 'wall' | 'calibrate'
export type Selection = { kind: 'wall' | 'furniture'; id: string } | null
export type QualityPreference = 'auto' | 'alta' | 'media' | 'bassa'

export interface Heights {
  wallHeight: number
  doorHeight: number
  windowSill: number
  windowHeight: number
}

export interface Finishes {
  wall: MaterialKey
  floor: MaterialKey
}

export interface ProjectSnapshot {
  version: 2
  name: string
  step: Step
  planImage: string | null
  imageSize: { width: number; height: number } | null
  pxPerMeter: number
  heights: Heights
  finishes: Finishes
  quality: QualityPreference
  realisticLights: boolean
  walls: Wall[]
  openings: Opening[]
  furniture: FurnitureItem[]
}

export function emptySnapshot(): ProjectSnapshot {
  return {
    version: 2,
    name: 'Casa senza nome',
    step: 'pianta',
    planImage: null,
    imageSize: null,
    pxPerMeter: 100,
    heights: { wallHeight: 2.7, doorHeight: 2.1, windowSill: 0.9, windowHeight: 1.4 },
    finishes: { wall: 'intonaco-bianco', floor: 'legno-chiaro' },
    quality: 'auto',
    realisticLights: true,
    walls: [],
    openings: [],
    furniture: [],
  }
}

export function loadSnapshot(): ProjectSnapshot {
  if (typeof localStorage === 'undefined') return emptySnapshot()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptySnapshot()
    const parsed = JSON.parse(raw) as ProjectSnapshot
    if (parsed.version !== 2) return emptySnapshot()
    return { ...emptySnapshot(), ...parsed, finishes: { ...emptySnapshot().finishes, ...parsed.finishes } }
  } catch {
    return emptySnapshot()
  }
}

/** Restituisce false se il salvataggio non è riuscito (quota del browser esaurita). */
export function saveSnapshot(snapshot: ProjectSnapshot): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
    return true
  } catch {
    return false
  }
}
