import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { PlanReadingSchema, type PlanReading, type RecognizeResponse } from '../src/shared/plan-reading'

/**
 * Riconoscimento della planimetria con Claude (vision + output strutturato).
 * Gira solo sul server: la chiave non arriva mai al browser. È una funzione pura
 * rispetto all'ambiente, così la usano sia il middleware di Vite (sviluppo e
 * preview locale) sia un Worker su Sites.
 */

export const RECOGNIZE_MODEL = 'claude-opus-5-5'
/** il data URL della foto normalizzata (≤ 2000 px, JPEG ~0,3–1 MB) sta largo qui dentro */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

const SYSTEM_PROMPT = `Sei un tecnico che ridisegna planimetrie di case in formato vettoriale.
Ricevi l'immagine di una planimetria: può essere un CAD, una pianta stampata, una foto storta di un foglio o un disegno a mano libera con linee tremolanti. Devi descrivere con precisione quello che c'è disegnato, nel formato richiesto.

Coordinate: usa SEMPRE coordinate normalizzate dell'immagine, da 0 a 1000. Origine in alto a sinistra, x verso destra (1000 = bordo destro), y verso il basso (1000 = bordo inferiore). Non convertire in metri: la scala la calcola il programma dalle quote che riporti.

Muri:
- un elemento per ogni tratto rettilineo di muro, lungo la LINEA D'ASSE (a metà dello spessore), da angolo ad angolo;
- NON interrompere un muro dove c'è una porta o una finestra: il muro continua, l'apertura si riporta a parte;
- gli estremi di muri che si toccano devono avere le stesse coordinate (angoli e incroci a T);
- exterior = true per il perimetro esterno della casa (di solito più spesso);
- nei disegni a mano interpreta l'intenzione: una linea tremolante quasi orizzontale è un muro orizzontale.

Aperture: per ogni porta, finestra o passaggio senza porta, i due stipiti (x1,y1)-(x2,y2) sulla linea d'asse del muro che la ospita. Porte: simbolo ad arco o anta; finestre: linee doppie o tratto sottile nel muro esterno; passaggio: varco senza simbolo.

Stanze: per ogni ambiente un punto al centro, l'etichetta scritta (o dedotta dagli arredi se non c'è) e il tipo. declaredArea solo se sulla pianta sono scritti i m².

Arredi: solo quelli disegnati, come riquadro allineato agli assi (due angoli opposti) e rotationDeg (0, 90, 180, 270) = verso in cui guarda il lato frontale (0 = verso il basso dell'immagine, poi in senso orario). Tipi: divano, poltrona, letto, tavolo, sedia, armadio, cucina (piano cottura/lavello/mobili cucina), frigo; tutto il resto (sanitari, vasca, doccia, scrivania…) = altro.

Quote: ogni misura scritta (es. "3.40", "340", "3,40 m", "12 mq" no: quelli sono aree) con il valore in METRI (340 cm → 3.4) e i due estremi del tratto che misura (le frecce o i trattini della linea di quota, oppure il muro a cui si riferisce).

confidence: da 0 a 1, quanto sei sicuro di ciascun elemento. Sii onesto: in un disegno a mano confuso usa valori bassi.
Se l'immagine non è una planimetria, imageKind = "non_planimetria" e liste vuote.
notes: in italiano, brevemente, cosa non sei riuscito a leggere o cosa è ambiguo.`

const USER_PROMPT = 'Ridisegna questa planimetria: muri, aperture, stanze, arredi e quote, secondo le istruzioni.'

/** Errore con messaggio pronto per l'utente e codice HTTP da restituire. */
export class RecognizeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

function parseDataUrl(image: string): { mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image)
  if (!match) throw new RecognizeError('Immagine non valida: serve un JPG, PNG o WebP.', 400)
  const bytes = Math.floor((match[2].length * 3) / 4)
  if (bytes > MAX_IMAGE_BYTES) throw new RecognizeError('Immagine troppo grande per il riconoscimento (oltre 8 MB).', 413)
  return { mediaType: match[1] as 'image/jpeg' | 'image/png' | 'image/webp', data: match[2] }
}

export async function recognizePlan(
  image: string,
  apiKey: string | undefined,
  signal?: AbortSignal,
): Promise<Extract<RecognizeResponse, { ok: true }>> {
  if (!apiKey) {
    throw new RecognizeError(
      'Riconoscimento AI non configurato: manca ANTHROPIC_API_KEY nel file .env del progetto (sul server, mai nel browser).',
      503,
    )
  }
  const { mediaType, data } = parseDataUrl(image)
  const client = new Anthropic({ apiKey, maxRetries: 2 })
  const started = Date.now()

  let message: Anthropic.Message
  try {
    // streaming: con pensiero adattivo e una pianta ricca la risposta può essere lunga
    const stream = client.messages.stream(
      {
        model: RECOGNIZE_MODEL,
        max_tokens: 64000,
        system: SYSTEM_PROMPT,
        output_config: { effort: 'high', format: zodOutputFormat(PlanReadingSchema) },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
              { type: 'text', text: USER_PROMPT },
            ],
          },
        ],
      },
      { signal },
    )
    message = await stream.finalMessage()
  } catch (error) {
    if (signal?.aborted) throw new RecognizeError('Riconoscimento annullato.', 499)
    if (error instanceof Anthropic.AuthenticationError) {
      throw new RecognizeError('La chiave ANTHROPIC_API_KEY non è valida o è stata revocata.', 502)
    }
    if (error instanceof Anthropic.PermissionDeniedError) {
      throw new RecognizeError('La chiave non ha accesso al modello di riconoscimento.', 502)
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new RecognizeError('Troppe richieste o credito esaurito sull\'account Anthropic: riprova tra poco.', 429)
    }
    if (error instanceof Anthropic.BadRequestError) {
      throw new RecognizeError(`Richiesta rifiutata dal servizio AI: ${error.message}`, 502)
    }
    if (error instanceof Anthropic.APIConnectionError) {
      throw new RecognizeError('Servizio AI non raggiungibile: controlla la connessione.', 502)
    }
    if (error instanceof Anthropic.APIError) {
      throw new RecognizeError(`Errore del servizio AI (${error.status ?? 'n/d'}): riprova.`, 502)
    }
    throw error
  }

  if (message.stop_reason === 'refusal') {
    throw new RecognizeError('Il servizio AI ha rifiutato questa immagine.', 422)
  }
  if (message.stop_reason === 'max_tokens') {
    throw new RecognizeError('Pianta troppo complessa per una sola lettura: prova a ritagliarla.', 422)
  }

  const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
  let reading: PlanReading
  try {
    reading = PlanReadingSchema.parse(JSON.parse(text))
  } catch {
    throw new RecognizeError('Risposta del servizio AI non leggibile: riprova.', 502)
  }
  if (reading.imageKind === 'non_planimetria') {
    throw new RecognizeError('L\'immagine non sembra una planimetria.', 422)
  }

  return { ok: true, reading, model: message.model, elapsedMs: Date.now() - started }
}
