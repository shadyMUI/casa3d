# Casa 3D

**Dalla foto di una planimetria a una casa in 3D, arredata e illuminata.** Ricalchi i muri in scala, arredi gli ambienti con mobili veri, accendi le luci e ottieni una fotografia con il path tracer. Gira nel browser e come **app desktop per Windows**, senza account e senza cloud.

![Una stanza arredata in Casa 3D, resa con il path tracer](site/img/hero.jpg)

**[⬇ Scarica per Windows](https://github.com/shadyMUI/casa3d/releases/latest)** · Windows 10/11 a 64 bit · ~98 MB · nessun runtime da installare

---

## Cosa fa

- **Pianta** — carichi un JPG/PNG della planimetria (anche una foto storta di un foglio) e la usi come carta da lucido sotto il disegno.
- **Disegno in scala** — due click su una parete nota, poi i muri a catena con snap a 25 cm e 15°, quote live, porte e finestre agganciate al muro giusto.
- **Arredi** — otto arredi parametrici e i tuoi modelli glTF (anche multiparte `.gltf`+`.bin`+texture, compressi Draco/meshopt/KTX2), alla loro misura reale.
- **Cataloghi online** — ~250 modelli realistici **CC0** di [Poly Haven](https://polyhaven.com/models) da cercare e scaricare dentro l'app, con avanzamento e anteprima.
- **Materiali e luci** — intonaco, legno, gres, tessuto, metallo; illuminazione a livelli che si adatta al dispositivo (da "essenziale" a "presentazione" con IBL, ombre morbide e tone mapping).
- **Foto realistica** — path tracing progressivo che accumula campioni e restituisce un PNG 1536×960. Non è tempo reale: è il pulsante "rendering" quando la casa è pronta.
- **Riconoscimento AI (opzionale)** — un modello di visione legge muri, aperture, stanze e arredi dal disegno; il codice raddrizza, allinea, salda e calcola la scala, e la bozza si controlla prima di applicarla.

## Scarica e installa

1. Apri le **[release](https://github.com/shadyMUI/casa3d/releases/latest)** e scarica `Casa3D-Setup-0.2.0.exe`.
2. Esegui l'installer: scegli la cartella, crea le scorciatoie, fine.
3. L'installer **non è firmato** con un certificato commerciale: al primo avvio SmartScreen può chiedere *Ulteriori informazioni → Esegui comunque*.

In alternativa l'app è una **PWA**: `npm run dev` → <http://127.0.0.1:5180> e usa *Installa* nella barra degli indirizzi di Chrome/Edge. Su Android/iPhone: *Aggiungi a schermata Home*.

## Avviare dal codice

```bash
git clone https://github.com/shadyMUI/casa3d.git
cd casa3d
npm install
npm run dev      # http://127.0.0.1:5180
npm run check    # TypeScript
npm run build    # build di produzione in dist/
npm run preview  # serve dist/ su http://127.0.0.1:5181
```

Requisiti: Node 20+ e npm. Nessuna variabile d'ambiente obbligatoria: l'app funziona completamente offline, tranne i cataloghi online e il riconoscimento AI.

### Installer Windows (Electron)

```bash
npm run build                     # la build che finisce nel pacchetto
cd desktop && npm install && npm run pack
# → ../release/Casa3D-Setup-0.2.0.exe
```

`desktop/` è un guscio Electron minimo: carica la build di Vite su un protocollo interno `app://` (così IndexedDB, moduli ES e i wasm dei decoder hanno un'origine vera), apre i link esterni nel browser e risponde `503` alle API che richiedono il server.

### Riconoscimento AI (facoltativo)

```bash
cp .env.example .env   # poi metti ANTHROPIC_API_KEY
```

La chiave resta nel processo Node (`npm run dev` / `npm run preview` espongono `POST /api/recognize`): non finisce mai nel bundle. Senza chiave il passo AI dice cosa manca e il resto dell'app funziona.

### Landing page

`site/index.html` è la pagina di presentazione (statica, nessun build): aprila con un server statico qualsiasi.

## Come è fatto

```
src/
  ui/            pannelli (Pianta, Scala, Arredi, Presentazione, Foto)
  scene/         viewer three.js: luci a livelli, materiali, path tracer
  lib/           import glTF, libreria modelli, cataloghi Poly Haven, progetto
  state/         documento e storico (zustand)
server/          API di riconoscimento per dev/preview (Claude vision)
desktop/         guscio Electron + configurazione electron-builder
site/            landing page statica (HTML + CSS + immagini)
```

- **React 19 + TypeScript + Vite**, rendering con **three.js**, stato con **zustand**.
- Il primo chunk resta sotto i **90 KB** gzip; viewer (161 KB), GLTFLoader, KTX2, il path tracer e il catalogo si caricano solo quando servono.
- Progetto e modelli vivono nel browser (`localStorage` per il documento, IndexedDB per i byte dei modelli); export/import in un `.json` leggibile con i modelli incorporati.

## Privacy

Nessun account. I progetti restano sul computer: `localStorage` per il documento, IndexedDB per i modelli. L'unica cosa che esce è la foto della planimetria, e solo se chiedi il riconoscimento AI con la tua chiave. I modelli del catalogo si scaricano dal CDN di Poly Haven.

## Documentazione

- [`docs/diario-di-sviluppo.md`](docs/diario-di-sviluppo.md) — note di sviluppo: cosa è stato misurato, i test end-to-end, i numeri dei chunk.
- [`ARCHITETTURA.md`](ARCHITETTURA.md) — com'è fatto dentro: decisioni, moduli, illuminazione a livelli, path tracer.

## Stato

Progetto portfolio. Cose che mancano o sono parziali: più piani, computo metrico, export `.gltf`/`.obj` della scena, cataloghi oltre Poly Haven, firma dell'installer.
