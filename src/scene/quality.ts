/**
 * Risoluzione adattiva: la manopola dei pixel.
 * Il livello T0/T1/T2 (luci, ombre, materiali) è un'altra manopola, in lighting.ts.
 */

export interface QualitySnapshot {
  scale: number
  changed: boolean
  averageMs: number
}

const LEVELS = [1, 0.85, 0.7, 0.55]

export class AdaptiveQuality {
  private level = 0
  private samples: number[] = []
  private goodFrames = 0
  private lastAverage = 16
  private readonly budget: number

  constructor(budgetMs: number) {
    this.budget = budgetMs
  }

  get scale(): number {
    return LEVELS[this.level]
  }

  get levelIndex(): number {
    return this.level
  }

  reset(): void {
    this.level = 0
    this.samples = []
    this.goodFrames = 0
    this.lastAverage = 16
  }

  /** Registra il tempo di un frame renderizzato e restituisce la scala da usare. */
  push(frameMs: number): QualitySnapshot {
    const clamped = Math.max(1, Math.min(120, frameMs))
    this.samples.push(clamped)
    if (this.samples.length > 30) this.samples.shift()
    const average = this.samples.reduce((sum, value) => sum + value, 0) / this.samples.length
    this.lastAverage = average

    let changed = false
    const canLower = this.level < LEVELS.length - 1
    const canRaise = this.level > 0

    if (this.samples.length >= 20 && average > this.budget * 1.25 && canLower) {
      this.level += 1
      this.samples = []
      this.goodFrames = 0
      changed = true
    } else if (average < this.budget * 0.6 && canRaise) {
      this.goodFrames += 1
      if (this.goodFrames >= 120) {
        this.level -= 1
        this.goodFrames = 0
        this.samples = []
        changed = true
      }
    } else {
      this.goodFrames = 0
    }

    return { scale: LEVELS[this.level], changed, averageMs: this.lastAverage }
  }
}

export function frameBudgetMs(touch: boolean): number {
  // 60 fps su desktop, 30 fps onesto su telefono
  return touch ? 33 : 16.7
}
