# Casa 3D

Foto di una planimetria → casa 3D arredabile. Gira nel browser e come app desktop con installer Windows. Per persone normali: niente account, nessun abbonamento e nessun upload da fare per forza; il progetto vive nel `localStorage`. L'unica cosa che esce dal computer è la foto, e solo se chiedi il riconoscimento AI (sotto).

## Comandi

```bash
cd planimetria3d
npm install
npm run dev      # http://127.0.0.1:5180
npm run check    # TypeScript (tsc --noEmit)
npm run build    # typecheck + build di produzione

# installer Windows (.exe, NSIS)
cd desktop && npm install && npm run pack   # → planimetria3d/release/Casa3D-Setup-0.2.0.exe
```

## Landing page

`site/index.html` è la pagina di presentazione (in stile Discord: hero, funzioni, passi, galleria, privacy, download).
È statica — nessun build, nessuna dipendenza — e si apre così com'è:

```bash
node -e "require('http').createServer((q,s)=>require('fs').createReadStream('site'+(q.url==='/'?'/index.html':q.url)).pipe(s)).listen(5182)"
# oppure servila con qualunque server statico
```

Il pulsante **Scarica per Windows** punta a `site/download/Casa3D-Setup-0.2.0.exe`: `desktop/scripts/pack.mjs` copia lì l'installer appena costruito. Le immagini in `site/img/` sono ritagli delle schermate vere dell'app (path tracing incluso), non mockup.

## Installer Windows (Electron)

`desktop/` è un guscio Electron minimo: nessuna logica dell'app, solo una `BrowserWindow` che serve `dist/` su un protocollo interno `app://` (non `file://`, così IndexedDB, moduli ES, worker e wasm dei decoder hanno un'origine vera).

- `desktop/main.cjs` — finestra 1380×880, menu nascosto, link esterni nel browser; `/api/*` risponde 503 con un messaggio chiaro (l'AI ha bisogno del server con la chiave, non c'è nel pacchetto).
- `desktop/scripts/pack.mjs` — copia `../dist` in `desktop/app/`, prende l'icona della PWA e lancia `electron-builder --win nsis`.
- Installer **NSIS** per Windows x64: cartella di installazione scegliibile, scorciatoia sul desktop e nel menu Start, disinstallazione. Non è firmato: SmartScreen chiede conferma al primo avvio.

## Installarla dal browser (PWA)

L'app è una **PWA**: si installa dal browser, senza installer e senza Electron — la stessa esperienza dell'app di Discord (finestra propria, icona nel menu Start, nessuna barra degli indirizzi).

- **Chrome / Edge su PC**: apri l'app (`npm run dev` → `http://127.0.0.1:5180`, oppure il build con `npm run preview` → `http://127.0.0.1:5181`) e usa l'icona **Installa** nella barra degli indirizzi, o menu ⋮ → *Installa Casa 3D*. Windows crea la voce nel menu Start.
- **Android / iPhone**: menu del browser → *Aggiungi a schermata Home*.
- **Senza rete**: editor, 3D, materiali e foto realistica girano nel browser e restano nella cache; il progetto vive in `localStorage`. Il **riconoscimento AI ha bisogno di una chiave** sul server e senza rete lo dice, invece di fallire in silenzio.
- **Come è fatto**: `public/manifest.webmanifest` (nome, icone, `display: standalone`) e `public/sw.js` (service worker: guscio e asset in cache, mai le `/api/*`). La registrazione avviene **solo nel build** (`import.meta.env.PROD`), così in sviluppo non interferisce con l'aggiornamento a caldo di Vite. Per invalidare la cache dopo un aggiornamento si cambia `VERSION` in `sw.js`.
- **Su `file://` non si installa**: il service worker richiede http(s) o localhost, quindi serve `npm run dev` / `npm run preview` (o la versione pubblicata).

Il riconoscimento AI è facoltativo e usa una **chiave** `ANTHROPIC_API_KEY` in `.env` (`cp .env.example .env`): senza chiave l'app funziona lo stesso, il passo AI dice cosa manca. In nessun caso la chiave finisce nel bundle.

## Cosa fa (M0)

1. **Pianta** — carichi JPG/PNG; l'immagine viene ridotta a 2000 px lato lungo e ricompressa (~300–600 KB) prima di essere usata.
2. **Scala** — due click su una parete di cui conosci la lunghezza, poi scrivi i metri veri: muri, arredi e foto si riscalano insieme.
3. **Altezze** — soffitto, porte, finestre (default 2,70 / 2,10 / 0,90 + 1,40).
4. **Muri** — disegno a catena (ogni click aggiunge un muro che parte dalla fine del precedente), snap a 25 cm sui vertici (anello verde) e a 15°, quota e angolo live sul muro in disegno; chiudendo su un vertice la catena finisce. Agli angoli i muri si raccordano (niente tacca sullo spigolo esterno). Seleziona un muro (in pianta basta cliccarci entro 8 px) per lunghezza, spessore, altezza, materiale, porte e finestre; accorciandolo, le sue aperture si riadattano.
5. **Arredi** — 8 arredi parametrici (con cuscini, braccioli, gambe, ante, maniglie) e i **modelli 3D importati** (`.glb`/`.gltf`): aggiungi, trascina sul pavimento (il mobile resta agganciato al punto preso, non salta), ruota, duplica, ridimensiona.

## Modelli 3D esterni (glTF/GLB)

Nella **Libreria** degli arredi, sotto gli 8 arredi di serie, c'è *Importa modello .glb / .gltf*:

- **glTF 2.0**, fino a 25 MB (file principale + `.bin` + texture).
- **Un file o una selezione multipla**: va bene un `.glb` da solo, ma anche il formato tipico dei modelli scaricati dal web — `.gltf` + `.bin` + immagini (`tessuto.png`, `textures/legno.jpg`). L'input accetta più file: si selezionano insieme al `.gltf` e l'app risolve i **riferimenti relativi del `.gltf`** su quelli (per percorso e poi per nome), senza conversioni a mano in `.glb` e senza andare a cercare niente su disco o in rete. Se un file citato manca, l'errore lo dice per nome (`Mancano i file … citati dal .gltf`) e non viene salvato nulla. Se la selezione contiene due `.gltf`/`.glb` diversi, l'import si ferma con un messaggio chiaro.
- **Modelli compressi: supportati**. Draco (`KHR_draco_mesh_compression`), meshopt (`EXT_meshopt_compression`) e texture KTX2/Basis (`KHR_texture_basisu`) si importano come gli altri: i tre decoder sono quelli di three, emessi da Vite come asset statici a parte (`draco_decoder` 0,29 MB, `basis_transcoder` 0,53 MB di wasm) e scaricati **solo** quando arriva un modello che li usa, quindi non entrano né nel primo chunk né nel viewer. Un formato che il loader non conosce resta un errore esplicito in console.
- **Misura vera**: il file viene letto una volta, se ne ricava l'ingombro dal bounding box e il modello entra in casa alla sua misura (euristica per i file in centimetri, limiti 0,15–5 m per lato). Da lì si sposta e si scala con le maniglie come ogni altro mobile; il progetto memorizza solo `{ id, name }`, non i byte.
- **Dove stanno i byte**: in IndexedDB (`casa3d-models`), non in `localStorage` e non nel progetto — anche `.bin` e texture di un multiparte, che restano allegati al modello. Il modello si carica **dopo** il primo disegno: fino ad allora c'è un segnaposto grigio della misura giusta, e trascinamento e selezione funzionano subito. Se l'import avviene prima che il 3D sia mai stato aperto, l'app carica al volo il modulo del viewer solo per misurare (three sta lì, in una copia sola).
- **Nel file di progetto**: l'export `.json` incorpora in base64 i modelli che la casa usa — file principale **e** parti — (fino a 20 MB complessivi), così il file si apre intero su un altro computer; oltre quella soglia esporta senza e lo dice. All'import i modelli tornano in IndexedDB e la loro misura viene rimisurata dal file.
- **Nel 3D e nella foto**: i modelli sono mesh vere (materiali PBR, texture, ombre, riflessi) con selezione/trascinamento, e il path tracer le include nella foto realistica; lì il tracer non campiona le UV, quindi usa la tinta media della texture invece del bianco.
- **Licenze**: i modelli che importi restano tuoi; l'app non ne distribuisce nessuno.

### Cataloghi online (Poly Haven, CC0)

Sotto l'import c'è **+ Cataloghi online (Poly Haven, CC0)**: si apre un pannello con ~250 modelli per interni (mobili, soprammobili, lampade, piante, elettrodomestici) con miniatura, ricerca e un pulsante **Aggiungi**. Un click scarica il modello e lo mette in libreria e in casa, alla misura reale, come se l'avessi importato a mano.

- **Perché Poly Haven**: modelli **CC0** (uso commerciale libero, nessuna attribuzione obbligatoria), fotogrammetrici quindi realistici, e un'API pubblica senza chiavi con `Access-Control-Allow-Origin: *` — il browser scarica direttamente dal loro CDN, senza server nostro di mezzo.
- **Come funziona il download**: `src/lib/polyhaven.ts` chiede `/v2/files/<id>`, che elenca `.gltf`, `.bin` e texture con URL e peso; scarica i file in ordine mostrando l'avanzamento (`progress`) e li passa a `readModelFiles` come se fossero una selezione manuale. Il `.gltf` multiparte non serve convertirlo.
- **Qualità**: 1K (leggero, una poltrona ~750 KB) o 2K (più dettaglio, alcuni MB). Oltre 25 MB il catalogo rifiuta il modello con un messaggio, come per l'import.
- **Dove finiscono**: IndexedDB, come gli altri modelli; il progetto `.json` li incorpora se sono in casa.
- **Senza rete** il pannello lo dice; il resto dell'app continua a funzionare con i modelli già salvati.
- **Nell'installer desktop**: l'app pacchettizzata serve la pagina da `app://` e non dichiara nessuna `Content-Security-Policy`, quindi le `fetch` verso `api.polyhaven.com` e `dl.polyhaven.org` (CORS `*`) passano senza dover aprire un `connect-src`. Verificato dal vivo nella finestra Electron: catalogo, ricerca, *Aggiungi* fino al **100%** di 2,6 MB, modello in scena a **0,82 × 0,99 × 1,02 m**, 8.916 triangoli, texture 1024 px, nessun errore in console.
- **Prova dal vivo** (questa macchina): catalogo aperto in ~1 s (253 modelli), ricerca «arm chair» → 2 risultati, *Aggiungi* su **Arm Chair 01** → 5 file, 751 KB, `progress` 0→100%, import in **0,85 × 0,77 × 1,07 m**, 5.626 triangoli, texture 1024 px, visibile in 3D con legno e tessuto.
- **Powered by**: la landing e il pannello citano Poly Haven; i modelli restano CC0.

### Prova end-to-end del multiparte (questa macchina)

Modello di prova generato apposta: `poltrona-multi.gltf` (1.774 B) + `poltrona-multi.bin` (1.680 B) + `tessuto.png` (406 B, motivo a quadri 128×128), 6 facce, 24 triangoli, ingombro 0,80 × 0,90 × 0,80 m.

- import dall'input file della Libreria con i tre file insieme → arredo **0,80 × 0,80 × 0,90 m** in casa, **3.860 B** salvati in IndexedDB (file + parti), materiale `MeshStandardMaterial` con `map` 128×128 in sRGB e pixel campionati (246,242,233 / 196,104,58 / 150,172,186) — la texture è davvero applicata;
- con il solo `.gltf` nella selezione l'import si ferma: *"Mancano i file poltrona-multi.bin, tessuto.png citati dal .gltf"*;
- picking dal canvas → torna l'id dell'arredo giusto (non un muro);
- **reload** della pagina → il modello si ricarica da IndexedDB con texture e misura, nessun errore in console;
- **export** → `.json` da 18 KB con le parti in base64 (`bin` 2.240 caratteri, `png` 544); `parseProjectFile` + `restoreProjectModels` ricostruiscono il modello con misura rimisurata e parti al loro posto;
- **foto T3** (24 campioni) completata senza errori con il modello dentro; il tracer non campiona le UV e usa la tinta media della texture.
- Chunk: primo **87,92 KB** gzip, `viewer` **161,01**, `model-import` **1,38** e `GLTFLoader` **13,64** caricati solo all'occorrenza.

### Prova dei modelli compressi (questa macchina)

Tre varianti dello stesso modello di prova, più un sample Khronos con texture KTX2:

- `poltrona-draco.glb` (**1.992 B**, `gltf-transform draco`) → arredo **0,80 × 0,80 × 0,90 m**, 24 triangoli, texture presente; decoder Draco richiesto a parte (`draco_wasm_wrapper.js` + `draco_decoder.wasm`);
- `poltrona-meshopt.glb` (**3.184 B**, `gltf-transform meshopt`) → 24 triangoli, texture e misura identiche;
- `AnisotropyBarnLamp` (sample Khronos *AnisotropyBarnLamp*, CC BY 4.0: `.gltf` + `.bin` + 4 `.ktx2`, **5.225.726 B**) importato con la selezione multipla → **10.203 triangoli**, misura **0,19 × 0,23 × 0,26 m**, texture base color **compressed** transcodificata in ASTC 4×4 (formato 36492) in sRGB, normal map KTX2, materiale `MeshPhysicalMaterial` con clearcoat/anisotropy/transmission del file. Il lampada a muro si vede con legno e metallo nella build di produzione, non solo in dev;
- **bug trovato e corretto**: `KTX2Loader` carica le immagini con il **proprio** `LoadingManager`, non con quello del parse, quindi i riferimenti relativi del `.gltf` finivano sulla radice del sito (404 silenziosi, modello senza texture). Ora `loadGltfScene` assegna il manager con i blob anche al `KTX2Loader` (`ktx2Loader.manager = manager`), e le texture arrivano;
- chunk dopo i decoder: primo **87,92 KB** gzip (invariato), `viewer` **161,01** (≤240), poi `KTX2Loader` **24,34**, `GLTFLoader` **13,64**, `meshopt` **7,26**, `DRACOLoader` **3,00**, `model-import` **1,38**: tutti fuori dal primo chunk;
- in **build** (non solo in dev) gli stessi tre modelli si caricano da IndexedDB con texture, misura e console pulita (l'anteprima servita da `vite preview` è la stessa `dist` pubblicata).

## Riconoscimento AI della pianta (M3, in parte)

Nel passo **Pianta**, sotto l'immagine caricata, c'è **Riconosci con AI**: un modello di visione legge il disegno (CAD, stampa, foto storta o disegno a mano) e il codice lo trasforma in una casa in metri.

- **Prima di applicare vedi il rapporto**: muri, aperture, arredi letti e proposti, stanze riconosciute, la scala con la sua provenienza (quote scritte → porte da 80 cm → stima), quante cose sono sotto il 60% di confidenza, le note del modello. Un click applica, uno scarta; `Ctrl+Z` riporta la casa com'era.
- **Cosa fa il codice, non il modello**: raddrizza i muri quasi orizzontali/verticali, allinea le facciate, salda angoli a L e a T, unisce i tratti interrotti da porte e finestre, ricava la scala, converte tutto in metri nella convenzione della foto e aggancia ogni apertura al muro che la ospita (`src/lib/plan-cleanup.ts`). Così gli errori tipici di un modello di visione si correggono in modo ripetibile, anche su un disegno a mano.
- **Il modello propone, il codice dispone**: la foto va al modello dal server (`POST /api/recognize`), che restituisce solo la lettura (coordinate 0–1000); `plan-cleanup` fa il resto — la bozza che vedi è quella.
- **Consenso e privacy**: la foto esce dall'app solo se spunti la casella, e va al fornitore del modello. L'app non la conserva: dal progetto resta solo la geometria.
- **Chiave e server**: `ANTHROPIC_API_KEY` in `.env`, letta solo da `server/recognize.ts`. `npm run dev` e `npm run preview` espongono `POST /api/recognize` (`server/vite-plugin.ts`): stessa origine, immagine ≤ 8 MB. Aprendo `dist/` come file statico il riconoscimento dice che serve il server — è voluto, quella è la ragione per cui la chiave non finisce nel browser.
- **Costo**: con la chiave ogni riconoscimento è una chiamata a pagamento sull'account della chiave. La bozza non è un computo: è un punto di partenza da correggere.

Due camere nella stessa scena: **Pianta** (ortografica, si disegna, con le quote di ogni muro) e **3D** (prospettica, si arreda). La foto resta sotto, in trasparenza, come carta da lucido.

**Progetto**: nome modificabile nella barra; **Esporta / Importa** `.json` (un `PlanDocument` in metri con le impostazioni dell'app; il file importato è validato campo per campo e l'import si annulla con `Ctrl+Z`). La foto della pianta non viaggia nel file.

**Annulla / Ripeti** a livello di documento: muri, aperture, arredi, altezze, materiali e scala. Un trascinamento è un passo solo; digitare "3,40" in un campo è un passo solo; aggiungere o togliere è sempre un passo a sé. Fino a 120 passi.

I campi numerici accettano la virgola, si possono svuotare e riscrivere (il valore passa al progetto solo quando è valido, il campo si colora se non lo è), `↑`/`↓` incrementano, `Invio` conferma, `Esc` ripristina. Cambiare le altezze di progetto aggiorna solo muri e aperture che le usavano ancora.

| Tasto | Cosa |
|---|---|
| `Ctrl+Z` / `Ctrl+Y` (o `Ctrl+Shift+Z`) | annulla / ripeti |
| `Esc` | annulla il muro in corso; un secondo `Esc` esce dal disegno |
| `Canc` | elimina la selezione |
| frecce (`Shift` = 50 cm) | spostano il mobile selezionato di 10 cm |
| `R` / `Ctrl+D` | ruota di 90° / duplica il mobile selezionato |
| `D` | pannello con fps, scala di risoluzione, draw call, triangoli, livello di qualità |

Durante la foto realistica l'editor è in pausa: nessun tasto modifica la scena sotto l'overlay.

## Qualità e illuminazione

| Livello | Cosa attiva |
|---|---|
| **T0 Essentials** | emisferica + direzionale, niente ombre, nessuna IBL, DPR 1×, MSAA spento (telefono / GPU vecchie) |
| **T1 Studio** | IBL procedurale (`RoomEnvironment` via PMREM, generata **una volta per renderer** e poi riusata), PBR, ombra 1024, MSAA 2×, DPR 1,5× |
| **T2 Presentazione** | IBL più intensa, ombra morbida 2048, **SSAO a metà risoluzione + bloom leggero**, MSAA 4×, DPR 2×, esposizione da catalogo |

Tone mapping **ACES** e conversione sRGB sono nel pass di composito per tutti i livelli; il render target resta HDR lineare (`HalfFloat`). L'IBL è procedurale: nessun HDRI da scaricare, e il PMREM si genera una volta sola anche cambiando livello (contatore visibile nel pannello `D`: `ibl PMREM ×1`).

Il livello parte dagli indizi del dispositivo (`WEBGL_debug_renderer_info`, core, RAM, touch) e **poi conta solo la misura**: la risoluzione adattiva (`quality.ts`) scende a 0,85 / 0,70 / 0,55 con isteresi e, se per **4 s (e almeno 12 frame)** i frame restano oltre 1,6× il budget **con la risoluzione già al minimo**, il viewer abbassa il tier (T2 → T1 → T0, al massimo due gradini) e ricostruisce luci e post; il pannello `D` mostra *declassato N per frame lenti*. Quando i frame tornano sotto l'80% del budget alla risoluzione piena per **8 s**, il livello risale di un gradino. Nel codice non c'è nessun `navigator.userAgent`: la GPU dà solo il punto di partenza.

**Mentre disegni resti a T1 al massimo, in tutti i passi** (pianta, scala, altezze, muri, arredi): SSAO, bloom, ombre morbide, MSAA 4× e DPR 2× non devono rallentare il lavoro sui muri. **T2 si ottiene solo scegliendo *Alta (presentazione)*** in Presentazione — non è mai un default; l'interruttore *Luci realistiche* accende o spegne IBL e materiali PBR (acceso: T1 su un dispositivo T2; spento: T0). In 3D le aperture danno su un cielo chiaro (una finestra nera sembra un buco), in pianta lo sfondo resta scuro.

## Foto realistica (T3) — path tracing progressivo

In *Presentazione* c'è **Foto realistica (path tracing)**: quando la casa è pronta, il pulsante apre una finestra che renderizza la scena con un path tracer scritto a mano in **WebGL2 puro** (nessuna dipendenza: il chunk non duplica three) e produce un **PNG scaricabile**.

- **Campioni garantiti**: il totale (512 a 1536×960 su T2, 256 a 1024×640 su T1) è il criterio di fine, non un timer; si può scegliere a mano fra **64 e 512** in *Presentazione → Campioni della foto*. L'anteprima si aggiorna a ogni frame, la barra mostra campioni, tempo trascorso e tempo rimasto; *Annulla* (o `Esc`) ferma tutto, *Scatta di nuovo* rifà la foto, il PNG prende il nome del progetto.
- **Inquadratura**: *Vista d'insieme* (calcolata perché tutta la casa entri nel fotogramma) oppure *Vista 3D attuale* (la foto ripete il punto di vista scelto orbitando).
- **Come è fatto**: i mesh della scena (muri con aperture, arredi, pavimento con materiale) vengono catturati in coordinate mondo, organizzati in una **BVH** (split mediano, foglie ≤ 4 triangoli) e impacchettati in texture float. Lo shader attraversa la BVH senza stack (preordine con indice di salto); i raggi d'ombra si fermano al primo ostacolo. Luci: quad area dalle aperture, luce diffusa dall'alto (la casa è in sezione), sole con ombre vere e NEE, luce indiretta a 5 rimbalzi.
- **Materiali nella foto**: albedo + roughness + metalness per triangolo, presi dalla finitura vera di ogni muro (il marmo a 0,18 riflette, l'intonaco a 0,90 no): riflesso di Fresnel per i dielettrici, riflesso colorato per i metalli.
- **Denoise guidato**: un G-buffer (normale, distanza, albedo del primo colpo) guida un filtro che lavora sull'illuminazione, non sul colore: i bordi fra superfici restano netti e le tinte dei mobili non sbordano sulle pareti. Il filtro è largo all'inizio e quasi nullo a fine render. Poi tone mapping ACES.
- **Carico GPU sotto controllo**: i campioni per frame seguono il **tempo GPU misurato** (timer query se il browser la espone, altrimenti la lettura sincrona di un pixel), con obiettivo ~30 ms per frame: l'interfaccia resta reattiva e si sta lontani dal reset del driver. Se il driver perde comunque il contesto, la foto si ferma con un messaggio chiaro. A scheda nascosta il render prosegue (più passate per tick).
- **Quando è spento non costa niente**: il tracer è un chunk separato caricato al click; a T3 spento l'editor non lo scarica e draw call, triangoli e fps restano quelli del livello in uso.
- **Su hardware non adatto resta disabilitato con il motivo**: niente WebGL2 o niente accumulo float, telefono/tablet, livello T0, oppure editor sotto i 20 fps misurati (`photoSupport()` in `device.ts`). Non è lo User-Agent a decidere.

## Misure reali (build attuale, questa macchina)

| Voce | Valore | Budget |
|---|---|---|
| Prima schermata (JS del primo chunk, gzip) | **87,91 KB** (+ CSS 3,11 + HTML 0,52) | ≤ 90 KB |
| Service worker + manifest + icone (PWA) | 2,4 KB `sw.js` + 0,6 KB manifest + 91 KB icone | fuori dal bundle: serviti da `public/`, il JS non cresce |
| Chunk 3D separato (`viewer`, gzip) | 160,41 KB | ≤ 240 KB |
| Loader glTF (`GLTFLoader`, gzip) | **13,63 KB** | caricato solo al primo modello importato |
| Lettore dei modelli (`model-import`, gzip) | **1,55 KB** | caricato solo quando si importa un modello |
| Chunk path tracer (`tracer`, gzip) | **9,22 KB** | caricato solo al click |
| Chunk riconoscimento (`PlanRecognizer`, gzip) | **7,35 KB** | caricato solo con una foto caricata; `zod` resta sul server (verificato: nessun chunk client lo contiene) |

Scena di misura: 5,2 × 4,2 m, 4 muri, 3 aperture, 10 arredi, 3 materiali, inquadratura fissa dall'interno; numeri da `viewer.benchmark(30)` con la pagina visibile.

| Livello | Draw call | Triangoli | DPR | Effetti | fps presentati |
|---|---|---|---|---|---|
| **T0** | 5 | 604 | 1× | nessuno | **180** |
| **T1** | 8 | 1.204 | 1× | ombre 1024 (il conteggio include la passata d'ombra) | **180–181** |
| **T2** | 19 | 2.414 | 1× | + prepass normali/profondità, SSAO, bright + 2 blur | **181** |

Latenza CPU di submit 0,03–0,05 ms per frame. Il monitor di questa macchina è 1×, quindi il tetto DPR 2× di T2 qui non si vede (il valore è nel pannello `D`).

| Foto T3 | Valore |
|---|---|
| 1536×960, 512 campioni | **3,3 s** (BVH + spp adattivo) |
| 1536×960, 128 campioni | 1,1 s |
| PNG prodotto | 1536×960, **807 333 byte** |

Il motore 3D sta in un chunk caricato solo quando serve: la prima schermata (upload) non scarica three.js. Il path tracer è un terzo chunk, caricato solo quando premi *Foto realistica*.

### Prova end-to-end della foto (scena: 4 muri, 3 aperture, 10 arredi, 2 materiali)

Costruita nell'app (5,2 × 4,2 m, porta + 2 finestre, divano, poltrona, letto, tavolo, 3 sedie, armadio, cucina, frigo; pavimento legno scuro, pareti intonaco caldo, un muro in marmo), poi *Presentazione → Foto realistica*:

- render completato in **3,3 s** a 1536×960 / 512 campioni (602 triangoli catturati), click reale sul pulsante; con **128 campioni** (scelti dalla select *Campioni della foto*) finisce in **1,1 s**;
- il PNG prodotto (lo stesso blob del link *Scarica PNG*, salvato in `photo-t3.png`) è di **1536×960 px, 807 333 byte**, aperto e controllato: angoli dei muri chiusi, ombre morbide di pareti e arredi sul pavimento in legno scuro, nessun rumore residuo, nessuna sbavatura di colore ai bordi;
- *Annulla* verificato a metà render: «116 / 512 campioni · 0,6 s · ~2,2 s rimasti» → «Render annullato.», pulsante riabilitato;
- **BVH verificata**: la stessa scena renderizzata con la BVH e con l'intersezione lineare (stessi semi casuali, 400×250, 32 campioni) dà **0 pixel diversi su 100.000**;
- a T3 spento: 8 draw call, 1.204 triangoli, come prima; nessuna richiesta di rete per il chunk `tracer` prima del click;
- su hardware non adatto il pulsante è disabilitato con il motivo, per esempio `photoSupport('T0', 60, false)` → *"GPU troppo modesta per il path tracing: la foto richiederebbe troppo tempo."*

Le misure di questa revisione sono state fatte con la pagina visibile (il pannello `D` mostra fps, draw call, triangoli, DPR, effetti e `ibl PMREM ×1`).

**Declassamento misurato, non simulato.** Con 40.000 mesh aggiunte alla scena (80.021 draw call, tutte disegnate, niente frustum culling) e *Alta* scelto a mano: T2 a **66,7 ms** per frame, la risoluzione adattiva scende a 0,55 in 4,2 s, poi **T1 a 8,1 s** (38,9 ms, post spento, MSAA 2×, ombre 1024, PMREM ancora ×1) e **T0 a 14,4 s** (31,4 ms, niente ombre né IBL). Ogni gradino scatta 4,0 s dopo che la risoluzione è arrivata al minimo, e ogni volta luci e post vengono ricostruiti. Tolto il carico: risalita a **T1 a 10,2 s** e **T2 a 18,2 s** con 5,6 ms per frame. I cinque passi di disegno restano tutti su T1 (verificati uno per uno), *Alta* dà T2, *Media* e *auto* danno T1.

## Mappa dei file

| File | Cosa |
|---|---|
| `src/scene/viewer.ts` | renderer, camere, controlli, picking, disegno, geometria fusa, render on-demand |
| `src/scene/quality.ts` | risoluzione adattiva con isteresi |
| `src/scene/device.ts` | stima del livello dispositivo (indizi) |
| `src/scene/lighting.ts` | i tre livelli di luce |
| `src/scene/materials.ts` | palette di 8 rifiniture |
| `src/scene/pathtrace/tracer.ts` | sessione di path tracing: G-buffer, accumulo progressivo, spp sul tempo GPU, export PNG (chunk separato) |
| `src/scene/pathtrace/shaders.ts` | GLSL: BVH senza stack, luci area + sole con ombre, Fresnel, rimbalzi, denoise guidato, tonemap |
| `src/scene/pathtrace/pack.ts` | triangoli → BVH → texture float per lo shader |
| `src/scene/pathtrace/types.ts` | contratto scena/camera fra viewer e tracer |
| `src/state/photo.ts` | stato dell'overlay foto (aperto / occupato / inquadratura) |
| `src/ui/PhotoTracer.tsx` | overlay: anteprima, barra campioni, Annulla, Scatta di nuovo, Scarica PNG |
| `src/state/project.ts` | store zustand: muri, aperture, arredi, calibrazione, undo/redo, autosave |
| `src/lib/geometry.ts` | snap, muri→box con aperture, giunti d'angolo, ingombro |
| `src/lib/project-file.ts` | export/import `.json` con validazione |
| `src/lib/catalog.ts` | arredi parametrici (struttura, cuscini, gambe, ante) |
| `src/lib/model-library.ts` | libreria dei modelli importati in IndexedDB (`casa3d-models`, con le parti `.bin`/texture) |
| `src/lib/model-size.ts` | normalizzazione dell'ingombro (euristica cm, limiti 0,15–5 m) |
| `src/lib/model-import.ts` | lettura di un `.glb`/`.gltf`, misura normalizzata, errori |
| `src/scene/model-measure.ts` | registro della misura: il viewer (che ha three) misura, la libreria chiede |
| `src/lib/image.ts` | normalizzazione della foto |
| `src/shared/plan-reading.ts` | cosa restituisce il modello (schema zod) e i tipi condivisi col client |
| `src/lib/plan-cleanup.ts` | lettura AI → casa in metri: raddrizza, allinea, salda, scala, aperture, arredi proposti |
| `src/lib/recognize-client.ts` | chiamata a `POST /api/recognize`, annullamento e messaggi d'errore |
| `src/ui/PlanRecognizer.tsx` | consenso, progresso, rapporto della bozza, applica/scarta (chunk su richiesta) |
| `server/recognize.ts` | riconoscimento con Claude: prompt, output strutturato, errori tradotti |
| `server/vite-plugin.ts` | `POST /api/recognize` dentro il server di Vite (dev e preview) |
| `src/ui/NumberField.tsx` | campo numerico digitabile (virgola, bozza, limiti) |
| `src/ui/*` | wizard, inspector, barra |

## Prossime fasi (dal piano)

- **M1** stanze chiuse con nome e area, IndexedDB per immagini grandi. (Quote dei muri, undo/redo ed export `.json` sono già fatti.)
- **M2** materiali per superficie (già presenti), export `.glb` e immagine, rifinitura touch.
- **M3** foto → muri automatico con correzione umana: **fatto** il riconoscimento (Claude vision + output strutturato, pulizia geometrica deterministica, rapporto della bozza) e i **modelli 3D esterni** (import glTF/GLB con misura reale, IndexedDB, export incorporato); manca la prova su 10 planimetrie reali.
- **M4** account, sync, link condivisibile (Freebuff Sites).
- **M5** (fatta) path tracing progressivo in WebGL2 + export PNG ad alta risoluzione.

## Limiti noti

- Un solo piano per casa (piani multipli in M1+).
- Solo immagini: i PDF vengono rifiutati con un messaggio esplicito.
- Niente stanze automatiche: i muri sono segmenti, le aree arrivano in M1.
- Il modello è "buono per arredare", non per un computo o una perizia.
- Il riconoscimento AI richiede il server e una chiave, e la foto esce dal computer: senza chiave l'endpoint risponde 503 spiegando cosa manca. In questa macchina non c'era una chiave, quindi la chiamata al modello non è stata eseguita: è verificata la pipeline (interfaccia, consenso, pulizia geometrica, applicazione annullabile) con una lettura sintetica.
- `localStorage` ha ~5 MB: la foto normalizzata ci sta, un progetto enorme con immagini grandi no (in M1 passa a IndexedDB).
- I modelli importati vivono nel browser (IndexedDB) e nel `.json` di progetto; l'export oltre 20 MB di modelli li lascia fuori. Un modello cancellato dalla libreria lascia il segnaposto al suo posto (e lo dice in console). I `.gltf` multiparte funzionano selezionando insieme `.gltf`, `.bin` e texture, e anche i compressi (Draco, meshopt, KTX2) entrano: il costo è di ~1,3 MB di asset statici (wasm dei decoder) scaricati solo al primo modello compresso.

## Nota

Questa cartella è dentro il repo di **Sollecita**, un altro progetto. Prima di M1 conviene spostarla in un repo separato.
