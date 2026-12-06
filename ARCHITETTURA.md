# Architettura v2 — "la casa in 3D, nel browser"

**Stato (dicembre 2026).** M0 implementato e misurato: wizard a 5 passi, muri con porte/finestre, arredi parametrici, autosave, risoluzione adattiva con upscale, livelli di luce T0/T1/T2 e palette materiali. **M5 fatta**: la "Foto realistica" (T3) è un path tracer progressivo in WebGL2 puro, in un chunk separato caricato al click, con export PNG. Numeri reali nel `README.md`; scelte di backend nella sezione 8.

Sostituisce il documento v1 (orientato al servizio B2B). Qui il prodotto è quello che mi hai descritto: **lo apre una persona normale**, carica la foto della pianta (o la disegna a mano), il programma gli chiede scala e altezze, costruisce il modello 3D, e da lì si aggiungono gli arredi — **tutto in 3D, senza passare da un editor 2D separato**.

Il contratto dei dati di v1 (`PlanDocument`) resta valido: cambia l'esperienza, non il modello geometrico.

---

## 1. Cosa deve fare

### 1.1 Il flusso in cinque passi

```
1. PIANTA     carico la foto/PDF della pianta (o disegno su un foglio bianco)
2. SCALA      indico una misura vera: "questa parete è 3,40 m"
3. ALTEZZE    soffitto, porte, finestre (una volta sola, con valori sensati già dentro)
4. MURI        ricalco i muri sopra la foto, cliccando due punti per muro
5. ARREDI     aggiungo i mobili, li sposto, giro, ridimensiono
```

Ogni passo spiega una cosa sola e ha un default. Il pulsante "avanti" non si blocca mai: chi non sa una misura salta e la aggiusta dopo.

### 1.2 Le due cose che rendono il prodotto usabile

- **La foto resta sotto, in trasparenza.** Nella vista Pianta l'immagine è un piano metrico sul pavimento: clicchi su un muro della foto e il muro 3D nasce lì. Non c'è da "convertire" niente a mano: il ricalco è geometricamente esatto.
- **Nessun editor separato.** La stessa scena ha due camere: ortografica dall'alto (Pianta, si disegna) e prospettica (3D, si guarda e si arreda). Stessi oggetti, stessa selezione, stesso inspector.

### 1.3 La foto automatica (opzionale, non obbligatoria)

`Carica la pianta` accetta:
1. **foto/scan/disegno** → bozza automatica: un modello di visione legge l'immagine, il codice la converte in muri, stanze, porte e finestre in metri (sezione 9);
2. **disegno manuale** → stesso `PlanDocument`, muri disegnati da te.

Sono due porte d'ingresso allo stesso documento, quindi l'editor e il 3D non sanno quale sia stata usata. Questo è ciò che permette di partire manuale (M0) e aggiungere l'AI dopo, senza riscrivere l'app.

---

## 2. Le decisioni che determinano la struttura

**D1 — 3D-first, ma si disegna dall'alto.** Disegnare muri in prospettiva è scomodo; disegnarli in una camera ortografica dentro la stessa scena 3D è comodo e non richiede un secondo motore di rendering. Un solo `three.js`.

**D2 — Locale-first.** Nessun account, nessun server, nessun upload nella prima versione: progetto in `localStorage` (poi IndexedDB), immagine inclusa come data URL. L'unica eccezione è il riconoscimento AI: opzionale, con consenso esplicito, e il resto dell'app funziona anche senza server. L'account serve quando vuoi ritrovare i progetti da un altro dispositivo, non per usare l'app.

**D3 — Tutto in metri, sempre.** I muri sono segmenti con linea d'asse + spessore + altezza; il click sulla scena restituisce già coordinate metriche perché il piano della foto è scalato in metri. La calibrazione cambia `pxPerMeter` e riscala la geometria esistente, così tutto resta allineato all'immagine.

**D4 — Arredi parametrici prima, cataloghi reali dopo.** Per un utente normale "divano 2×0,9×0,8" è sufficiente in M0; i modelli glTF dei brand richiedono licenze e accordi (e servono al modello B2B, non a questo).

**D5 — Il documento è la verità.** `PlanDocument` è serializzabile, versionabile ed esportabile (`.json`, e in M3 `.glb`). Nessuno stato vive solo nella scena three: la scena è una proiezione del documento.

---

## 3. Struttura dei file

```
planimetria3d/
├─ ARCHITETTURA.md            questo documento
├─ README.md                  comandi e stato
├─ index.html                 entry Vite
├─ vite.config.ts / tsconfig.json
├─ src/
│  ├─ main.tsx                boot + autosave
│  ├─ App.tsx                 layout: topbar, wizard, canvas, inspector
│  ├─ styles.css
│  ├─ shared/plan-model.ts    contratto PlanDocument (invariato da v1)
│  ├─ lib/
│  │  ├─ geometry.ts          snap, angoli, segmenti dei muri con le aperture
│  │  ├─ catalog.ts           arredi parametrici (pezzi, misure, colori)
│  │  ├─ model-library.ts     modelli importati in IndexedDB
│  │  ├─ model-import.ts      lettura file + misura normalizzata
│  │  └─ storage.ts           salvataggio/lettura progetto locale
│  ├─ state/project.ts        store zustand: stato + azioni + calibrazione
│  ├─ scene/
│  │  ├─ Scene.tsx            canvas, luci, camere, piano, foto sotto
│  │  ├─ Walls.tsx            muri estrusi con porte e finestre
│  │  ├─ model-measure.ts     registro della misura (three sta solo nel viewer)
│  │  ├─ Furniture.tsx        arredi, selezione e trascinamento
│  │  └─ DrawLayer.tsx        click-per-disegnare e click-per-calibrare
│  └─ ui/
│     ├─ Wizard.tsx           i cinque passi
│     └─ Inspector.tsx        proprietà di muro/mobile + libreria
├─ db/schema.sql              backend futuro (account, sync) — non usato in M0
├─ src/worker.js              API futura — non usata in M0
└─ public/                    asset statici
```

Dipendenza: `geometry.ts` e `state/project.ts` non importano né React né three. La geometria è testabile da sola e riutilizzabile sul server quando arriverà l'AI.

---

## 4. Stato e persistenza

Un solo store, una sola forma:

```ts
{ step, mode, tool, selection, draggingId,
  planImage, imageSize, pxPerMeter,
  heights: { wallHeight, doorHeight, windowSill, windowHeight },
  walls[], openings[], furniture[] }
```

- **autosave**: `subscribe` → debounce 500 ms → `localStorage['planimetria3d.project.v2']`, solo quando cambia un campo salvato (non selezione o hover). Il progetto si ricarica da solo all'apertura; l'avviso "spazio esaurito" sparisce appena un salvataggio torna a riuscire.
- **immagine**: data URL nel salvataggio. Oltre ~4 MB `localStorage` si rifiuta: in M2 si passa a IndexedDB con l'immagine come `Blob`.
- **undo**: fatto, a livello di documento (`walls`, `openings`, `furniture`, `heights`, `finishes`, `pxPerMeter`), non della scena. Lo store è immutabile, quindi ogni passo è un insieme di riferimenti, non una copia: 120 passi costano pochi KB. Un trascinamento è un passo; modifiche rapide dello stesso campo (< 700 ms) si fondono; aggiunte e cancellazioni sono sempre passi a sé. L'import `.json` è un passo come gli altri.
- **file di progetto**: `src/lib/project-file.ts` esporta un `PlanDocument` standard più le impostazioni dell'app (`casa3d`); in import ogni campo è validato e limitato (spessori, altezze, coordinate, id duplicati, aperture fuori dal muro).
- **modelli 3D importati**: i byte stanno in IndexedDB (`casa3d-models` / `models`), non nel progetto: il documento salva solo `{ id, name }` sull'arredo. L'export `.json` li incorpora in base64 (fino a 20 MB) e l'import li rimette nella libreria misurandoli di nuovo, così il file resta autonomo senza appesantire l'autosave.
- **cloud**: tabella `projects` su D1 + file su R2, quando ci sarà l'account. Lo schema attuale (`jobs`, `plan_revisions`) è del prodotto v1 e va riscritto in quel momento.

---

## 5. Geometria: come i muri diventano 3D

Un muro è `{ start, end, thickness, height }`. Per disegnarlo servono solo due cose:

- **rotazione**: `rotationY = -atan2(dz, dx)`, così il box locale X segue l'asse del muro;
- **aperture**: non servono operazioni CSG. Una porta divide il muro in *sinistra + architrave*; una finestra in *sinistra + davanzale + architrave + destra*. `wallBoxes()` restituisce la lista dei box da renderizzare. È la stessa matematica che serve per l'export `.glb` e per un eventuale computo.

- **giunti d'angolo** (`wallJoints()`): i box finiscono sulla linea d'asse, quindi due muri ad angolo lasciano una tacca vuota sullo spigolo esterno. Ad angolo retto il primo muro si allunga di mezzo spessore dell'altro e il secondo si accorcia di mezzo spessore del primo: lo spigolo si chiude senza facce sovrapposte (niente z-fighting fra materiali diversi). Angoli obliqui e nodi con 3+ muri: si allungano e basta.
- **aperture fuori dal muro** (muro accorciato, file importato): `wallBoxes()` le taglia sul muro o le ignora, e lo store le riporta dentro (`fitOpening`) quando cambia la lunghezza.

Snap: agli endpoint esistenti entro 25 cm, e a 15° quando non c'è un endpoint vicino. Senza snap, disegnare sopra una foto è frustrante e le stanze non chiudono mai. L'anteprima usa la stessa funzione del muro vero (`snapDraft()`), quindi quello che si vede mentre si disegna è quello che si ottiene.

Il viewer ricostruisce solo la parte di scena le cui dipendenze sono cambiate (confronto per riferimento sullo store immutabile): trascinare un mobile non ricostruisce i muri, selezionare non ricostruisce niente.

Distanze e aree: l'utente vede `lunghezza` nel pannello del muro e la può digitare. Le stanze chiuse automaticamente (rilevamento poligoni) sono **M2**: prima servono muri corretti.

---

## 6. Interazione

| Azione | Come |
|---|---|
| disegnare muri | click A → click B → click C… a catena (niente drag: funziona anche su touch); quota e angolo live; la catena finisce chiudendo su un vertice |
| calibrare | strumento "scala": click A → click B → digiti i metri veri (virgola accettata) → tutto si riscala |
| selezionare | click su muro o mobile; in pianta un muro si prende entro 8 px dalla linea d'asse |
| spostare un mobile | trascinamento sul piano, il mobile resta agganciato al punto preso |
| modificare | inspector: lunghezza, spessore, altezza, larghezza, profondità, rotazione, duplica |
| aggiungere porta/finestra | dal pannello del muro selezionato, al centro, con misure standard |
| annullare il disegno | `Esc` (il muro in corso), `Esc` di nuovo (esce dal disegno) |
| annullare / ripetere | `Ctrl+Z` / `Ctrl+Y`, pulsanti nella barra |

Vista Pianta: camera ortografica, `MapControls` (pan + zoom, rotazione disabilitata). Vista 3D: prospettica con `OrbitControls`. Il toggle conserva il documento, non l'inquadratura (accettabile in M0).

---

## 7. Stack

| Ambito | Scelta | Perché |
|---|---|---|
| Build | **Vite + TypeScript** | velocissimo, zero configurazione, un solo `npm run dev` |
| UI | **React 19** | l'inspector è un form con dipendenze: React è la scelta noiosa e giusta |
| Stato | **zustand** | store minuscolo, `subscribe` per l'autosave, niente boilerplate |
| 3D | **three.js + @react-three/fiber + drei** | scene dichiarative, `OrbitControls`/`MapControls`, raycast gratis |
| Geometria | **TypeScript puro** | testabile, riusabile lato server |
| Persistenza | **localStorage** → IndexedDB | nessun backend finché non serve un account |
| Foto → muri | **Claude** (vision + output strutturato) dietro un endpoint server (sezione 9) | legge anche i disegni a mano; la chiave resta sul server e la geometria la costruisce il nostro codice |
| Render "bello" | **Roomagen** (M4, opzionale) | dollhouse arredato a $0,20–0,25, se vuoi l'immagine da condividere |
| Export | `.json` subito, **`.glb`** in M3 | il `.glb` è ciò che rende il modello utilizzabile altrove |
| Account/sync | Freebuff auth + D1/R2 (M4) | solo quando il progetto deve seguirti tra dispositivi |

Nessun servizio obbligatorio, nessuna chiave API per M0–M2: l'app funziona offline.

**Come app installabile (PWA), non Electron.** L'app è già solo browser: un runtime da 100 MB non aggiungerebbe niente, e il path tracer ha bisogno del contesto WebGL della pagina, non di un processo Node. Con `public/manifest.webmanifest` (nome, icone 192 e 512 — la 512 vale anche da `maskable`, il disegno sta nell'80% sicuro —, `display: standalone`, colori del tema) e un service worker di ~2,4 KB (`public/sw.js`) Chrome ed Edge la installano da soli: finestra propria, icona nel menu Start, niente barra degli indirizzi. Strategia del service worker: guscio (`/`, `index.html`, manifest, icone) precaricato all'installazione; navigazione prima dalla rete e poi dalla cache, così online si vede subito la versione nuova; asset con hash nel nome presi dalla cache e messi in cache la prima volta che servono (i chunk pesanti, `viewer` e `tracer`, diventano disponibili offline quando li usi la prima volta); `/api/*` mai in cache, perché una risposta vecchia del riconoscimento sarebbe peggio di un errore chiaro. La registrazione avviene **solo nel build** (`import.meta.env.PROD`): in sviluppo il service worker impacchetterebbe i moduli di Vite e l'HMR. Verificato sul build: manifest servito, service worker `activated` e che controlla la pagina, cache `casa3d-v1` con guscio e asset, **reload con il server spento** che apre comunque l'app; sul dev server nessun service worker registrato.

---

## 8. Foto realistica (T3): backend scelto e perché

**Scelta: path tracer scritto a mano in WebGL2 puro** (`src/scene/pathtrace/`). Nessuna dipendenza nuova; `three` resta alla versione già bloccata nel `package-lock.json` (0.18x, quella del progetto) perché il tracer **non importa three**: prende solo triangoli, materiali e luci in coordinate mondo dal viewer. Il chunk `tracer` pesa 9,22 KB gzip e non duplica il motore 3D.

Alternative valutate e scartate:

- **`three-gpu-pathtracer` 0.0.29** (dic 2026): oggi è su WebGPU compute, il backend WebGL2 è in manutenzione, l'API WebGPU è dichiarata instabile e va bloccata una versione specifica di `three-mesh-bvh` che confligge con la nostra. Avrebbe aggiunto ~500 KB e un vincolo di versione su three, per una feature che si usa una volta a fine lavoro.
- **`@meimu/mutracer`** (WebGPU + fallback WebGL2, OIDN): denoiser e materiali OpenPBR ottimi, ma è un motore completo da integrare (asset, licenze, API in movimento). Per una scena di qualche migliaio di triangoli non ripaga.
- **WebGPU compute diretto**: la specifica non espone ray tracing; su questa macchina (ANGLE/D3D11) WebGL2 è la via più prevedibile.

Conseguenze tecniche:

- **BVH "threaded" senza stack** (`pack.ts`): nodi in preordine, ognuno con il box e l'indice di salto (primo nodo dopo il sottoalbero). Colpito il box si passa al nodo successivo, mancato si salta: l'indice cresce sempre, quindi il ciclo termina in al più N passi, senza stack locale né indirizzamento dinamico di array (la prima BVH con stack era stata scartata proprio per il traversal). Le componenti nulle della direzione usano un inverso grande ma finito (mai `Inf * 0 = NaN`). Verifica: la stessa scena con BVH e con intersezione lineare (`window.__photoLinear` in sviluppo), stessi semi, **0 pixel diversi su 100.000**. Risultato: 512 campioni a 1536×960 in 3,3 s (prima 10,3 s con l'intersezione lineare).
- **Raggi d'ombra any-hit**: si fermano al primo ostacolo, non cercano il più vicino.
- **Campioni per frame sul tempo GPU**, non CPU (le draw call sono asincrone: misurare la CPU faceva salire lo spp al massimo e rischiava il reset del driver su GPU deboli). Timer query se c'è, altrimenti `readPixels` di un pixel appena scritto; obiettivo ~30 ms per frame. Perdita del contesto gestita con un messaggio.
- **Denoise guidato da G-buffer** (normale, distanza, albedo del primo colpo, in MRT): si filtra l'illuminazione demodulata dall'albedo, con pesi su normale, profondità, albedo e luminanza relativa; la tolleranza scende con `1/√campioni`.
- **Accumulo in texture float** (`EXT_color_buffer_float`, fallback half float) con media progressiva: il numero di campioni è il criterio di fine, non un timer; annullabile; `preserveDrawingBuffer` per leggere i pixel e produrre il PNG senza dipendenze.
- **Materiali**: la palette passa come albedo + roughness + metalness per triangolo, presi dalla finitura di ogni muro (non dal gruppo di rendering: il marmo resta a 0,18). Nello shader: diffuso + riflesso di Fresnel (Schlick) per i dielettrici, pesato su `1 − roughness`, e riflesso colorato per i metalli; la luce diretta è campionata solo per la parte diffusa.
- **Gate**: `photoSupport()` in `device.ts` (WebGL2 + accumulo float, non touch, tier ≥ T1, fps misurati ≥ 20) decide; T3 spento non scarica niente e non tocca draw call, triangoli o fps. I campioni si scelgono fra 64 e 512 (default dal dispositivo): 512 a 1536×960 = 3,3 s, 128 = 1,1 s, PNG da 807 333 byte.

### Livelli in tempo reale (T0–T2) e composito

Il render ha due stadi: la scena va in un render target HDR (`HalfFloat`, MSAA 2× a T1 e 4× a T2) e un composito full-screen fa upscale 9 tap + sharpening, moltiplica l'occlusione ambientale, somma il bloom, applica **ACES** e converte in sRGB. Il renderer resta su `NoToneMapping`: il tone mapping sta nel composito, così la scena resta lineare.

A T2, e solo a T2, tre passate in più:

1. **prepass** con `overrideMaterial` che scrive in una texture half float le normali in vista e la profondità lineare in metri;
2. **SSAO a metà risoluzione**: 12 campioni emisferici (spirale aurea + rotazione per pixel), posizione in vista ricostruita dall'inversa della proiezione, controllo di intervallo a 0,9 m;
3. **bloom**: bright pass a un quarto di risoluzione (soglia 1,05 in HDR), due blur separabili, somma al 18%.

Nessuna dipendenza nuova: quattro shader full-screen, nessun `EffectComposer`, nessuna passata di three. Costo misurato sulla casa di prova (4 muri, 3 aperture, 10 arredi, 3 materiali, inquadratura fissa): T0 **5 draw call / 604 triangoli**, T1 **8 / 1.204** (la differenza è la passata d'ombra), T2 **19 / 2.414**; fps presentati **180 / 181 / 181**, latenza CPU di submit 0,03–0,05 ms.

Due trappole trovate e chiuse in questa revisione: (a) il composito girava mentre l'ultima blur lasciava `bloomA` come target attivo, quindi leggeva la texture su cui stava scrivendo — feedback loop, draw scartati e schermo nero; ora si torna a `setRenderTarget(null)` prima del composito. (b) al primo frame dopo la ricreazione dei target l'AO non era ancora calcolata e moltiplicava il colore per zero; ora `effectsReady` tiene AO e bloom spenti finché i target non hanno contenuto.

**DPR e livelli**: 1× a T0, 1,5× a T1, 2× a T2 (tetto, poi la risoluzione adattiva scende). In editing il tier è limitato a **T1 in ogni passo** (pianta, scala, altezze, muri, arredi): T2 si ottiene solo scegliendo *Alta (presentazione)*, mai come default.

Il declassamento è guidato dai frame veri (`trackTierHealth` in `viewer.ts`): si scarta solo un intervallo ≥ 1 s (pausa o scheda nascosta, non un frame lento), poi se per **4 s e almeno 12 frame** il tempo resta sopra 1,6× il budget **con la risoluzione adattiva già al minimo** si sale di un gradino su `autoDrop` (T2 → T1 → T0) e `sync()` ricostruisce luci e post. La risalita chiede 8 s di frame sotto l'80% del budget alla risoluzione piena; una scelta esplicita dell'utente (qualità o luci) azzera `autoDrop`.

Verifica del 6 dicembre: 40.000 mesh aggiunte alla scena (80.021 draw call, niente frustum culling) con *Alta* selezionato danno T2 a **66,7 ms**, T1 a **38,9 ms** a 8,1 s e T0 a **31,4 ms** a 14,4 s; tolto il carico la risalita arriva a T1 a 10,2 s e T2 a 18,2 s con 5,6 ms per frame. Nessun `navigator.userAgent` nel codice: `navigator.platform` compare solo per l'etichetta ⌘/Ctrl delle scorciatoie.

---

## 9. Riconoscimento AI della planimetria (M3, in parte)

**Perché due pezzi e non un solo prompt.** Un modello di visione legge bene *cosa* c'è e male *dove* al centimetro: coordinate approssimate, angoli storti di qualche grado, aperture non agganciate. Chiedergli direttamente metri e geometria pulita produce case plausibili ma non ripetibili. Quindi:

1. **Lettura** (`server/recognize.ts`): la foto normalizzata (JPEG ≤ 2000 px, data URL) va a Claude con output strutturato (`PlanReadingSchema`, zod) e un prompt che fissa la convenzione. Il modello restituisce solo elementi in coordinate normalizzate 0–1000 dell'immagine: muri sulla linea d'asse da angolo ad angolo (senza interromperli sulle aperture), aperture come coppia di stipiti, stanze con etichetta e un punto interno, arredi come riquadro + rotazione, quote scritte, confidenza per elemento. Nessun metro, nessuna scala.
2. **Pulizia** (`src/lib/plan-cleanup.ts`): ±10° → orizzontale/verticale; allineamento delle facciate (cluster pesati sulla lunghezza); saldatura degli estremi a L e a T entro 3,5%; unione dei tratti collineari interrotti da un'apertura; scala dalle quote scritte, altrimenti dalle porte (80 cm), altrimenti stima con confidenza 0,15; conversione in metri nella convenzione del viewer (**immagine centrata nell'origine, 1 m = `pxPerMeter` px**, così la bozza si sovrappone alla foto); aggancio di ogni apertura al muro più vicino con controllo di sovrapposizione; arredi tipici solo nelle stanze dove il disegno non ne ha.

**Un canale solo.** La lettura può arrivare da un'unica strada: `POST /api/recognize` sul server di Vite (dev e preview) con `ANTHROPIC_API_KEY` in `.env`. Il server MCP che leggeva la foto con l'abbonamento dell'utente è stato rimosso: il progetto si presenta come portfolio, senza passaggi che richiedano un abbonamento a un assistente. Senza chiave il passo AI risponde 503 spiegando cosa manca; il resto dell'app non ne ha bisogno.

**Fiducia e revisione.** Ogni elemento porta `meta.source: 'ai'` e `confidence`; il rapporto mostra quante cose stanno sotto 0,6 e perché la scala è quella. Applicare la bozza è **un passo solo di undo**: `Ctrl+Z` riporta la casa com'era. Il pulsante è bloccato se ci sono già muri, per non cancellare lavoro senza dirlo.

**Chiave, rete, privacy.** `ANTHROPIC_API_KEY` sta in `.env` e la legge solo il processo Node del middleware Vite (`POST /api/recognize`); al browser Vite espone solo le variabili `VITE_*`, e il client importa da `plan-reading.ts` unicamente tipi (quindi **zod non entra nel bundle**: verificato, nessun chunk client contiene zod). L'immagine lascia il computer solo dopo un consenso esplicito nell'interfaccia. L'endpoint accetta una richiesta alla volta, solo stessa origine, corpo ≤ 8 MB, e traduce gli errori del fornitore in messaggi azionabili (chiave assente → 503, chiave non valida → 502, credito/limite → 429, immagine troppo grande → 413).

**Perché non direttamente dal browser.** Con una chiave nel client chiunque la leggerebbe e spenderebbe il credito del proprietario. Per questo il riconoscimento non funziona aprendo `dist/` come file statico: serve il server (dev, preview, o un Worker con la stessa funzione). Il pacchetto client è un chunk caricato solo quando c'è una foto (7,35 KB gzip) e non tocca il budget della prima schermata.

---

## 10. Limiti tecnici da sapere

- **Un piano per progetto.** Più piani (scala, soppalco) sono la stessa struttura con `levels[]`, ma l'UX raddoppia: dopo.
- **Mobile**: il tocco va gestito senza hover (il preview del muro segue il dito, non il mouse). Da verificare in M2 su un telefono vero, non solo nel DevTools.
- **Prestazioni**: con muri a scatole e arredi parametrici si sta tranquillamente sotto i 1.000 oggetti. Il problema arriva con i modelli glTF dei mobili (draw call), non con la geometria della casa.
- **Accuratezza**: il modello è "buono per arredare", non per un computo o una perizia. Va detto nell'interfaccia, non solo nei termini.
- **Licenze**: i mobili parametrici sono tuoi; i cataloghi reali no.

---

## 11. Fasi

| Fase | Cosa | Criterio di uscita |
|---|---|---|
| **M0** (fatta) | wizard 5 passi, foto sotto, calibrazione, muri con porte/finestre, arredi parametrici, autosave | una planimetria reale diventa una casa arredata in < 10 minuti, senza istruzioni |
| **M1** (in parte) | stanze con nome e area, IndexedDB — già fatti: quote dei muri, undo/redo, export/import `.json` | stanze chiuse riconosciute; aree confrontabili con l'annuncio |
| **M2** | mobile (touch), materiali e pavimenti, luci/qualità, export `.glb` e immagine | usabile da telefono; il `.glb` si apre in un viewer esterno |
| **M3** (in parte) | foto → muri automatico con correzione umana, catalogo arredi glTF — **fatti**: Claude vision + output strutturato, pulizia geometrica deterministica, rapporto della bozza, arredi letti e proposti | già verificati interfaccia, consenso, geometria e applicazione annullabile; mancano la prova su 10 planimetrie reali (serve una chiave) e il catalogo glTF |
| **M4** | account, sync, condivisione del progetto via link | due dispositivi, stesso progetto; link apribile da chi non ha l'account |
| **M5** (fatta) | foto realistica T3: path tracer WebGL2 in chunk separato, accumulo garantito, denoise, PNG; campioni 64–512; gate su hardware misurato; T0/T1/T2 con IBL in cache, SSAO e bloom solo a T2 | su una casa con 4 muri, 3 aperture e 10 arredi la foto 1536×960 a 512 campioni finisce in 3,3 s e il PNG aperto mostra ombre e materiali; i tre livelli sono misurati a 180–181 fps presentati (vedi `README.md`) |

---

## 12. Rischi

1. **Il modello di ricavo consumer è il punto debole** (lo dice la tua stessa analisi: LTV 10–40 € contro CAC 150–500 €). La struttura tecnica qui è indipendente dal ricavo: la stessa app diventa il configuratore white-label per un rivenditore (W3) cambiando il catalogo e il logo. Tienilo aperto come piano B, non come ripiego.
2. **Input scadente**: planimetrie storte, a mano, con quote a penna. Per questo il disegno manuale non è un ripiego ma una funzione di primo livello: chi non ha una planimetria pulita deve poter comunque arrivare in 3D.
3. **La scala sbagliata rovina tutto**: se l'utente indica male la parete, ogni mobile è fuori misura. Mostrare sempre "1 m = …" accanto alla calibrazione e permettere di rifarla.
4. **Aspettative**: "foto → casa 3D identica" non esiste. La promessa onesta è "in 10 minuti hai una casa 3D plausibile e arredabile".
5. **Licenze dei mobili** quando arriveranno i cataloghi veri.

---

## 13. Modelli 3D esterni: dove si incastrano

Un mobile importato non è un arredo parametrico e non entra nel batch a vertici degli altri: è un **gruppo** con `userData.furnitureId`, così selezione, trascinamento e rotazione passano dallo stesso codice.

- **Byte in IndexedDB** (`casa3d-models`): i glTF pesano MB, `localStorage` non li tiene e l'autosave non deve trascinarseli. Nel documento resta `model: { id, name }`; la posizione, la rotazione e la misura restano quelle dell'arredo, quindi il progetto è ancora leggero e leggibile.
- **glTF multiparte**: un `.gltf` cita `.bin` e immagini con percorsi relativi. L'import legge la selezione di file, controlla che ci sia un solo `.gltf`/`.glb` e che ogni riferimento esterno abbia il suo file (`model-import.ts`), poi salva le parti accanto al file principale (`StoredModel.parts`). Al caricamento ogni parte diventa un **blob URL** e un `LoadingManager.setURLModifier` risolve lì i riferimenti del glTF: nessuna richiesta di rete, nessuna conversione in `.glb`, nessun file da mettere accanto all'app. Le parti viaggiano anche nell'export base64 del progetto.
- **Niente three nel chunk principale**: il misuratore sta in un registro su `globalThis` (`scene/model-measure.ts`); se il viewer non è ancora stato caricato, `measureModelData` importa il modulo del viewer al volo (dynamic import, nessuna seconda copia di three). Per questo la normalizzazione dell'ingombro è in `lib/model-size.ts`, separata dal lettore dei modelli: il lettore (e i suoi messaggi) resta in un chunk da 1,55 KB caricato solo quando si importa un modello.
- **Misura con three, in un posto solo**: il viewer è l'unico modulo con three nel grafo; registra la sua funzione di misura in `scene/model-measure.ts` (un registro su `globalThis`, così anche gli aggiornamenti a caldo non creano doppioni). La libreria legga il file e chiede la misura: nessun secondo import di three, che gonfierebbe i chunk (verificato: il chunk condiviso spariva e `three` tornava nel viewer, 159,91 KB).
- **Normalizzazione**: il modello viene centrato in x/z, appoggiato a terra e scalato sull'ingombro dichiarato; a ogni arredo si applica poi `item.size / model.size` per asse, come per gli arredi parametrici. Il path tracer riceve le sue mesh vere (geometrie, materiali del glTF), non il batch.
- **Decoder (Draco, meshopt, KTX2)**: un solo `GLTFLoader` per sessione, costruito alla prima richiesta e riusato; `DRACOLoader` e `meshopt` si agganciano subito, `KTX2Loader` alla prima scena 3D vera perché `detectSupport(renderer)` vuole il renderer (il primo modello può essere misurato prima che il canvas esista). I decoder non si spediscono a mano: `three` li referenzia con `new URL('../libs/…', import.meta.url)` e Vite li emette come asset hashati accanto ai chunk, scaricati solo quando un modello li usa (niente cartelle duplicate in `public/`). Il `LoadingManager` con i blob URL è per-parse: va assegnato **anche** al `KTX2Loader`, che carica le immagini con il proprio manager — altrimenti i riferimenti relativi finiscono sulla radice del sito e le texture spariscono senza errore evidente.
- **Cataloghi online**: `src/lib/polyhaven.ts` parla con l'API pubblica di Poly Haven (CC0, CORS `*`, nessuna chiave). L'elenco si chiede per categoria in parallelo (`/assets?t=models&c=…`, l'API non accetta liste) e si deduplica per id; `/v2/files/<id>` restituisce `data.gltf.<qualità>.gltf` con URL, peso e la mappa `include` dei file da scaricare (il `.bin` e le texture, con il path che il glTF cita). Il download produce dei `File` con quei path e li passa a `readModelFiles`: stessa strada dell'import manuale, quindi stessa misura, stessa IndexedDB, stesso export. Il modulo e il pannello (`ModelCatalog.tsx`) sono caricati con `import()`/`lazy`: ~3,6 KB in due chunk, fuori dal primo (88,09 KB gzip).
- **Ciclo di vita**: cache `Map<id, Object3D>`; i cloni non distruggono geometrie e materiali condivisi (`disposeGroup` salta i figli marcati `shared`); finché il file non è letto c'è un segnaposto della misura giusta; `modelRevision` fa ricostruire gli arredi quando un modello arriva.
- **File di progetto**: export con i modelli usati in base64 (cap 20 MB), import che li rimette in libreria; il resto del `.json` non cambia.

---

## 14. Pacchetto desktop, installer e landing (portfolio)

Il progetto si presenta come **portfolio**: niente abbonamenti e niente passaggi che richiedano un servizio a pagamento di terzi (il canale MCP con l'abbonamento dell'assistente è stato rimosso).

- **`desktop/`** — guscio Electron minimo: una `BrowserWindow` che carica `app://casa3d/index.html`; **nessuna CSP dichiarata**, quindi il catalogo Poly Haven funziona anche lì (le `fetch` verso l'API e il CDN passano; se un giorno si aggiunge una `Content-Security-Policy` va incluso `connect-src https://api.polyhaven.com https://dl.polyhaven.org https://cdn.polyhaven.com`). La build di Vite viene servita da un handler `protocol.handle('app')` che legge i file da `app/` (copia di `dist/`) e risponde con i MIME giusti — `application/wasm` compreso, altrimenti Draco e Basis non partono. Un'origine vera (`app://`) serve per IndexedDB, moduli ES e worker: `file://` li romperebbe. Le richieste `/api/*` rispondono `503` con un messaggio esplicito, perché l'AI ha bisogno del server Node con la chiave e nel pacchetto non c'è; il service worker non si registra fuori da http(s).
- **Installer** — `electron-builder` con target **NSIS** (x64): cartella scegliibile, scorciatoie, disinstallazione, `artifactName` `Casa3D-Setup-0.2.0.exe`. `scripts/pack.mjs` copia `dist/` in `app/`, prende l'icona della PWA e lancia il builder. Non è firmato: SmartScreen chiede conferma.
- **`site/`** — landing statica (una pagina HTML + un CSS + immagini ritagliate dalle schermate vere): hero, funzioni, tre passi, galleria, privacy, due pulsanti di download che puntano a `site/download/Casa3D-Setup-0.2.0.exe`. Nessun build, nessuna dipendenza: si serve con qualunque server statico.

## 15. Decisioni aperte

1. **Nome dell'app** (ora la cartella si chiama `planimetria3d`): serve prima di M2, quando il link si condivide.
2. **Foto automatica in M3 o subito?** Consiglio M3: prima il manuale deve essere piacevole, altrimenti l'AI copre un prodotto che non funziona.
3. **Un piano o più piani** già in M1? Un piano copre l'80% delle case italiane; i più piani costano il doppio in UX.
4. **Dove pubblicare**: Freebuff Sites (auth e hosting inclusi) o Cloudflare tuo con dominio. Riguarda M4.
