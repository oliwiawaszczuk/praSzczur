// Ujednolicony silnik grafu node'ów (Blender-style) — współdzielony przez
// domeny Mapa (mapy pikseli m/z) i Segmentacja (k-means). Zastępuje dawne,
// niemal identyczne kopie mzgraphnodes.ts + segnodes.ts (patrz
// docs/node-graph.md). Domena Widmo (przetwarzanie widm) jeszcze nie
// istnieje — `PortKind`/`NodeDomain` mają na nią zarezerwowaną wartość
// "widmo", ale żaden plik nie rejestruje pod nią dziś żadnych węzłów.
//
// Model portów: węzeł ma N typowanych gniazd wejściowych i M wyjściowych
// (PortSocketDef), każde o swoim `kind`. Gniazda łączy się WYŁĄCZNIE gdy
// `kind` się dokładnie zgadza (kolor kropki = kind, patrz PORT_KIND_COLORS) —
// świadomie żadnej koercji między rodzajami. To projektowane pod przyszłe
// węzły z wieloma gniazdami naraz (np. węzeł biorący jednocześnie "mapa" i
// "segmentacja"), nie tylko pod dzisiejszy przypadek 1 wejście + 1 wyjście.

import type { IonImageResponse, PlsResult } from "./api";
import type { SavedPixelMap, SavedPixelMapSource } from "./savedPixelMaps.svelte";
import type { SavedSpectrum, SavedSpectrumSource } from "./spectraLibrary.svelte";

// "segment" to ŚWIADOMIE osobny rodzaj od "mapa" — mapa m/z to ciągła
// intensywność, segment to zawsze binarna maska przynależności (0/1)
// wyekstrahowana z wyniku k-means. Rozdzielenie typów uniemożliwia
// przypadkowe podłączenie zwykłej mapy m/z tam, gdzie węzeł oczekuje
// segmentu (i odwrotnie) — patrz "Wybór segmentów" / "Łączenie segmentów" /
// "Odwrócenie segmentu" / "Usuwanie wysepek" w nodegraph.segmentacja.ts,
// wszystkie operują WYŁĄCZNIE na kind "segment".
//
// "zestaw" to ZBIÓR widm-próbek na wspólnej osi m/z (np. 5 tkanek kontrolnych) —
// wejście analiz grupowych (domena "analiza", np. PLS-DA). Świadomie osobny od
// "widmo" (jedno widmo): łączy się wyłącznie z węzłami, które potrafią
// operować na wielu próbkach naraz.
//
// "piki" / "macierz" / "ranking" — domena "Markery przestrzenne"
// (nodegraph.markery.ts): lista pików z opisem, uchwyt do macierzy piksel × pik
// (sama macierz żyje w sidecarze, nie w grafie) i ranking m/z.
export type PortKind = "widmo" | "mapa" | "segmentacja" | "segment" | "zestaw" | "piki" | "macierz" | "ranking";

// Rozróżnialne, stałe kolory kropek per rodzaj gniazda — używane spójnie
// wszędzie (kropki portów, krawędzie, kropka typu w prawym panelu/legendzie).
// Każdy rodzaj ma wyraźnie inny odcień, żeby dwa rodzaje portów nigdy nie
// wyglądały na ten sam kolor na pierwszy rzut oka.
export const PORT_KIND_COLORS: Record<PortKind, string> = {
  widmo: "#5b9bd5",
  // NIE żółty accent appki (#ffc951) — kropki portów/krawędzie "mapa" zlewały
  // się wizualnie z żółtymi obwódkami/podświetleniami reszty UI (ten sam
  // powód co magenta marker w Widma.svelte COLORS[0]).
  mapa: "#f2994a",
  segmentacja: "#b48ce0",
  segment: "#7bc47f",
  zestaw: "#4db6ac",
  piki: "#c0ca33",
  macierz: "#90a4ae",
  ranking: "#f06292",
};

export const PORT_KIND_LABELS: Record<PortKind, string> = {
  widmo: "Widmo",
  mapa: "Mapa",
  segmentacja: "Segmentacja",
  segment: "Segment",
  zestaw: "Zestaw widm",
  piki: "Lista pików",
  macierz: "Macierz piksel × pik",
  ranking: "Ranking m/z",
};

export type NodeStage = "dane" | "przetwarzanie" | "wynik";
export type NodeDomain = "widmo" | "mapa" | "segmentacja" | "analiza" | "markery" | "obraz" | "lcms";

export const DOMAIN_ORDER: NodeDomain[] = ["lcms", "widmo", "mapa", "obraz", "segmentacja", "analiza", "markery"];

/** Domeny widoczne w palecie zależnie od typu workspace'u (workspace.svelte.ts: WorkspaceKind).
 * Workspace LC-MS nie ma pikseli, więc domeny oparte na mapach/segmentach są ukryte;
 * obrazowanie nie ma próbek .mgf, więc ukryta jest domena "lcms". */
export const DOMAINS_BY_KIND: Record<"imzml" | "lcms", NodeDomain[]> = {
  imzml: ["widmo", "mapa", "obraz", "segmentacja", "analiza", "markery"],
  lcms: ["lcms", "widmo", "analiza"],
};
export const DOMAIN_LABELS: Record<NodeDomain, string> = {
  widmo: "Widmo",
  mapa: "Mapa pikseli",
  segmentacja: "Segmentacja",
  analiza: "Analiza grup",
  markery: "Markery przestrzenne",
  obraz: "Analiza obrazu (mapa)",
  lcms: "LC-MS (próbki .mgf)",
};
export const STAGE_ORDER: NodeStage[] = ["dane", "przetwarzanie", "wynik"];
export const STAGE_LABELS: Record<NodeStage, string> = {
  dane: "Dane",
  przetwarzanie: "Przetwarzanie",
  wynik: "Wynik",
};

export interface PortSocketDef {
  /** Stabilne id gniazda w obrębie typu węzła — referencjonowane przez
   * GraphEdge.fromSocket/toSocket. Nie zmieniać po tym, jak jakikolwiek
   * zapisany graf mógł zacząć go używać. */
  id: string;
  label: string;
  kind: PortKind;
  /** Gniazdo wejściowe przyjmuje wiele przychodzących połączeń naraz (np.
   * "Łączenie" — kilka map jako źródła, albo "K-means" — kilka map jako
   * kanały cech). Bez znaczenia dla gniazd wyjściowych. */
  multi?: boolean;
}

export interface NodeParamDef {
  key: string;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  default: number | string;
  /** Present for select-style (string enum) params instead of a numeric slider. */
  options?: string[];
}

export interface NodeTypeDef {
  /** Namespaced po domenie, np. "mapa/map_source", "widmo/bin_size" — unika
   * kolizji id między trzema rejestrami scalanymi w jeden NODE_TYPES. */
  id: string;
  label: string;
  /** Krótki podtytuł pod nazwą (np. nazwa algorytmu) — opcjonalny. */
  detail?: string;
  description: string;
  domain: NodeDomain;
  stage: NodeStage;
  inputs: PortSocketDef[];
  outputs: PortSocketDef[];
  params: NodeParamDef[];
  /** Ewaluacja jest dziś zawsze synchroniczna — ciężkie operacje (k-means)
   * idą przez ręczny przycisk "Przetwórz", a wynik cache'uje się na węźle
   * (patrz GraphNode.kmeansResult) — evaluate tylko czyta ten cache.
   * Sygnatura i tak dopuszcza Promise, żeby nie trzeba było przepisywać
   * silnika drugi raz, gdyby przyszła domena (np. Widmo) tego wymagała. */
  evaluate: (
    node: GraphNode,
    inputs: Record<string, NodeValue[]>,
    ctx: EvalContext,
  ) => EvalOutcome | Promise<EvalOutcome>;
  /** Węzły z kilkoma wyjściami RÓŻNYCH rodzajów (np. "Ranking łączony": ranking + widmo):
   * `evaluate` liczy jedną wartość, a to mapuje ją na wartość konkretnego gniazda wyjściowego.
   * Brak = każde gniazdo dostaje wynik `evaluate` bez zmian. */
  selectOutput?: (value: NodeValue, socketId: string) => NodeValue;
}

export interface CurvePoint {
  x: number; // 0–100
  y: number; // 0–100
}
export const DEFAULT_CURVE_POINTS: CurvePoint[] = [{ x: 0, y: 0 }, { x: 100, y: 100 }];

export interface KmeansResult {
  k: number;
  width: number;
  height: number;
  tissueId: string;
  tissueLabel: string;
  labels: number[][];
  legend: { label: number; count: number }[];
  sources: MapSource[];
  mask?: number[][];
}

export type MapSource = SavedPixelMapSource;

/** Wynik ostatniego ręcznego przeliczenia dla węzłów widma, które wymagają
 * wywołania backendu (widmo/smooth, widmo/baseline, widmo/peakpick,
 * widmo/from_segment) — ten sam duch co KmeansResult: ciężka/sieciowa
 * operacja NIE liczy się automatycznie przy każdym renderze, tylko ręcznym
 * przyciskiem "Przetwórz", wynik cache'uje się na węźle, evaluate() czyta
 * cache i zwraca błąd, jeśli jest pusty albo `inputSignature` nie zgadza się
 * z aktualnym wejściem (wejście zmieniło się od ostatniego przetworzenia). */
export interface WidmoProcessCache {
  inputSignature: string;
  mz: number[];
  intensity: number[];
}

/** Jak WidmoProcessCache, ale dla węzłów segmentu wymagających backendu
 * (segmentacja/active_contour, segmentacja/spectral_refine) — wynik to
 * binarna maska 2D (kind: "segment"), nie wektor widma. */
export interface SegMaskProcessCache {
  inputSignature: string;
  data: number[][];
}

/** Próbka zestawu widm — jedno widmo (tkanka / segment / zapisane widmo) na osi m/z
 * zestawu (`ZestawValue.mz`). */
export interface ZestawSample {
  label: string;
  tissueId: string;
  intensity: number[];
}

/** Wynik ręcznego "Przetwórz" węzłów budujących/przetwarzających zestaw widm
 * (analiza/set_tissues, set_segments, preprocess) — jak WidmoProcessCache, ale
 * wynikiem jest cały zestaw próbek. */
export interface ZestawProcessCache {
  inputSignature: string;
  mz: number[];
  samples: ZestawSample[];
  /** Patrz ZestawValue.featureLabels. */
  featureLabels?: string[];
}

/** Wynik ręcznego "Przetwórz" węzła analiza/pls_da. */
export interface PlsProcessCache {
  inputSignature: string;
  result: PlsResult;
  /** Siatka m/z modelu (beta[i] ↔ mz[i]). */
  mz: number[];
}

export interface GraphNode {
  id: string;
  type: string;
  x: number;
  y: number;
  params: Record<string, number | string>;
  // ── Pola specyficzne dla poszczególnych typów węzłów (jeden płaski kształt,
  // sprawdzony wzorzec z MzGraphNode/SegGraphNode — bez discriminated union) ──
  /** "mapa/map_source" / "segmentacja/segment_source": id wybranej zapisanej
   * mapy/segmentu. */
  savedMapId?: string;
  /** Czy sekcja ze szczegółami jest rozwinięta (map_source/segment_source). */
  expanded?: boolean;
  /** "curve": punkty kontrolne krzywej intensywności. */
  curvePoints?: CurvePoint[];
  /** "segmentacja/kmeans": wynik ostatniego ręcznego przetworzenia. */
  kmeansResult?: KmeansResult;
  /** "segmentacja/select_segments": zaznaczone etykiety klas. */
  selectedLabels?: number[];
  /** "mapa/save_output" / "segmentacja/save_segment" / "widmo/save_spectrum":
   * nazwa, pod jaką zapisany zostanie nowy wynik. */
  saveName?: string;
  /** "widmo/spectrum_source": id wybranego zapisanego widma z biblioteki
   * "Zapisane widma" (osobna od "Zapisane" mapy pikseli — inny rodzaj danych,
   * patrz WidmoValue). */
  savedSpectrumId?: string;
  /** "widmo/compare": czy w podglądzie pokazywać też trzecią linię — różnicę
   * (a − b) obu podłączonych widm, oprócz ich nałożenia. */
  showDiff?: boolean;
  /** "segmentacja/remove_islands": gdy true, usuwa małe skupiska DRUGIEGO
   * koloru (tła/poza segmentem) zamiast segmentu — efektywnie wypełnia małe
   * "dziury" wewnątrz segmentu zamiast usuwać małe wysepki segmentu. Osobna,
   * dodatkowa opcja od node'a "Odwrócenie segmentu" (invert_segment), który
   * zostaje bez zmian jako pełne odwrócenie maski. */
  invertIslandTarget?: boolean;
  /** "widmo/smooth" / "widmo/baseline" / "widmo/peakpick" / "widmo/from_segment":
   * wynik ostatniego ręcznego przetworzenia (patrz WidmoProcessCache). */
  widmoProcessCache?: WidmoProcessCache;
  /** "segmentacja/segments_to_segmentation": id krawędzi wejściowych (gniazdo
   * "in"), których segment jest WYGASZONY — wyłączony z kompozytu warstw bez
   * usuwania samego połączenia (patrz filtr w evaluateInner poniżej). */
  hiddenSegmentEdges?: string[];
  /** "segmentacja/active_contour": wynik ostatniego ręcznego dopasowania
   * aktywnego konturu (patrz SegMaskProcessCache). */
  morphSnakesCache?: SegMaskProcessCache;
  /** "segmentacja/spectral_refine": wynik ostatniej ręcznej rafinacji na
   * podstawie podobieństwa widm (patrz SegMaskProcessCache). */
  spectralRefineCache?: SegMaskProcessCache;
  /** "analiza/set_tissues": zaznaczone id tkanek (kolejność = kolejność próbek). */
  tissueIds?: string[];
  /** "analiza/set_tissues" / "set_segments" / "preprocess": wynik ostatniego "Przetwórz". */
  zestawCache?: ZestawProcessCache;
  /** "analiza/pls_da": wynik ostatniego "Przetwórz". */
  plsCache?: PlsProcessCache;
  /** "lcms/set_samples": zaznaczone id próbek .mgf (kolejność = kolejność w zakładce Próbki). */
  lcmsSampleIds?: string[];
  /** "markery/peaks": lista pików z ostatniego "Przetwórz". */
  peaksCache?: { inputSignature: string; peaks: PeakInfo[] };
  /** "markery/matrix": id i podsumowanie macierzy zbudowanej w sidecarze. */
  matrixCache?: { inputSignature: string; info: MatrixInfo };
  /** "markery/spatial" / "contrast" / "coloc": wiersze rankingu z ostatniego "Przetwórz". */
  rankingCache?: { inputSignature: string; rows: RankingRow[]; note?: string };
  /** "markery/peak_filter": m/z do wykluczenia (np. jony matrycy), tekst "555.2231; 268.11". */
  excludeMz?: string;
}

export interface GraphEdge {
  id: string;
  from: string; fromSocket: string;
  to: string; toSocket: string;
}

export interface GraphViewport {
  x: number;
  y: number;
  zoom: number;
}

/** Wolna notatka tekstowa na płótnie Node Graph — NIE jest typem węzła w
 * NODE_TYPES (żadnych portów/evaluate, nie płynie przez nią żadna wartość),
 * to czysto wizualna adnotacja, podzbiór BoardTextObject z board.svelte.ts
 * (bez rotate/opacity/zIndex — proste nakładki, nie pełnoprawne obiekty
 * tablicy). Dodane dopiero po naprawie wydajności grafu (patrz evalMemo w
 * NodeGraphTab.svelte), żeby nie dokładać kolejnego elementu do już wolnego
 * płótna. */
export interface GraphTextNote {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color: string;
  fontSize: number;
  bold: boolean;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  viewport: GraphViewport;
  notes: GraphTextNote[];
}

export function defaultGraph(): Graph {
  return { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, notes: [] };
}

let _idCounter = 0;
export function makeId(prefix: string): string {
  _idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${_idCounter}`;
}

// ── Wartości płynące przez graf ──────────────────────────────────────────

export interface MapaValue {
  kind: "mapa";
  tissueId: string;
  tissueLabel: string;
  width: number;
  height: number;
  data: number[][];
  mask?: number[][];
  mode: string;
  sources: MapSource[];
}

export interface SegmentacjaValue {
  kind: "segmentacja";
  tissueId: string;
  tissueLabel: string;
  width: number;
  height: number;
  k: number;
  labels: number[][];
  legend: { label: number; count: number }[];
  mask?: number[][];
  sources: MapSource[];
}

/** Pojedynczy wyekstrahowany segment — zawsze binarna maska (0/1), NIGDY
 * ciągła intensywność (stąd osobny `kind` od `MapaValue`, patrz komentarz
 * przy `PortKind`). Konwencja wizualna (patrz `SegmentMaskCanvas.svelte`,
 * jedyne miejsce, które to rysuje) jest STAŁA i obowiązuje we wszystkich
 * węzłach segmentowych: `data[y][x] === 1` → CZARNY (segment/zaznaczone),
 * `data[y][x] === 0` → BIAŁY (poza segmentem, ale wciąż w obrębie tkanki),
 * `mask[y][x] === 0` → w pełni przezroczyste (piksel poza faktycznym
 * skanem tkanki — nie brany pod uwagę w ŻADNEJ operacji: k-means,
 * łączenie, usuwanie wysepek itd. traktują go jak nieistniejący, nie jak
 * "tło" o wartości 0). */
export interface SegmentValue {
  kind: "segment";
  tissueId: string;
  tissueLabel: string;
  width: number;
  height: number;
  data: number[][];
  mask?: number[][];
  sources: MapSource[];
}

/** Widmo płynące przez graf — wektor intensywności na wspólnej osi `mz`.
 * `sources` śledzi pochodzenie (piksel/e, tryb agregacji segmentu…) tak samo
 * jak `MapSource` dla map, tylko w kształcie właściwym dla widm (patrz
 * SavedSpectrumSource w spectraLibrary.svelte.ts — ten sam typ, żeby zapis do
 * biblioteki (`widmo/save_spectrum`) nie musiał niczego konwertować). */
export interface WidmoValue {
  kind: "widmo";
  tissueId: string;
  tissueLabel: string;
  label: string;
  mz: number[];
  intensity: number[];
  mode: SavedSpectrum["mode"];
  sources: SavedSpectrumSource[];
  /** Patrz ZestawValue.featureLabels — przenoszone do beta PLS-DA i tabeli Top m/z. */
  featureLabels?: string[];
}

/** Zestaw widm-próbek na wspólnej osi `mz` — patrz komentarz przy `PortKind`.
 * `label` to nazwa zestawu do wyświetlenia (np. "Zestaw z tkanek (5)"). */
export interface ZestawValue {
  kind: "zestaw";
  label: string;
  mz: number[];
  samples: ZestawSample[];
  /** Zestaw cech NIE-widmowych (LC-MS: prekursor × RT) — `mz[i]` to masa cechy (rosnąco,
   * może się powtarzać dla różnych RT), a to jej czytelny opis. Brak = zwykła oś m/z widma. */
  featureLabels?: string[];
}

/** Pik wykryty na widmie (src/msi/peaks.py: describe_peaks). `isotope_of` — m/z piku
 * monoizotopowego, gdy ten pik wygląda na jego M+1/M+2. */
export interface PeakInfo {
  mz: number; centroid: number; lo: number; hi: number; fwhm: number;
  height: number; auc: number; snr: number; r2: number | null; isotope_of?: number;
}

export interface PikiValue {
  kind: "piki";
  label: string;
  peaks: PeakInfo[];
  /** Widmo, na którym wykryto piki — tylko do podglądu. */
  spectrum?: { mz: number[]; intensity: number[] };
}

/** Podsumowanie macierzy piksel × pik zbudowanej przez /markers/matrix. */
export interface MatrixInfo {
  matrixId: string;
  nPixels: number;
  nPeaks: number;
  tissues: { id: string; label: string; n: number; ppm_median: number | null }[];
  coverage: number[];
  seconds: number;
}

export interface MacierzValue {
  kind: "macierz";
  label: string;
  matrixId: string;
  /** Piki = kolumny macierzy (ta sama kolejność). */
  peaks: PeakInfo[];
  info: MatrixInfo;
}

export interface RankingRow {
  /** Indeks kolumny w macierzy. */
  peak: number;
  mz: number;
  score: number | null;
  metrics: Record<string, number | null>;
  /** Wynik w każdej tkance — wejście węzła "Powtarzalność między tkankami". */
  per_tissue?: Record<string, number | null>;
  /** "markery/coloc": grupa kolokalizacji i liczba jej członków. */
  group?: number;
  group_size?: number;
}

/** Ranking m/z — wiersze posortowane malejąco po `score`. */
export interface RankingValue {
  kind: "ranking";
  label: string;
  matrixId: string;
  rows: RankingRow[];
}

export type NodeValue = MapaValue | SegmentacjaValue | SegmentValue | WidmoValue | ZestawValue | PikiValue | MacierzValue | RankingValue;

/** Klucz cache zapytania "Mapa z m/z" (mapa/mz_source) — te same (zestaw, m/z, tol) dają ten
 * sam wynik /ion_image, więc kilka node'ów z identycznym zapytaniem dzieli jedno pobranie. */
export function ionQueryKey(dataset: string, mz: number, tol: number): string {
  return `${dataset}|${mz}|${tol}`;
}

export interface EvalContext {
  /** Wyniki /ion_image dla node'ów mapa/mz_source, klucz = ionQueryKey(). */
  ionCache: Record<string, IonImageResponse>;
  /** Własne nazwy tkanek ustawione w zakładce Dane (wsGet("dane_tissueLabels")), id → nazwa. */
  tissueLabels?: Record<string, string>;
  mapCache: Record<string, SavedPixelMap>;
  savedMapExists: (id: string) => boolean;
  /** Analogiczne do mapCache/savedMapExists, ale dla biblioteki "Zapisane
   * widma" (widmo/spectrum_source) — osobny cache, bo inny rodzaj danych. */
  spectrumCache: Record<string, SavedSpectrum>;
  savedSpectrumExists: (id: string) => boolean;
  /** Mapy kolumn macierzy markerów (/markers/image), klucz = `${matrixId}|${peak}`. */
  markerImageCache?: Record<string, IonImageResponse>;
  /** Workspace LC-MS: id wszystkich włączonych próbek (uniwersum cech, patrz nodegraph.lcms.ts). */
  lcmsUniverse?: string[];
  /** Workspace LC-MS: etykiety próbek z zakładki Próbki, id → nazwa. */
  lcmsLabels?: Record<string, string>;
}

export type EvalOutcome =
  | { ok: true; value: NodeValue }
  | { ok: false; error: string };

// ── Rejestr scalony z plików domenowych (patrz nodegraph.mapa.ts /
// .segmentacja.ts) — wypełniany przez registerNodeTypes, nie ręcznie. ──────
export const NODE_TYPES: Record<string, NodeTypeDef> = {};

export function registerNodeTypes(defs: NodeTypeDef[]): void {
  for (const d of defs) NODE_TYPES[d.id] = d;
}

export function nodeTypeList(): NodeTypeDef[] {
  return Object.values(NODE_TYPES);
}

export function defaultParamsFor(typeId: string): Record<string, number | string> {
  const def = NODE_TYPES[typeId];
  if (!def) return {};
  const out: Record<string, number | string> = {};
  for (const p of def.params) out[p.key] = p.default;
  return out;
}

// ── Ewaluacja grafu (generyczna, per-gniazdo) ───────────────────────────

/** Indeksy node'ów i krawędzi-po-celu, budowane RAZ per przebieg ewaluacji
 * (kluczem jest mapa `memo`, która żyje dokładnie tyle co jeden przebieg) —
 * bez tego każdy node robił `nodes.find` + `edges.filter`, czyli O(N·(N+E))
 * na całe przeliczenie grafu. */
interface GraphIndex { nodes: Map<string, GraphNode>; edgesByTarget: Map<string, GraphEdge[]>; }
const graphIndexCache = new WeakMap<Map<string, EvalOutcome>, GraphIndex>();
function graphIndex(graph: Graph, memo: Map<string, EvalOutcome>): GraphIndex {
  let idx = graphIndexCache.get(memo);
  if (idx) return idx;
  const nodes = new Map<string, GraphNode>();
  for (const n of graph.nodes) nodes.set(n.id, n);
  const edgesByTarget = new Map<string, GraphEdge[]>();
  for (const e of graph.edges) {
    const key = `${e.to}:${e.toSocket}`;
    const arr = edgesByTarget.get(key);
    if (arr) arr.push(e); else edgesByTarget.set(key, [e]);
  }
  idx = { nodes, edgesByTarget };
  graphIndexCache.set(memo, idx);
  return idx;
}

export function evaluateGraphNode(
  graph: Graph,
  nodeId: string,
  ctx: EvalContext,
  memo: Map<string, EvalOutcome> = new Map(),
  visiting: Set<string> = new Set(),
): EvalOutcome {
  const cached = memo.get(nodeId);
  if (cached) return cached;

  if (visiting.has(nodeId)) {
    const err: EvalOutcome = { ok: false, error: "wykryto cykl w grafie" };
    return err;
  }

  const node = graphIndex(graph, memo).nodes.get(nodeId);
  if (!node) return { ok: false, error: "brak węzła" };
  const def = NODE_TYPES[node.type];
  if (!def) return { ok: false, error: "nieznany typ węzła" };

  visiting.add(nodeId);
  const result = evaluateInner(graph, node, def, ctx, memo, visiting);
  visiting.delete(nodeId);
  // evaluate() jest dziś zawsze sync (patrz komentarz przy NodeTypeDef), więc
  // tu zawsze dostajemy EvalOutcome, nigdy Promise — rzutowanie jest bezpieczne.
  const outcome = result as EvalOutcome;
  memo.set(nodeId, outcome);
  return outcome;
}

function evaluateInner(
  graph: Graph,
  node: GraphNode,
  def: NodeTypeDef,
  ctx: EvalContext,
  memo: Map<string, EvalOutcome>,
  visiting: Set<string>,
): EvalOutcome | Promise<EvalOutcome> {
  const inputs: Record<string, NodeValue[]> = {};
  for (const socket of def.inputs) {
    // Krawędzie wygaszone przez `hiddenSegmentEdges` (patrz "Kolorowanie
    // segmentów") traktujemy jak nieistniejące — ukryty segment znika z
    // kompozytu bez usuwania samego połączenia.
    const edges = (graphIndex(graph, memo).edgesByTarget.get(`${node.id}:${socket.id}`) ?? []).filter(
      (e) => !(node.hiddenSegmentEdges?.includes(e.id)),
    );
    const values: NodeValue[] = [];
    for (const e of edges) {
      const r = evaluateGraphNode(graph, e.from, ctx, memo, visiting);
      if (!r.ok) return r;
      const fromNode = graphIndex(graph, memo).nodes.get(e.from);
      const select = fromNode ? NODE_TYPES[fromNode.type]?.selectOutput : undefined;
      const v = select ? select(r.value, e.fromSocket) : r.value;
      if (v.kind !== socket.kind) {
        return { ok: false, error: `gniazdo "${socket.label}" oczekuje ${PORT_KIND_LABELS[socket.kind]}, podłączono ${PORT_KIND_LABELS[v.kind]}` };
      }
      values.push(v);
    }
    inputs[socket.id] = values;
  }
  return def.evaluate(node, inputs, ctx);
}

/** Sprawdza, czy dodanie połączenia from→to (na poziomie węzłów, gniazdo bez
 * znaczenia dla wykrywania cykli) utworzyłoby cykl — wywoływane PRZED
 * faktycznym dodaniem połączenia. */
export function wouldCreateCycle(graph: Graph, fromId: string, toId: string): boolean {
  if (fromId === toId) return true;
  const outgoing = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from)!.push(e.to);
  }
  const stack = [toId];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === fromId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of outgoing.get(cur) ?? []) stack.push(next);
  }
  return false;
}

export function dedupeSources(all: MapSource[]): MapSource[] {
  const seen = new Set<string>();
  const out: MapSource[] = [];
  for (const s of all) {
    const key = `${s.mz}|${s.tol}|${s.datasetId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
