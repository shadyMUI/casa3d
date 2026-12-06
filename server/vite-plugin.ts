import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Connect, Plugin } from 'vite'
import { MAX_IMAGE_BYTES, recognizePlan, RecognizeError } from './recognize'
import type { RecognizeResponse } from '../src/shared/plan-reading'

/**
 * L'API dell'AI dentro il server di Vite (`npm run dev` e `npm run preview`):
 *
 *   POST /api/recognize   riconoscimento con ANTHROPIC_API_KEY
 *
 * La chiave arriva da .env (ANTHROPIC_API_KEY) e resta nel processo Node: Vite espone
 * al browser solo le variabili VITE_*, e questa non lo è.
 */
export function recognizeApi(getKey: () => string | undefined): Plugin {
  let busy = false

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(body))
  }

  const readBody = (req: IncomingMessage, limit: number) =>
    new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > limit) {
          reject(new RecognizeError('Immagine troppo grande (oltre 8 MB).', 413))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })

  /** niente chiamate da altri siti verso il credito dell'utente */
  const sameOrigin = (req: IncomingMessage) => {
    const origin = req.headers.origin
    return !origin || origin === `http://${req.headers.host}`
  }

  const recognize = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Usa POST.' })
    if (!sameOrigin(req)) return send(res, 403, { ok: false, error: 'Origine non ammessa.' })
    if (busy) return send(res, 429, { ok: false, error: 'C\'è già un riconoscimento in corso.' })

    busy = true
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })

    void (async () => {
      try {
        const body = JSON.parse(await readBody(req, Math.ceil(MAX_IMAGE_BYTES * 1.4))) as { image?: unknown }
        if (typeof body.image !== 'string') throw new RecognizeError('Manca l\'immagine.', 400)
        const result = await recognizePlan(body.image, getKey(), controller.signal)
        send(res, 200, result satisfies RecognizeResponse)
      } catch (error) {
        if (error instanceof RecognizeError) send(res, error.status, { ok: false, error: error.message })
        else if (error instanceof SyntaxError) send(res, 400, { ok: false, error: 'Richiesta non valida.' })
        else {
          console.error('[recognize]', error)
          send(res, 500, { ok: false, error: 'Errore interno durante il riconoscimento.' })
        }
      } finally {
        busy = false
      }
    })()
  }

  const handler: Connect.NextHandleFunction = (req, res, next) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path === '/api/recognize') return recognize(req, res)
    return next()
  }

  return {
    name: 'casa3d-recognize-api',
    configureServer(server) {
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler)
    },
  }
}
