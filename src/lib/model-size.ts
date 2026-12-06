/**
 * Normalizzazione dell'ingombro di un modello importato.
 *
 * Sta in un modulo a sé perché la usa anche l'import dei file di progetto: così il
 * lettore dei modelli (`model-import.ts`, con i suoi messaggi e il parsing del glTF)
 * resta in un chunk caricato solo quando si importa davvero un modello.
 */

/** oltre questo si presume che il file sia in centimetri (o comunque sproporzionato) */
const SANITY_MAX = 8
/** misure plausibili per un mobile, in metri */
const MIN_SIDE = 0.15
const MAX_SIDE = 5

/** riporta un ingombro grezzo a una misura da mobile (metri, lato più lungo ≤ 5 m) */
export function normalizeSize(raw: { width: number; depth: number; height: number }): {
  width: number
  depth: number
  height: number
} {
  let unitScale = 1
  const longest = Math.max(raw.width, raw.depth, raw.height)
  if (longest > SANITY_MAX) unitScale = longest > 80 ? 1 / 100 : 1 / longest

  let { width, depth, height } = {
    width: raw.width * unitScale,
    depth: raw.depth * unitScale,
    height: raw.height * unitScale,
  }
  const biggest = Math.max(width, depth, height)
  if (biggest > MAX_SIDE) {
    const shrink = MAX_SIDE / biggest
    width *= shrink
    depth *= shrink
    height *= shrink
  } else if (biggest > 0 && biggest < MIN_SIDE) {
    const grow = MIN_SIDE / biggest
    width *= grow
    depth *= grow
    height *= grow
  }
  const round = (value: number) => Math.round(value * 100) / 100
  return { width: round(width), depth: round(depth), height: round(height) }
}
