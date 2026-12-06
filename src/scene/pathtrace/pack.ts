import type { PhotoScene } from './types'

/** larghezza di ogni texture dati; gli shader indicizzano con index % TEX_WIDTH */
export const TEX_WIDTH = 1024

/** triangoli massimi per foglia: il conteggio viaggia in 4 bit (vedi `nodes`) */
const LEAF_SIZE = 4
const MAX_LEAF = 15

export interface PackedScene {
  /** 12 float per triangolo, in ordine BVH: p0 + roughness, p1 + metalness, p2 */
  geo: Float32Array
  /** 4 float per triangolo, in ordine BVH: albedo lineare */
  albedo: Float32Array
  /**
   * 8 float per nodo, in preordine (BVH "threaded", senza stack):
   * [minX, minY, minZ, primoTriangolo, maxX, maxY, maxZ, salto * 16 + triangoliNellaFoglia]
   * Se il raggio colpisce il box si passa al nodo successivo (il figlio sinistro, o
   * si testano i triangoli della foglia e poi si salta); se lo manca si va a `salto`,
   * il primo nodo dopo l'intero sottoalbero. Niente stack nello shader: niente
   * limiti di profondità e niente indirizzamento dinamico di array locali.
   */
  nodes: Float32Array
  triCount: number
  nodeCount: number
}

/**
 * Triangoli → BVH (split mediano sull'asse più lungo dei centroidi) → texture float.
 * Una casa arredata sta in 600–5.000 triangoli: la costruzione richiede pochi ms.
 */
export function packScene(scene: PhotoScene): PackedScene {
  const triCount = scene.triCount
  const p = scene.positions
  const order = new Uint32Array(triCount)
  const centroid = new Float32Array(triCount * 3)
  const lo = new Float32Array(triCount * 3)
  const hi = new Float32Array(triCount * 3)

  for (let t = 0; t < triCount; t += 1) {
    order[t] = t
    for (let axis = 0; axis < 3; axis += 1) {
      const a = p[t * 9 + axis]
      const b = p[t * 9 + 3 + axis]
      const c = p[t * 9 + 6 + axis]
      lo[t * 3 + axis] = Math.min(a, b, c)
      hi[t * 3 + axis] = Math.max(a, b, c)
      centroid[t * 3 + axis] = (a + b + c) / 3
    }
  }

  const nodes: number[] = []
  const PAD = 1e-4

  // restituisce il numero di nodi del sottoalbero (serve per l'indice di salto)
  const build = (start: number, end: number): number => {
    const index = nodes.length / 8
    nodes.push(0, 0, 0, 0, 0, 0, 0, 0)

    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    const cmin = [Infinity, Infinity, Infinity]
    const cmax = [-Infinity, -Infinity, -Infinity]
    for (let i = start; i < end; i += 1) {
      const t = order[i]
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], lo[t * 3 + axis])
        max[axis] = Math.max(max[axis], hi[t * 3 + axis])
        cmin[axis] = Math.min(cmin[axis], centroid[t * 3 + axis])
        cmax[axis] = Math.max(cmax[axis], centroid[t * 3 + axis])
      }
    }
    const base = index * 8
    nodes[base] = min[0] - PAD
    nodes[base + 1] = min[1] - PAD
    nodes[base + 2] = min[2] - PAD
    nodes[base + 4] = max[0] + PAD
    nodes[base + 5] = max[1] + PAD
    nodes[base + 6] = max[2] + PAD

    const count = end - start
    const extent = [cmax[0] - cmin[0], cmax[1] - cmin[1], cmax[2] - cmin[2]]
    const axis = extent[0] >= extent[1] && extent[0] >= extent[2] ? 0 : extent[1] >= extent[2] ? 1 : 2
    const degenerate = extent[axis] < 1e-7

    if (count <= LEAF_SIZE || (degenerate && count <= MAX_LEAF)) {
      nodes[base + 3] = start
      nodes[base + 7] = (index + 1) * 16 + count
      return 1
    }

    // con centroidi tutti coincidenti l'ordine non conta: si divide a metà comunque
    if (!degenerate) {
      order.subarray(start, end).sort((a, b) => centroid[a * 3 + axis] - centroid[b * 3 + axis])
    }
    const mid = (start + end) >> 1
    const size = 1 + build(start, mid) + build(mid, end)
    nodes[base + 3] = 0
    nodes[base + 7] = (index + size) * 16
    return size
  }

  if (triCount > 0) build(0, triCount)

  const geo = new Float32Array(triCount * 12)
  const albedo = new Float32Array(triCount * 4)
  for (let i = 0; i < triCount; i += 1) {
    const t = order[i]
    const src = t * 9
    const dst = i * 12
    geo[dst] = p[src]
    geo[dst + 1] = p[src + 1]
    geo[dst + 2] = p[src + 2]
    geo[dst + 3] = scene.roughness[t]
    geo[dst + 4] = p[src + 3]
    geo[dst + 5] = p[src + 4]
    geo[dst + 6] = p[src + 5]
    geo[dst + 7] = scene.metalness[t]
    geo[dst + 8] = p[src + 6]
    geo[dst + 9] = p[src + 7]
    geo[dst + 10] = p[src + 8]
    geo[dst + 11] = 0

    const c = scene.colors
    albedo[i * 4] = (c[src] + c[src + 3] + c[src + 6]) / 3
    albedo[i * 4 + 1] = (c[src + 1] + c[src + 4] + c[src + 7]) / 3
    albedo[i * 4 + 2] = (c[src + 2] + c[src + 5] + c[src + 8]) / 3
    albedo[i * 4 + 3] = 0
  }

  return { geo, albedo, nodes: Float32Array.from(nodes), triCount, nodeCount: nodes.length / 8 }
}
