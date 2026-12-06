/**
 * Libreria dei modelli 3D importati (glTF/GLB).
 *
 * Vive in IndexedDB e non in localStorage: un mobile in glTF pesa da centinaia di KB
 * a qualche MB, e localStorage si ferma a ~5 MB per tutto il progetto. Il progetto
 * `.json` tiene solo `{ id, name }`; i byte restano qui (e viaggiano nell'export).
 *
 * Un `.gltf` può essere multiparte (.bin + texture accanto): le parti stanno accanto
 * al file principale nella stessa scheda, così il modello è autoconsistente.
 */

export interface ModelSize {
  width: number
  depth: number
  height: number
}

/** un file che il .gltf cita (buffer o immagine), con il percorso come scritto nel glTF */
export interface ModelPart {
  path: string
  mime: string
  data: ArrayBuffer
}

export interface ModelInfo {
  id: string
  name: string
  /** ingombro reale in metri, misurato dal bounding box del file */
  size: ModelSize
  /** byte totali: file principale + .bin + texture */
  bytes: number
  addedAt: number
}

export interface StoredModel extends ModelInfo {
  mime: string
  data: ArrayBuffer
  /** .bin e texture di un .gltf multiparte */
  parts?: ModelPart[]
}

const DB_NAME = 'casa3d-models'
const STORE = 'models'
const DB_VERSION = 1

export class ModelStorageError extends Error {}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new ModelStorageError('Questo browser non ha IndexedDB: impossibile salvare i modelli.'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(new ModelStorageError('Impossibile aprire la libreria dei modelli (spazio o modalità privata).'))
  })
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = fn(tx.objectStore(STORE))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new ModelStorageError('Operazione sulla libreria dei modelli non riuscita.'))
  })
}

const partsBytes = (model: StoredModel): number =>
  (model.parts ?? []).reduce((sum, part) => sum + part.data.byteLength, 0)

const info = (model: StoredModel): ModelInfo => ({
  id: model.id,
  name: model.name,
  size: model.size,
  bytes: model.data.byteLength + partsBytes(model),
  addedAt: model.addedAt,
})

export async function listModels(): Promise<ModelInfo[]> {
  const db = await openDb()
  try {
    const all = await run<StoredModel[]>(db, 'readonly', (store) => store.getAll() as IDBRequest<StoredModel[]>)
    return all.map(info).sort((a, b) => a.addedAt - b.addedAt)
  } finally {
    db.close()
  }
}

export async function getModel(id: string): Promise<StoredModel | null> {
  const db = await openDb()
  try {
    const found = await run<StoredModel | undefined>(db, 'readonly', (store) => store.get(id) as IDBRequest<StoredModel | undefined>)
    return found ?? null
  } finally {
    db.close()
  }
}

export async function saveModel(input: {
  name: string
  mime: string
  data: ArrayBuffer
  size: ModelSize
  parts?: ModelPart[]
  id?: string
}): Promise<ModelInfo> {
  const db = await openDb()
  try {
    const model: StoredModel = {
      id: input.id ?? crypto.randomUUID(),
      name: input.name.slice(0, 60) || 'Modello',
      mime: input.mime,
      data: input.data,
      ...(input.parts?.length ? { parts: input.parts } : {}),
      size: input.size,
      bytes: 0,
      addedAt: Date.now(),
    }
    model.bytes = model.data.byteLength + partsBytes(model)
    await run(db, 'readwrite', (store) => store.put(model))
    return info(model)
  } finally {
    db.close()
  }
}

export async function deleteModel(id: string): Promise<void> {
  const db = await openDb()
  try {
    await run(db, 'readwrite', (store) => store.delete(id))
  } finally {
    db.close()
  }
}
