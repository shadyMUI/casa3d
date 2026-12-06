/** Normalizza la foto della planimetria prima di usarla: meno memoria, meno VRAM, localStorage salvo. */

export const MAX_PLAN_SIDE = 2000
export const PLAN_JPEG_QUALITY = 0.82

export interface NormalizedImage {
  dataUrl: string
  width: number
  height: number
  bytes: number
}

export async function normalizePlanImage(file: File, maxSide = MAX_PLAN_SIDE): Promise<NormalizedImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Serve un\'immagine (JPG o PNG). I PDF arrivano in una fase successiva: fai uno screenshot o esporta la pianta come immagine.')
  }

  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Il browser non riesce a elaborare l\'immagine.')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()

  const dataUrl = canvas.toDataURL('image/jpeg', PLAN_JPEG_QUALITY)
  const bytes = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4)

  return { dataUrl, width, height, bytes }
}
