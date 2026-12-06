import type { ModelPart, ModelSize } from '../lib/model-library'

/**
 * Misura di un modello importato senza trascinare three nel bundle principale.
 *
 * Solo il viewer ha three nel suo grafo: qui si registra la sua funzione di misura,
 * e chi importa un file (la libreria, l'import di progetto) la usa attraverso questo
 * registro. Se il viewer non c'è ancora, la misura resta sconosciuta (1×1×1) e viene
 * corretta al primo caricamento del modello.
 *
 * Il registro sta su `globalThis`, non in una variabile di modulo: in sviluppo Vite
 * può servire lo stesso file due volte (con `?t=` dopo un aggiornamento a caldo) e
 * due istanze separate non si vedrebbero.
 *
 * `parts` sono i file citati da un .gltf multiparte (.bin, texture): il misuratore li
 * risolve per nome, altrimenti il caricamento fallirebbe sui riferimenti relativi.
 */

export type ModelMeasurer = (
  data: ArrayBuffer,
  parts?: ModelPart[],
) => Promise<{ size: ModelSize; unitScale: number }>

interface Registry {
  measurer: ModelMeasurer | null
}

const registry: Registry = ((globalThis as { __casa3dMeasure?: Registry }).__casa3dMeasure ??= { measurer: null })

export function registerModelMeasurer(fn: ModelMeasurer): void {
  registry.measurer = fn
}

/**
 * Misura un modello. Se il modulo del viewer non è ancora stato caricato (per esempio
 * si importa un mobile in vista 2D, prima di aver mai aperto il 3D), lo carica ora:
 * è l'unico che ha three, e così non se ne spedisce una seconda copia. Un file rotto lancia.
 */
export async function measureModelData(
  data: ArrayBuffer,
  parts?: ModelPart[],
): Promise<{ size: ModelSize; unitScale: number } | null> {
  let measurer = registry.measurer
  if (!measurer) {
    try {
      await import('./viewer')
    } catch {
      return null
    }
    measurer = registry.measurer
  }
  if (!measurer) return null
  return measurer(data, parts)
}
