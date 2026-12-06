import { create } from 'zustand'

/** 'auto' = vista d'insieme calcolata; 'view' = la stessa inquadratura della vista 3D */
export type PhotoFraming = 'auto' | 'view'

interface PhotoState {
  open: boolean
  busy: boolean
  framing: PhotoFraming
  /** campioni scelti a mano (64–512); null = quelli proposti dal dispositivo */
  samples: number | null
  /** incrementato da "Scatta di nuovo": riavvia il render senza chiudere l'overlay */
  run: number
  openPhoto: () => void
  closePhoto: () => void
  rerun: () => void
  setBusy: (busy: boolean) => void
  setFraming: (framing: PhotoFraming) => void
  setSamples: (samples: number | null) => void
}

export const usePhoto = create<PhotoState>((set) => ({
  open: false,
  busy: false,
  framing: 'auto',
  samples: null,
  run: 0,
  openPhoto: () => set((s) => ({ open: true, run: s.run + 1 })),
  closePhoto: () => set({ open: false }),
  rerun: () => set((s) => ({ run: s.run + 1 })),
  setBusy: (busy) => set({ busy }),
  setFraming: (framing) => set({ framing }),
  setSamples: (samples) => set({ samples }),
}))
