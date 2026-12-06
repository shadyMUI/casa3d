export type MaterialKey =
  | 'intonaco-bianco'
  | 'intonaco-caldo'
  | 'legno-chiaro'
  | 'legno-scuro'
  | 'gres-grigio'
  | 'marmo'
  | 'tessuto-grigio'
  | 'metallo'

export type Bucket = 'matte' | 'satin' | 'metal'

export interface Finish {
  label: string
  color: string
  roughness: number
  metalness: number
  /** raggruppa i materiali in pochi batch di rendering (meno draw call) */
  bucket: Bucket
}

export const FINISHES: Record<MaterialKey, Finish> = {
  'intonaco-bianco': { label: 'Intonaco bianco', color: '#eceae5', roughness: 0.92, metalness: 0.0, bucket: 'matte' },
  'intonaco-caldo': { label: 'Intonaco caldo', color: '#e3d7c6', roughness: 0.9, metalness: 0.0, bucket: 'matte' },
  'legno-chiaro': { label: 'Legno chiaro', color: '#c7a077', roughness: 0.62, metalness: 0.0, bucket: 'satin' },
  'legno-scuro': { label: 'Legno scuro', color: '#7a5636', roughness: 0.55, metalness: 0.0, bucket: 'satin' },
  'gres-grigio': { label: 'Gres grigio', color: '#9b9b98', roughness: 0.35, metalness: 0.0, bucket: 'satin' },
  marmo: { label: 'Marmo', color: '#dedbd4', roughness: 0.18, metalness: 0.0, bucket: 'satin' },
  'tessuto-grigio': { label: 'Tessuto grigio', color: '#8f949c', roughness: 0.95, metalness: 0.0, bucket: 'matte' },
  metallo: { label: 'Metallo satinato', color: '#b8bcc2', roughness: 0.32, metalness: 0.75, bucket: 'metal' },
}

export const MATERIAL_KEYS = Object.keys(FINISHES) as MaterialKey[]

export function finishOf(key: string | undefined): Finish {
  if (key && key in FINISHES) return FINISHES[key as MaterialKey]
  return FINISHES['intonaco-bianco']
}
