/**
 * PlanDocument — il contratto geometrico di Planimetria3D.
 *
 * Regole:
 * - unità: metri. Assi: x/z sul piano, y in alto (come three.js e come gli provider).
 * - i muri sono segmenti di linea d'asse: l'estrusione è thickness × height lungo start→end.
 * - le aperture sono figlie del muro (hostWallId + offset): spostare il muro le sposta.
 * - ogni elemento generato dall'AI porta `meta`, così in editor si distingue AI da umano.
 *
 * Lo schema è volutamente allineato 1:1 all'output di Sketch2Space: l'adapter resta sottile
 * e sostituire provider (o aggiungerne un secondo) non tocca editor, 3D né export.
 */

export type Vec2 = { x: number; z: number };

export type ScaleSource =
  | 'cad_file'
  | 'written_sizes'
  | 'doors'
  | 'ai_estimate'
  | 'set_by_hand'
  | 'unknown';

export interface PlanMeta {
  /** provider che ha prodotto la bozza: 'sketch2space' | 'rasterScan' | 'manual' */
  provider: string;
  /** id del job presso il provider */
  providerJobId?: string;
  /** quando è stata generata la bozza */
  createdAt: string;
  /** 0–1, dall'AI, per l'intero documento */
  confidence?: number;
  /** revisione: 0 = bozza AI, n = correzioni umane */
  revision: number;
}

export interface PlanScale {
  source: ScaleSource;
  /** 0–1. `ai_estimate` non va mai mostrato come dato affidabile */
  confidence: number | null;
  /** riferimenti usati per calibrare */
  references?: Array<{ id: string; kind: 'wall' | 'door' | 'window'; realMeters: number }>;
}

/** Come disegnare il modello sopra la foto originale (0–1 sul raster, y verso il basso). */
export interface SketchMapping {
  imageBox: { x: number; y: number; width: number; height: number };
  metersSize: { width: number; depth: number };
}

export interface PlanLevel {
  id: string;
  name: string;
  /** quota del piano rispetto al piano terra, in metri */
  elevation: number;
  height: number;
}

export interface Wall {
  id: string;
  levelId: string;
  start: Vec2;
  end: Vec2;
  /** metri; 0.10 = 10 cm */
  thickness: number;
  height: number;
  kind: 'external' | 'partition' | 'railing';
  /** rifinitura della superficie (MaterialKey); assente = usa il default del progetto */
  finish?: string;
  /** elementi prodotti dall'AI non ancora confermati */
  meta?: { source: 'ai' | 'human'; confidence?: number };
}

export interface Opening {
  id: string;
  wallId: string;
  type: 'door' | 'window' | 'passage';
  /** distanza dal `start` del muro, in metri */
  positionAlongWall: number;
  width: number;
  height: number;
  /** 0 per le porte, ~0.9 per le finestre */
  sillHeight: number;
  meta?: { source: 'ai' | 'human'; confidence?: number };
}

export interface Room {
  id: string;
  levelId: string;
  label: string;
  /** 'traced' = pareti chiuse, l'area è vera. 'open' = ambiente aperto sui vicini: `area` è null */
  outline: 'traced' | 'open';
  polygon: Vec2[];
  /** m² calcolati dalla geometria; null se `outline` è 'open' */
  area: number | null;
  /** m² dichiarati in annuncio/documenti, per il confronto di validazione */
  declaredArea?: number | null;
  meta?: { source: 'ai' | 'human'; confidence?: number };
}

export interface FurnitureItem {
  id: string;
  roomId?: string;
  /** 'bed' | 'sofa' | 'table'… oppure SKU del catalogo in W3 */
  kind: string;
  sku?: string;
  position: Vec2;
  elevation: number;
  rotationY: number;
  size: { width: number; depth: number; height: number };
  /**
   * Modello 3D importato (glTF/GLB) al posto della forma parametrica. L'id punta
   * alla libreria locale del browser (IndexedDB): il progetto tiene solo il riferimento,
   * mentre il file viaggia dentro l'export .json.
   */
  model?: { id: string; name: string };
  meta?: { source: 'ai' | 'human' | 'catalog' };
}

export interface Dimension {
  id: string;
  a: Vec2;
  b: Vec2;
  valueM: number;
  kind: 'user' | 'auto';
}

export interface PlanDocument {
  schemaVersion: 1;
  units: 'meters';
  coordinateSystem: { up: 'y'; groundPlane: 'xz'; rotation: 'radians' };
  meta: PlanMeta;
  scale: PlanScale;
  sketchMapping?: SketchMapping;
  levels: PlanLevel[];
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
  furniture: FurnitureItem[];
  dimensions: Dimension[];
  /** dimensioni di ingombro dell'edificio, comode per camera e export */
  bounds: { width: number; depth: number };
}

/** Esito della validazione: la UI colora di rosso solo ciò che è elencato qui. */
export interface PlanIssue {
  level: 'error' | 'warning';
  code:
    | 'room_open'
    | 'room_area_mismatch'
    | 'wall_too_short'
    | 'wall_thickness_out_of_range'
    | 'opening_outside_wall'
    | 'scale_unconfirmed'
    | 'overlap'
    | 'orphan_opening';
  /** id dell'elemento (muro, stanza, apertura) */
  elementId?: string;
  message: string;
}

export interface PlanValidation {
  ok: boolean;
  issues: PlanIssue[];
  totals: { area: number; wallLength: number; rooms: number; openings: number };
}

/** Interfaccia che ogni provider di riconoscimento deve implementare. */
export interface FloorPlanRecognizer {
  name: string;
  /** invia il raster e restituisce la bozza, oppure lancia RecognitionError */
  recognize(input: { file: ArrayBuffer; mimeType: string; filename: string }): Promise<PlanDocument>;
  /** applica misure reali note e restituisce il documento riscalato */
  calibrate?(plan: PlanDocument, references: NonNullable<PlanScale['references']>): Promise<PlanDocument>;
}
