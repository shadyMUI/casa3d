import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { recognizeApi } from './server/vite-plugin'

export default defineConfig(({ mode }) => {
  // tutte le variabili di .env per il server (prefisso ''), lette a ogni richiesta:
  // al browser Vite espone comunque solo quelle VITE_*
  const key = () => process.env.ANTHROPIC_API_KEY || loadEnv(mode, process.cwd(), '').ANTHROPIC_API_KEY

  return {
    plugins: [react(), recognizeApi(key)],
    server: { host: '127.0.0.1', port: 5180 },
    build: { target: 'es2020', sourcemap: false },
  }
})
