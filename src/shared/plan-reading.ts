import { z } from 'zod'

/**
 * Lettura AI di una planimetria: quello che il modello vede nella foto, in
 * coordinate dell'immagine normalizzate 0–1000 (origine in alto a sinistra,
 * x verso destra, y verso il basso; 1000 = bordo destro / inferiore).
 *
 * Il modello NON produce metri né geometria pulita: quello lo fa il codice
 * (src/lib/plan-cleanup.ts), che raddrizza, allinea, salda e calcola la scala.
 * Così gli errori tipici di un modello di visione (coordinate approssimate,
 * angoli storti di qualche grado) si correggono in modo deterministico.
 *
 * Il client importa solo i tipi (`import type`): zod resta sul server.
 */

const Segment = {
  x1: z.number(),
  y1: z.number(),
  x2: z.number(),
  y2: z.number(),
}

export const ROOM_KINDS = [
  'soggiorno',
  'cucina',
  'camera',
  'bagno',
  'corridoio',
  'ingresso',
  'studio',
  'ripostiglio',
  'balcone',
  'altro',
] as const

/** stesse chiavi del catalogo arredi (src/lib/catalog.ts) + "altro" */
export const FURNITURE_KINDS = [
  'divano',
  'poltrona',
  'letto',
  'tavolo',
  'sedia',
  'armadio',
  'cucina',
  'frigo',
  'altro',
] as const

export const PlanReadingSchema = z.object({
  /** che cosa è l'immagine: se non è una planimetria il resto va ignorato */
  imageKind: z.enum(['cad', 'stampata', 'disegno_a_mano', 'foto_di_carta', 'non_planimetria']),
  /** linee d'asse dei muri, da angolo ad angolo, senza interromperli sulle aperture */
  walls: z.array(
    z.object({
      ...Segment,
      exterior: z.boolean(),
      confidence: z.number(),
    }),
  ),
  /** porte, finestre e passaggi: i due stipiti, sul muro che li ospita */
  openings: z.array(
    z.object({
      type: z.enum(['door', 'window', 'passage']),
      ...Segment,
      confidence: z.number(),
    }),
  ),
  /** stanze: etichetta letta (o dedotta) e un punto al loro interno */
  rooms: z.array(
    z.object({
      label: z.string(),
      kind: z.enum(ROOM_KINDS),
      x: z.number(),
      y: z.number(),
      /** m² scritti sulla pianta, se ci sono */
      declaredArea: z.number().nullable(),
      confidence: z.number(),
    }),
  ),
  /** arredi disegnati: riquadro allineato agli assi + verso dello schienale/testata */
  furniture: z.array(
    z.object({
      kind: z.enum(FURNITURE_KINDS),
      ...Segment,
      /** 0 = lato "di fronte" verso il basso dell'immagine, poi 90/180/270 in senso orario */
      rotationDeg: z.number(),
      confidence: z.number(),
    }),
  ),
  /** quote scritte: valore in metri e i due estremi del tratto misurato */
  dimensions: z.array(
    z.object({
      text: z.string(),
      meters: z.number(),
      ...Segment,
    }),
  ),
  /** dubbi o difficoltà, in italiano, per l'utente */
  notes: z.string(),
})

export type PlanReading = z.infer<typeof PlanReadingSchema>
export type RoomKind = (typeof ROOM_KINDS)[number]

/** corpo della richiesta a POST /api/recognize */
export interface RecognizeRequest {
  /** data URL JPEG/PNG della pianta normalizzata (≤ 2000 px) */
  image: string
}

export type RecognizeResponse =
  | { ok: true; reading: PlanReading; model: string; elapsedMs: number }
  | { ok: false; error: string }

