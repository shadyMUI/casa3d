/**
 * Foto "realistica" (T3): il viewer cattura qui la scena in coordinate mondo,
 * il path tracer la riceve già piatta (triangoli + materiali + luci area).
 * Modulo di soli tipi: importarlo non aggiunge KB al chunk principale.
 */

export interface PhotoCamera {
  position: [number, number, number]
  target: [number, number, number]
  fovDeg: number
}

export interface PhotoScene {
  /** 9 float per triangolo: p0, p1, p2 in metri, spazio mondo */
  positions: Float32Array
  /** 9 float per triangolo: colore lineare per vertice (media = albedo della faccia) */
  colors: Float32Array
  /** 1 float per triangolo */
  roughness: Float32Array
  /** 1 float per triangolo */
  metalness: Float32Array
  triCount: number
  /** 12 float per luce: centro + emissione, u, v (quad area) */
  lights: Float32Array
  lightCount: number
  camera: PhotoCamera
  bounds: { width: number; depth: number; height: number }
}
