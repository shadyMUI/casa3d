import type { PlanReading, RecognizeRequest, RecognizeResponse } from '../shared/plan-reading'

/**
 * Chiamata al riconoscimento AI. La foto è un data URL e va al server dell'app
 * (Vite in sviluppo/preview, Worker quando è pubblicata): la chiave del servizio
 * AI non passa mai di qui.
 */

export interface RecognizeResult {
  reading: PlanReading
  model: string
  elapsedMs: number
}

export class RecognizeClientError extends Error {}

const UNREACHABLE =
  'Il riconoscimento AI ha bisogno del server dell\'app: avvia `npm run dev` (o apri la versione pubblicata). Aprendo il file statico non c\'è un backend a cui inviare la foto.'

export async function recognizeImage(dataUrl: string, signal: AbortSignal): Promise<RecognizeResult> {
  const body: RecognizeRequest = { image: dataUrl }
  let response: Response
  try {
    response = await fetch('/api/recognize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch {
    if (signal.aborted) throw new RecognizeClientError('Riconoscimento annullato.')
    throw new RecognizeClientError(UNREACHABLE)
  }

  let payload: RecognizeResponse | null = null
  try {
    payload = (await response.json()) as RecognizeResponse
  } catch {
    // un server statico risponde con l'HTML della pagina: non è un errore di rete
    if (signal.aborted) throw new RecognizeClientError('Riconoscimento annullato.')
    throw new RecognizeClientError(
      response.status === 404 ? UNREACHABLE : `Il server ha risposto ${response.status} senza dati leggibili: riprova.`,
    )
  }

  if (!payload || typeof payload !== 'object') throw new RecognizeClientError(UNREACHABLE)
  if (!payload.ok) throw new RecognizeClientError(payload.error || 'Riconoscimento non riuscito.')
  return { reading: payload.reading, model: payload.model, elapsedMs: payload.elapsedMs }
}
