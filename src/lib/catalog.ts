import type { FurnitureItem } from '../shared/plan-model'

export type CatalogKey = 'divano' | 'poltrona' | 'letto' | 'tavolo' | 'sedia' | 'armadio' | 'cucina' | 'frigo'

/**
 * Un pezzo dell'arredo: un parallelepipedo. `pos` è l'angolo in basso (x, y, z)
 * rispetto al centro dell'arredo, con y = 0 sul pavimento; `size` sono le misure
 * reali. Con qualche pezzo in più (cuscini, gambe, ante, maniglie) l'arredo si
 * legge come un mobile vero anche senza modello esterno.
 */
export interface Part {
  size: [number, number, number]
  pos: [number, number, number]
  color: 'base' | 'accent'
}

export interface CatalogEntry {
  label: string
  size: { width: number; depth: number; height: number }
  color: string
  accent: string
  parts: Part[]
}

/** Arredi parametrici: misure reali, forme semplici, nessun modello esterno da licenziare. */
export const CATALOG: Record<CatalogKey, CatalogEntry> = {
  divano: {
    label: 'Divano',
    size: { width: 2.1, depth: 0.9, height: 0.8 },
    color: '#6f7d94',
    accent: '#8593ab',
    parts: [
      // struttura e piedini
      { size: [2.1, 0.28, 0.9], pos: [0, 0.12, 0], color: 'base' },
      { size: [0.07, 0.12, 0.07], pos: [-0.95, 0, -0.36], color: 'accent' },
      { size: [0.07, 0.12, 0.07], pos: [0.95, 0, -0.36], color: 'accent' },
      { size: [0.07, 0.12, 0.07], pos: [-0.95, 0, 0.36], color: 'accent' },
      { size: [0.07, 0.12, 0.07], pos: [0.95, 0, 0.36], color: 'accent' },
      // seduta in due cuscini
      { size: [0.95, 0.16, 0.78], pos: [-0.49, 0.4, 0.03], color: 'accent' },
      { size: [0.95, 0.16, 0.78], pos: [0.49, 0.4, 0.03], color: 'accent' },
      // schienale e cuscini schienale
      { size: [2.1, 0.36, 0.16], pos: [0, 0.36, -0.45], color: 'base' },
      { size: [0.92, 0.32, 0.14], pos: [-0.49, 0.42, -0.3], color: 'accent' },
      { size: [0.92, 0.32, 0.14], pos: [0.49, 0.42, -0.3], color: 'accent' },
      // braccioli
      { size: [0.16, 0.32, 0.9], pos: [-0.97, 0.4, 0], color: 'base' },
      { size: [0.16, 0.32, 0.9], pos: [0.97, 0.4, 0], color: 'base' },
    ],
  },
  poltrona: {
    label: 'Poltrona',
    size: { width: 0.85, depth: 0.85, height: 0.8 },
    color: '#7c6f94',
    accent: '#9184a8',
    parts: [
      { size: [0.85, 0.26, 0.85], pos: [0, 0.14, 0], color: 'base' },
      { size: [0.06, 0.14, 0.06], pos: [-0.34, 0, -0.34], color: 'accent' },
      { size: [0.06, 0.14, 0.06], pos: [0.34, 0, -0.34], color: 'accent' },
      { size: [0.06, 0.14, 0.06], pos: [-0.34, 0, 0.34], color: 'accent' },
      { size: [0.06, 0.14, 0.06], pos: [0.34, 0, 0.34], color: 'accent' },
      { size: [0.6, 0.16, 0.7], pos: [0, 0.4, 0.04], color: 'accent' },
      { size: [0.85, 0.38, 0.16], pos: [0, 0.4, -0.42], color: 'base' },
      { size: [0.58, 0.3, 0.13], pos: [0, 0.44, -0.27], color: 'accent' },
      { size: [0.14, 0.3, 0.85], pos: [-0.42, 0.4, 0], color: 'base' },
      { size: [0.14, 0.3, 0.85], pos: [0.42, 0.4, 0], color: 'base' },
    ],
  },
  letto: {
    label: 'Letto matrimoniale',
    size: { width: 1.6, depth: 2.0, height: 0.9 },
    color: '#8d7f6f',
    accent: '#e8e2d6',
    parts: [
      // telaio e testiera
      { size: [1.6, 0.3, 2.0], pos: [0, 0.05, 0], color: 'base' },
      { size: [1.6, 0.9, 0.1], pos: [0, 0, -0.95], color: 'base' },
      // materasso e coperta
      { size: [1.5, 0.22, 1.9], pos: [0, 0.35, 0.05], color: 'accent' },
      { size: [1.52, 0.06, 1.1], pos: [0, 0.55, 0.42], color: 'base' },
      // cuscini
      { size: [0.68, 0.14, 0.4], pos: [-0.37, 0.57, -0.62], color: 'accent' },
      { size: [0.68, 0.14, 0.4], pos: [0.37, 0.57, -0.62], color: 'accent' },
      // piedini
      { size: [0.08, 0.06, 0.08], pos: [-0.7, 0, 0.9], color: 'base' },
      { size: [0.08, 0.06, 0.08], pos: [0.7, 0, 0.9], color: 'base' },
    ],
  },
  tavolo: {
    label: 'Tavolo',
    size: { width: 1.4, depth: 0.8, height: 0.75 },
    color: '#9a7b54',
    accent: '#7d6242',
    parts: [
      { size: [1.4, 0.05, 0.8], pos: [0, 0.7, 0], color: 'base' },
      // fascia sotto il piano
      { size: [1.24, 0.1, 0.06], pos: [0, 0.6, -0.34], color: 'accent' },
      { size: [1.24, 0.1, 0.06], pos: [0, 0.6, 0.34], color: 'accent' },
      { size: [0.06, 0.1, 0.62], pos: [-0.62, 0.6, 0], color: 'accent' },
      { size: [0.06, 0.1, 0.62], pos: [0.62, 0.6, 0], color: 'accent' },
      // gambe
      { size: [0.07, 0.7, 0.07], pos: [-0.62, 0, -0.33], color: 'accent' },
      { size: [0.07, 0.7, 0.07], pos: [0.62, 0, -0.33], color: 'accent' },
      { size: [0.07, 0.7, 0.07], pos: [-0.62, 0, 0.33], color: 'accent' },
      { size: [0.07, 0.7, 0.07], pos: [0.62, 0, 0.33], color: 'accent' },
    ],
  },
  sedia: {
    label: 'Sedia',
    size: { width: 0.46, depth: 0.48, height: 0.9 },
    color: '#8c7256',
    accent: '#6f5a44',
    parts: [
      { size: [0.46, 0.05, 0.46], pos: [0, 0.44, 0], color: 'base' },
      // spalliera con due montanti
      { size: [0.42, 0.4, 0.04], pos: [0, 0.49, -0.22], color: 'base' },
      { size: [0.04, 0.5, 0.04], pos: [-0.19, 0.4, -0.22], color: 'accent' },
      { size: [0.04, 0.5, 0.04], pos: [0.19, 0.4, -0.22], color: 'accent' },
      { size: [0.04, 0.44, 0.04], pos: [-0.19, 0, -0.19], color: 'accent' },
      { size: [0.04, 0.44, 0.04], pos: [0.19, 0, -0.19], color: 'accent' },
      { size: [0.04, 0.44, 0.04], pos: [-0.19, 0, 0.19], color: 'accent' },
      { size: [0.04, 0.44, 0.04], pos: [0.19, 0, 0.19], color: 'accent' },
    ],
  },
  armadio: {
    label: 'Armadio',
    size: { width: 1.2, depth: 0.6, height: 2.2 },
    color: '#c9c3b6',
    accent: '#a9a294',
    parts: [
      { size: [1.2, 2.2, 0.6], pos: [0, 0, 0], color: 'base' },
      // due ante e fessura centrale
      { size: [0.58, 2.06, 0.02], pos: [-0.59, 0.07, 0.29], color: 'accent' },
      { size: [0.58, 2.06, 0.02], pos: [0.01, 0.07, 0.29], color: 'accent' },
      // maniglie
      { size: [0.02, 0.22, 0.03], pos: [-0.06, 1.05, 0.31], color: 'base' },
      { size: [0.02, 0.22, 0.03], pos: [0.04, 1.05, 0.31], color: 'base' },
      // zoccolo
      { size: [1.16, 0.06, 0.56], pos: [0, 0, 0], color: 'accent' },
    ],
  },
  cucina: {
    label: 'Cucina (modulo)',
    size: { width: 1.2, depth: 0.6, height: 0.9 },
    color: '#cfd3d8',
    accent: '#b3b8bf',
    parts: [
      { size: [1.2, 0.88, 0.6], pos: [0, 0, 0], color: 'base' },
      // piano di lavoro con bordo
      { size: [1.22, 0.04, 0.62], pos: [0, 0.88, 0], color: 'accent' },
      // ante con maniglie
      { size: [0.55, 0.7, 0.02], pos: [-0.58, 0.12, 0.29], color: 'accent' },
      { size: [0.55, 0.7, 0.02], pos: [0.02, 0.12, 0.29], color: 'accent' },
      { size: [0.28, 0.02, 0.03], pos: [-0.32, 0.74, 0.31], color: 'base' },
      { size: [0.28, 0.02, 0.03], pos: [0.28, 0.74, 0.31], color: 'base' },
    ],
  },
  frigo: {
    label: 'Frigorifero',
    size: { width: 0.7, depth: 0.7, height: 1.85 },
    color: '#e2e5e9',
    accent: '#c2c7ce',
    parts: [
      { size: [0.7, 1.85, 0.7], pos: [0, 0, 0], color: 'base' },
      // porta con fessura freezer/maniglie
      { size: [0.68, 1.24, 0.02], pos: [0, 0.58, 0.34], color: 'accent' },
      { size: [0.68, 0.5, 0.02], pos: [0, 0.03, 0.34], color: 'accent' },
      { size: [0.03, 0.3, 0.04], pos: [0.27, 1.1, 0.36], color: 'base' },
      { size: [0.03, 0.24, 0.04], pos: [0.27, 0.18, 0.36], color: 'base' },
    ],
  },
}

export const CATALOG_KEYS = Object.keys(CATALOG) as CatalogKey[]

export function catalogEntry(item: FurnitureItem): CatalogEntry {
  const entry = CATALOG[item.kind as CatalogKey]
  if (!entry) {
    return {
      label: item.kind,
      size: item.size,
      color: '#9aa3b0',
      accent: '#7d8794',
      parts: [{ size: [item.size.width, item.size.height, item.size.depth], pos: [0, 0, 0], color: 'base' }],
    }
  }
  return entry
}
