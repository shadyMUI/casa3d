// Finestra desktop di Casa 3D.
//
// L'app è un build statico di Vite (HTML + chunk + wasm dei decoder): qui viene servita
// da un protocollo interno `app://`, non da file://, così IndexedDB, moduli ES, worker e
// i decoder wasm hanno un'origine vera e funzionano come nel browser.

const { app, BrowserWindow, protocol, net, shell, Menu } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')

const APP_DIR = path.join(__dirname, 'app')
const ENTRY = path.join(APP_DIR, 'index.html')

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
])

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

async function serve(request) {
  const url = new URL(request.url)
  // l'AI gira su un server Node (chiave in .env): nel pacchetto desktop non c'è
  if (url.pathname.startsWith('/api/')) {
    return json(503, {
      ok: false,
      error:
        "Il riconoscimento AI ha bisogno del server dell'app (chiave in .env). In questa versione desktop il passo AI è disattivato: il resto funziona normalmente.",
    })
  }

  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
  const file = path.join(APP_DIR, path.normalize(rel))
  if (!file.startsWith(APP_DIR)) return new Response('Forbidden', { status: 403 })

  try {
    const data = await fs.readFile(file)
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    return new Response(data, { headers: { 'Content-Type': type } })
  } catch {
    // niente rotte lato client oggi, ma una pagina mancante non deve diventare un 404 muto
    try {
      const fallback = await fs.readFile(ENTRY)
      return new Response(fallback, { headers: { 'Content-Type': MIME['.html'] } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0b0c10',
    title: 'Casa 3D',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })

  win.once('ready-to-show', () => win.show())

  // i link esterni si aprono nel browser, la finestra resta sull'app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) {
      event.preventDefault()
      if (/^https?:/i.test(url)) void shell.openExternal(url)
    }
  })

  void win.loadURL('app://casa3d/index.html')
}

app.whenReady().then(() => {
  // la cache HTTP non serve: i file stanno su disco, ma i wasm dei decoder restano indifferenti
  protocol.handle('app', (request) => serve(request))
  Menu.setApplicationMenu(null)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// net è usato solo su richieste http; tenuto per chiarezza delle dipendenze future
void net
