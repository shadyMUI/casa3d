import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { useProject } from './state/project'
import './styles.css'

// strumento di misura e debug locale (solo in sviluppo): permette di leggere
// e pilotare lo stato senza passare dall'interfaccia
if (import.meta.env.DEV) {
  ;(window as unknown as { __casa3dStore?: typeof useProject }).__casa3dStore = useProject
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// PWA: rende l'app installabile (Chrome/Edge: «Installa app», finestra propria, voce di menu)
// e tiene il guscio dell'editor disponibile senza rete. Solo nel build: in sviluppo il service
// worker impacchetterebbe i moduli di Vite e l'aggiornamento a caldo.
// Fuori da http(s) il service worker non esiste (installer desktop su `app://`).
if (import.meta.env.PROD && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // niente service worker (file statico, browser vecchio): l'app funziona lo stesso
    })
  })
}
