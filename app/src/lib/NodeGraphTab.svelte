<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { wsGet, wsSet } from "$lib/workspace.svelte";
  import ConfirmModal from "$lib/ConfirmModal.svelte";
  import DualRange from "$lib/DualRange.svelte";
  import CurveEditor from "$lib/CurveEditor.svelte";
  import IonCanvas from "$lib/IonCanvas.svelte";
  import { renderToCanvas } from "$lib/colormap";
  import PixelMapZoomModal from "$lib/PixelMapZoomModal.svelte";
  import SegLabelCanvas from "$lib/SegLabelCanvas.svelte";
  import SegmentMaskCanvas from "$lib/SegmentMaskCanvas.svelte";
  import SpectrumTracesPlot from "$lib/SpectrumTracesPlot.svelte";
  import SpectrumZoomModal from "$lib/SpectrumZoomModal.svelte";
  import PlsDiagnostics from "$lib/PlsDiagnostics.svelte";
  import type { TissueImage, IonImageResponse } from "$lib/api.js";
  import { fetchIonImage, fetchIonImageRaw, fetchSpectrumProcess, fetchSegmentSpectrum, fetchSegmentMorphsnakes, fetchSegmentSpectralRefine, fetchDatasetTissues, fetchTissueSpectra, fetchSetPreprocess, fetchPlsDa, type SpectrumProcessMethod, type SegmentSpectrumMode, type DatasetTissue } from "$lib/api";
  import { maxOf, combineMasks } from "$lib/tissueMerge";
  import { datasets, loadDatasets, datasetsLoaded, activeDatasetId, RAW_DATASET_ID } from "$lib/datasets.svelte";
  import {
    savedMapsList, loadSavedMaps, savedMapsLoaded, fetchSavedMapData, savePixelMap, renameSavedMap,
    type SavedPixelMap, type SavedPixelMapMode,
  } from "$lib/savedPixelMaps.svelte";
  import {
    savedSpectraList, loadSavedSpectra, savedSpectraLoaded, fetchSavedSpectrumData, saveSpectrum, renameSavedSpectrum,
    type SavedSpectrum,
  } from "$lib/spectraLibrary.svelte";
  import {
    NODE_TYPES, nodeTypeList, ionQueryKey, defaultGraph, defaultParamsFor, makeId, evaluateGraphNode, wouldCreateCycle,
    PORT_KIND_COLORS, PORT_KIND_LABELS, DOMAIN_ORDER, DOMAINS_BY_KIND, DOMAIN_LABELS, STAGE_ORDER, STAGE_LABELS, DEFAULT_CURVE_POINTS,
    type Graph, type GraphNode, type GraphEdge, type GraphViewport, type PortKind, type PortSocketDef,
    type MapaValue, type SegmentValue, type WidmoValue, type CurvePoint, type EvalOutcome, type EvalContext, type NodeTypeDef,
    type GraphTextNote, type NodeParamDef, type ZestawValue,
    type PikiValue, type MacierzValue, type RankingValue, type RankingRow, type SegmentacjaValue, type NodeValue,
  } from "$lib/nodegraph";
  import { COMBINE_MODE_LABELS, COMBINE_MODE_LIST, computeHistogram, type CombineModeExt } from "$lib/nodegraph.mapa";
  import { SEG_PALETTE, runKmeans, runQuantile, runHierarchical, runGMM, runDBSCAN, MERGE_MODE_LABELS, MERGE_MODE_LIST, KMEANS_ALGORITHM_LABELS, KMEANS_ALGORITHM_LIST, MORPHOLOGY_MODE_LABELS, MORPHOLOGY_MODE_LIST, MORPHOLOGY_SHAPE_LABELS, MORPHOLOGY_SHAPE_LIST, segMaskInputSignature } from "$lib/nodegraph.segmentacja";
  import {
    WIDMO_COMBINE_MODE_LABELS, WIDMO_COMBINE_MODE_LIST, WIDMO_NORMALIZE_MODE_LABELS, WIDMO_NORMALIZE_MODE_LIST,
    BASELINE_METHOD_LABELS, TRANSFORM_MODE_LABELS,
    widmoInputSignature, segmentInputSignature, maxIntensity, filterMzByIntensityBand,
  } from "$lib/nodegraph.widmo";
  import {
    zestawSignature, segmentsSetSignature, tissuesSetSignature, preprocessSignature, plsSignature, sameGrid, topMzPeaks,
    SET_MODE_LABELS, PRE_NORMALIZE_LABELS, MEAN_MODE_LABELS, PLS_OUTPUT_LABELS, TOP_MZ_SIGN_LABELS,
    type TopMzSign,
  } from "$lib/nodegraph.analiza";
  import {
    FMP10_LOCK_MZ, fmpCandidates, rankingCsv, markerImageKey, matrixSignature, spatialSignature, contrastSignature,
    colocSignature, parseMzList, METRIC_LABELS, NOISE_LABELS, YESNO_LABELS, WINDOW_LABELS, MATRIX_NORM_LABELS,
    COLOC_MODE_LABELS, CONSISTENCY_LABELS,
  } from "$lib/nodegraph.markery";
  import { fetchMarkerPeaks, fetchMarkerMatrix, fetchMarkerSpatial, fetchMarkerContrast, fetchMarkerColoc, fetchMarkerImage } from "$lib/api";
  import { formatMzListText } from "$lib/mzListFormat";
  import { mzListDecimals } from "$lib/mzListSettings.svelte";
  import {
    nodeGraphs, ensureAtLeastOneGraph, createNodeGraph, getNodeGraphData,
    scheduleSaveNodeGraph, flushSaveNodeGraph,
  } from "$lib/nodegraphs.svelte";
  import { getSetting } from "$lib/appSettings.svelte";
  import { pendingGraphInsert, clearGraphInsert } from "$lib/graphInsert.svelte";
  import { getNodeDoc } from "$lib/appdocs.svelte";
  import { requestDocsSection } from "$lib/docsNav.svelte";
  // rejestrują swoje typy węzłów przy imporcie (side-effect na moduł) — muszą
  // być zaimportowane choćby raz, żeby NODE_TYPES nie był pusty.
  import "$lib/nodegraph.mapa";
  import "$lib/nodegraph.segmentacja";
  import "$lib/nodegraph.widmo";
  import "$lib/nodegraph.analiza";
  import "$lib/nodegraph.markery";
  import "$lib/nodegraph.obraz";
  import "$lib/nodegraph.lcms";
  import { LCMS_PARAM_LABELS, lcmsZestawParams, lcmsSetSignature } from "$lib/nodegraph.lcms";
  import { lcmsSamples, sampleUi, sampleLabel, sampleGroups, enabledSampleIds, fetchLcmsZestaw } from "$lib/lcms.svelte";
  import { activeWorkspaceKind } from "$lib/workspace.svelte";
  import { OBRAZ_INFO, OBRAZ_PARAM_LABELS, qualityOf } from "$lib/nodegraph.obraz";
  import type { ObjectStats } from "$lib/imageOps";

  interface Props {
    /** Czy ta zakładka jest aktualnie widoczna — pozwala przeliczyć auto-fit
     * widoku dopiero gdy faktycznie stanie się widoczna. */
    visible?: boolean;
  }
  let { visible = true }: Props = $props();

  const LS_ACTIVE_GRAPH = "nodegraph_activeGraphId";
  const LS_SIDEBAR = "nodegraph_sidebarOpen";
  const SIDEBAR_WIDTH = 220;

  function sanitize(g: Graph): Graph {
    if (!g.nodes) g.nodes = [];
    if (!g.edges) g.edges = [];
    if (!g.viewport) g.viewport = { x: 0, y: 0, zoom: 1 };
    if (!g.notes) g.notes = [];
    return g;
  }

  // Wiele grafów per workspace (patrz nodegraphs.svelte.ts) — dane grafu
  // wczytywane asynchronicznie (fetch, nie sync wsGet jak dawniej), więc
  // `graph` startuje pusty i wypełnia się po onMount/openGraph. `graphReady`
  // blokuje auto-fit/render dopóki faktyczny graf nie jest wczytany.
  let graph = $state<Graph>(defaultGraph());
  let graphReady = $state(false);
  let activeGraphId = $state("");

  function persist() {
    if (!activeGraphId) return;
    scheduleSaveNodeGraph(activeGraphId, graph);
    pushHistory();
  }

  // ── Historia (Ctrl+Z / Ctrl+Shift+Z) — ten sam wzorzec co Tablica.svelte
  // (history/historyIndex/pushHistory debounced), tylko snapshoty to całe
  // Graph (nodes/edges/notes/viewport) zamiast BoardData. Resetowana przy
  // każdym otwarciu/przełączeniu grafu (openGraph) — historia nie przeskakuje
  // między różnymi grafami. ──────────────────────────────────────────────
  let history: Graph[] = [];
  let historyIndex = -1;
  let historyTimer: ReturnType<typeof setTimeout> | null = null;

  function graphSnapshot(): Graph {
    return JSON.parse(JSON.stringify(graph));
  }

  function pushHistory() {
    if (historyTimer) clearTimeout(historyTimer);
    historyTimer = setTimeout(() => {
      history = history.slice(0, historyIndex + 1);
      history.push(graphSnapshot());
      if (history.length > 100) history.shift();
      historyIndex = history.length - 1;
    }, 400);
  }

  function applyHistorySnapshot(snap: Graph) {
    // Widok (pan/zoom) nie jest częścią historii — undo zostawia bieżący.
    graph = { ...JSON.parse(JSON.stringify(snap)), viewport: { ...graph.viewport } };
    selectedNodeIds = new Set();
    selectedNoteIds = new Set();
    scheduleSaveNodeGraph(activeGraphId, graph);
  }

  function undoGraph() {
    if (historyTimer) { clearTimeout(historyTimer); historyTimer = null; }
    if (historyIndex <= 0) return;
    historyIndex -= 1;
    applyHistorySnapshot(history[historyIndex]);
  }

  function redoGraph() {
    if (historyTimer) { clearTimeout(historyTimer); historyTimer = null; }
    if (historyIndex >= history.length - 1) return;
    historyIndex += 1;
    applyHistorySnapshot(history[historyIndex]);
  }

  async function openGraph(id: string) {
    if (id === activeGraphId && graphReady) return;
    flushViewportSave();
    await flushSaveNodeGraph();
    const data = await getNodeGraphData(id);
    graph = sanitize(data);
    activeGraphId = id;
    wsSet(LS_ACTIVE_GRAPH, id);
    selectedNodeIds = new Set();
    graphReady = true;
    queueFitAll();
    if (historyTimer) { clearTimeout(historyTimer); historyTimer = null; }
    history = [graphSnapshot()];
    historyIndex = 0;
  }

  async function switchGraph(id: string) {
    if (id !== activeGraphId) await openGraph(id);
  }

  // Aktywny graf mógł zostać zmieniony (usunięty) z zakładki Ustawienia
  // (patrz WorkspaceSettings.svelte, karta "Node Graphy") — lista `nodeGraphs()`
  // jest współdzielonym stanem, więc to wykrywamy reaktywnie i przełączamy się
  // na inny istniejący graf zamiast zostać z martwym id.
  $effect(() => {
    if (!graphReady || !activeGraphId) return;
    const list = nodeGraphs();
    if (list.some((g) => g.id === activeGraphId)) return;
    if (list.length > 0) openGraph(list[0].id);
    else ensureAtLeastOneGraph().then((g) => openGraph(g.id));
  });

  async function newGraph() {
    const g = await createNodeGraph(`Graf ${nodeGraphs().length + 1}`);
    await openGraph(g.id);
  }

  onMount(async () => {
    if (!savedMapsLoaded()) await loadSavedMaps();
    if (!savedSpectraLoaded()) await loadSavedSpectra();
    if (!datasetsLoaded()) await loadDatasets();
    await ensureAtLeastOneGraph();
    const list = nodeGraphs();
    const saved = wsGet<string>(LS_ACTIVE_GRAPH, "");
    const id = list.some((g) => g.id === saved) ? saved : list[0].id;
    await openGraph(id);
    window.addEventListener("beforeunload", onBeforeUnload);
  });

  onDestroy(() => {
    flushViewportSave();
    flushSaveNodeGraph();
    if (wheelRaf) cancelAnimationFrame(wheelRaf);
    window.removeEventListener("beforeunload", onBeforeUnload);
  });
  function onBeforeUnload() { flushViewportSave(); flushSaveNodeGraph(); }

  // ── Panel node'ów (prawy sidebar) ───────────────────────────────────
  let sidebarOpen = $state(wsGet(LS_SIDEBAR, true));
  $effect(() => { wsSet(LS_SIDEBAR, sidebarOpen); });

  // Paleta pokazuje tylko domeny pasujące do typu workspace'u (LC-MS bez map/segmentów).
  const allowedDomains = new Set(DOMAINS_BY_KIND[activeWorkspaceKind()]);
  let groupedNodeTypes = $derived.by(() => {
    const groups: { domain: string; label: string; stages: { label: string; items: NodeTypeDef[] }[] }[] = [];
    for (const dom of DOMAIN_ORDER) {
      if (!allowedDomains.has(dom)) continue;
      const domItems = nodeTypeList().filter((t) => t.domain === dom);
      if (domItems.length === 0) continue;
      const stages = STAGE_ORDER
        .map((st) => ({ label: STAGE_LABELS[st], items: domItems.filter((t) => t.stage === st) }))
        .filter((s) => s.items.length > 0);
      groups.push({ domain: dom, label: DOMAIN_LABELS[dom], stages });
    }
    return groups;
  });

  /** Kolor/tło kropki legendy w prawym panelu — odzwierciedla, JAKIE gniazda
   * węzeł PRZYJMUJE (wejścia), bo to jest praktyczna wskazówka "co mogę
   * podłączyć do tego node'a"; węzły źródłowe bez wejść (np. "Mapa m/z")
   * pokazują kolor swojego wyjścia zamiast tego. Gdy węzeł ma kilka RÓŻNYCH
   * rodzajów wejść naraz, kropka dzieli się równo między te kolory
   * (conic-gradient) zamiast pokazywać tylko jeden z nich. */
  // Opis node'a do wyświetlenia (tooltip "(i)", podpowiedź w palecie) —
  // userowe nadpisanie z zakładki Dokumentacja (appdocs.svelte.ts), jeśli
  // istnieje, inaczej domyślny NodeTypeDef.description z kodu. To jedyne
  // miejsce rozwiązujące tę wartość, żeby tooltip i Dokumentacja ZAWSZE
  // pokazywały dokładnie to samo.
  function nodeDescription(t: NodeTypeDef): string {
    return getNodeDoc(t.id, t.description);
  }

  function nodeTypeDotBackground(t: NodeTypeDef): string {
    const kinds = [...new Set(t.inputs.map((s) => s.kind))];
    if (kinds.length === 0) {
      const outKind = t.outputs[0]?.kind;
      return outKind ? PORT_KIND_COLORS[outKind] : "rgba(255,255,255,0.3)";
    }
    if (kinds.length === 1) return PORT_KIND_COLORS[kinds[0]];
    const step = 100 / kinds.length;
    return `conic-gradient(${kinds.map((k, i) => `${PORT_KIND_COLORS[k]} ${i * step}% ${(i + 1) * step}%`).join(", ")})`;
  }

  // Przeciąganie z sidebara na płótno — celowo NIE natywne HTML5 drag'n'drop
  // (dataTransfer/draggable), bo jest zawodne w WKWebView pod Tauri (drop
  // czasem po prostu nie odpala). Zamiast tego to ten sam mechanizm co drag
  // node'a/marquee: pointerdown na elemencie startuje "przeciąganie", globalne
  // pointermove/pointerup na window śledzą kursor niezależnie od tego, nad
  // czym aktualnie jest (sidebar → płótno), z widoczną "duszkiem" pod kursorem.
  let paletteDrag = $state<{ typeId: string; label: string; x: number; y: number } | null>(null);

  function onSidebarItemPointerDown(e: PointerEvent, t: NodeTypeDef) {
    e.preventDefault();
    paletteDrag = { typeId: t.id, label: t.label, x: e.clientX, y: e.clientY };
    window.addEventListener("pointermove", onPaletteDragMove);
    window.addEventListener("pointerup", onPaletteDragUp);
  }

  function onPaletteDragMove(e: PointerEvent) {
    if (!paletteDrag) return;
    paletteDrag = { ...paletteDrag, x: e.clientX, y: e.clientY };
  }

  function onPaletteDragUp(e: PointerEvent) {
    window.removeEventListener("pointermove", onPaletteDragMove);
    window.removeEventListener("pointerup", onPaletteDragUp);
    if (!paletteDrag) return;
    const rect = container?.getBoundingClientRect();
    if (rect && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
      addNode(paletteDrag.typeId, screenToWorld({ x: e.clientX, y: e.clientY }));
    }
    paletteDrag = null;
  }

  // ── "Wyślij do Node Graph" z innych zakładek (pkt 11/13/14) — patrz
  // graphInsert.svelte.ts. Ten sam duch co paletteDrag powyżej (duszek pod
  // kursorem, klik na płótnie wstawia), ale aktywowane z ZEWNĄTRZ (inna
  // zakładka ustawiła pendingGraphInsert), nie przeciąganiem z palety. ─────
  let insertGhostPos = $state<{ x: number; y: number } | null>(null);

  $effect(() => {
    const pending = pendingGraphInsert();
    if (!pending || !visible) { insertGhostPos = null; return; }
    window.addEventListener("pointermove", onInsertGhostMove);
    window.addEventListener("pointerdown", onInsertGhostClick, { capture: true });
    window.addEventListener("keydown", onInsertGhostKeydown);
    return () => {
      window.removeEventListener("pointermove", onInsertGhostMove);
      window.removeEventListener("pointerdown", onInsertGhostClick, { capture: true });
      window.removeEventListener("keydown", onInsertGhostKeydown);
      insertGhostPos = null;
    };
  });

  function onInsertGhostMove(e: PointerEvent) {
    insertGhostPos = { x: e.clientX, y: e.clientY };
  }

  function onInsertGhostKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") clearGraphInsert();
  }

  function onInsertGhostClick(e: PointerEvent) {
    const pending = pendingGraphInsert();
    if (!pending) return;
    const rect = container?.getBoundingClientRect();
    if (!rect || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
    e.preventDefault();
    e.stopPropagation();
    const worldPos = screenToWorld({ x: e.clientX, y: e.clientY });
    const typeId = pending.kind === "mapa" ? "mapa/map_source"
      : pending.kind === "segment" ? "segmentacja/segment_source" : "widmo/spectrum_source";
    addNode(typeId, worldPos);
    const created = graph.nodes[graph.nodes.length - 1];
    if (pending.kind === "widmo") setNodeSpectrumSource(created, pending.savedSpectrumId);
    else setNodeSavedMap(created, pending.savedMapId);
    clearGraphInsert();
  }

  // ── Dane zapisanych map — pełne 2D array wczytywane leniwie per node ─────
  let mapData = $state<Record<string, SavedPixelMap>>({});
  let loadingIds = $state<Set<string>>(new Set());

  async function ensureMapLoaded(id: string | undefined) {
    if (!id || mapData[id] || loadingIds.has(id)) return;
    loadingIds = new Set(loadingIds).add(id);
    try {
      const full = await fetchSavedMapData(id);
      mapData = { ...mapData, [id]: full };
    } catch {
      // pomiń — node pokaże błąd "wybrana mapa została usunięta" / "wczytywanie…"
    } finally {
      const next = new Set(loadingIds);
      next.delete(id);
      loadingIds = next;
    }
  }

  $effect(() => {
    for (const n of graph.nodes) {
      if (n.type === "mapa/map_source" || n.type === "segmentacja/segment_source") ensureMapLoaded(n.savedMapId);
    }
  });

  function savedMapExists(id: string): boolean {
    return savedMapsList().some((m) => m.id === id);
  }

  // ── "Mapa z m/z" (mapa/mz_source): zapytanie /ion_image liczone na żądanie,
  // cache po (zestaw, m/z, tol) — kilka node'ów z tym samym zapytaniem dzieli jedno pobranie. ──
  let ionData = $state<Record<string, IonImageResponse>>({});
  let ionLoading = new Set<string>();
  let ionErrors = $state<Record<string, string>>({});

  async function ensureIonLoaded(node: GraphNode) {
    const mz = Number(node.params.mz);
    const tol = Number(node.params.tol);
    const dataset = String(node.params.dataset ?? "");
    if (!Number.isFinite(mz) || !Number.isFinite(tol) || tol <= 0) return;
    const key = ionQueryKey(dataset, mz, tol);
    if (ionData[key] || ionLoading.has(key)) return;
    ionLoading.add(key);
    try {
      const resp = dataset === RAW_DATASET_ID ? await fetchIonImageRaw(mz, tol) : await fetchIonImage(mz, tol, dataset || undefined);
      ionData = { ...ionData, [key]: resp };
      if (ionErrors[key]) { const { [key]: _drop, ...rest } = ionErrors; ionErrors = rest; }
    } catch (e) {
      ionErrors = { ...ionErrors, [key]: e instanceof Error ? e.message : "błąd pobierania" };
    } finally {
      ionLoading.delete(key);
    }
  }

  $effect(() => {
    for (const n of graph.nodes) if (n.type === "mapa/mz_source") ensureIonLoaded(n);
  });

  // ── "Mapa z rankingu" (markery/top_map): mapa kolumny macierzy markerów, cache po
  // (macierz, pik) — jak ionData dla mapa/mz_source. ─────────────────────────
  let markerImgData = $state<Record<string, IonImageResponse>>({});
  const markerImgLoading = new Set<string>();

  async function ensureMarkerImage(matrixId: string, peak: number) {
    const key = markerImageKey(matrixId, peak);
    if (markerImgData[key] || markerImgLoading.has(key)) return;
    markerImgLoading.add(key);
    try {
      const resp = await fetchMarkerImage(matrixId, peak);
      markerImgData = { ...markerImgData, [key]: resp };
    } catch {
      // node pokaże "wczytywanie…"; najczęściej macierz trzeba przeliczyć ("Przetwórz")
    } finally {
      markerImgLoading.delete(key);
    }
  }

  /** Tkanki dostępne w odpowiedzi dla bieżącego zapytania node'a (do dropdownu "tkanka"). */
  function ionTissues(node: GraphNode): { id: string; label: string }[] {
    const resp = ionData[ionQueryKey(String(node.params.dataset ?? ""), Number(node.params.mz), Number(node.params.tol))];
    const custom = wsGet<Record<string, string>>("dane_tissueLabels", {});
    return resp ? Object.entries(resp.tissues).map(([id, t]) => ({ id, label: custom[id] || t.label })) : [];
  }

  // ── Dane zapisanych widm — analogiczne do mapData/ensureMapLoaded powyżej,
  // ale osobny cache (inna biblioteka, inny kształt danych: mz/intensity). ──
  let spectrumData = $state<Record<string, SavedSpectrum>>({});
  let loadingSpectrumIds = $state<Set<string>>(new Set());

  async function ensureSpectrumLoaded(id: string | undefined) {
    if (!id || spectrumData[id] || loadingSpectrumIds.has(id)) return;
    loadingSpectrumIds = new Set(loadingSpectrumIds).add(id);
    try {
      const full = await fetchSavedSpectrumData(id);
      spectrumData = { ...spectrumData, [id]: full };
    } catch {
      // pomiń — node pokaże błąd "wybrane widmo zostało usunięte" / "wczytywanie…"
    } finally {
      const next = new Set(loadingSpectrumIds);
      next.delete(id);
      loadingSpectrumIds = next;
    }
  }

  $effect(() => {
    for (const n of graph.nodes) {
      if (n.type === "widmo/spectrum_source") ensureSpectrumLoaded(n.savedSpectrumId);
    }
  });

  function savedSpectrumExists(id: string): boolean {
    return savedSpectraList().some((s) => s.id === id);
  }

  // Mapa m/z to coś innego niż segment (patrz SegmentValue w nodegraph.ts) —
  // "Mapa m/z" pokazuje więc tylko zapisy NIE będące segmentem, a "Zapisany
  // segment" odwrotnie: tylko zapisy BĘDĄCE segmentem. Bez tego dałoby się
  // wczytać zapisany segment jako zwykłą mapę intensywności i odwrotnie.
  let nonSegmentSavedMaps = $derived(savedMapsList().filter((m) => m.mode !== "segment"));
  let segmentSavedMaps = $derived(savedMapsList().filter((m) => m.mode === "segment"));

  // Wydajność: dawniej evalNode() wołał evaluateGraphNode() z NOWĄ, pustą mapą
  // memo za każdym wywołaniem — a jest wołany osobno dla każdego node'a
  // (wielokrotnie per node: nodeHeight/previewHeight/podgląd), więc koszt
  // liczenia całego grafu rósł do O(N²) (albo gorzej) przy każdym renderze.
  // Jedna współdzielona mapa memo, przeliczana raz per zmianę grafu/danych
  // wejściowych, sprowadza to do O(N+E) — każdy node liczony dokładnie raz.
  // Workspace LC-MS: uniwersum próbek (cechy liczone na wszystkich włączonych) i ich etykiety.
  let lcmsUniverse = $derived(enabledSampleIds());
  let lcmsLabels = $derived(Object.fromEntries(lcmsSamples().map((s) => [s.id, sampleLabel(s.id)])));

  let evalMemo = $derived.by(() => {
    const memo = new Map<string, EvalOutcome>();
    const ctx: EvalContext = { ionCache: ionData, tissueLabels: wsGet<Record<string, string>>("dane_tissueLabels", {}), mapCache: mapData, savedMapExists, spectrumCache: spectrumData, savedSpectrumExists, markerImageCache: markerImgData, lcmsUniverse, lcmsLabels };
    for (const n of graph.nodes) evaluateGraphNode(graph, n.id, ctx, memo);
    return memo;
  });
  function evalNode(nodeId: string): EvalOutcome {
    return evalMemo.get(nodeId) ?? { ok: false, error: "brak węzła" };
  }
  /** Wartość płynąca KRAWĘDZIĄ — jak evalNode(edge.from), ale z mapowaniem na konkretne gniazdo
   * wyjściowe (NodeTypeDef.selectOutput, np. drugie wyjście "Ranking łączony" = widmo). */
  function evalEdge(edge: GraphEdge): EvalOutcome {
    const r = evalNode(edge.from);
    if (!r.ok) return r;
    const from = nodeById.get(edge.from);
    const select = from ? NODE_TYPES[from.type]?.selectOutput : undefined;
    return select ? { ok: true, value: select(r.value, edge.fromSocket) } : r;
  }

  // Memo per obiekt wartości (jak zestawTraces) — ten sam MapaValue daje ten
  // sam TissueImage, więc IonCanvas nie przerysowuje się (ani nie liczy
  // maxOf po całej mapie), dopóki graf faktycznie nie przeliczy node'a.
  const resultTissueMemo = new WeakMap<MapaValue, TissueImage>();
  function resultTissue(r: MapaValue): TissueImage {
    let t = resultTissueMemo.get(r);
    if (!t) {
      t = { label: r.tissueLabel || r.tissueId, data: r.data, mask: r.mask, width: r.width, height: r.height, vmax: maxOf(r.data) };
      resultTissueMemo.set(r, t);
    }
    return t;
  }
  const widmoTraceMemo = new WeakMap<WidmoValue, { mz: number[]; intensity: number[]; label: string; color: string }[]>();
  function widmoTraces(w: WidmoValue) {
    let t = widmoTraceMemo.get(w);
    if (!t) {
      t = [{ mz: w.mz, intensity: w.intensity, label: w.label, color: "#5b9bd5" }];
      widmoTraceMemo.set(w, t);
    }
    return t;
  }

  let zoomTissue = $state<TissueImage | null>(null);
  let zoomWidmoTraces = $state<{ mz: number[]; intensity: number[]; label: string; color: string }[] | null>(null);

  const savedMapModeLabel: Record<string, string> = { ...COMBINE_MODE_LABELS, single: "pojedyncza", segment: "segment" };

  // ── Pan / zoom ───────────────────────────────────────────────────────
  let container = $state<HTMLDivElement | null>(null);
  let viewport = $derived(graph.viewport);

  // WYDAJNOŚĆ (pan/zoom): viewport jest mutowany W MIEJSCU (`graph.viewport = v`),
  // NIE przez `graph = { ...graph, viewport }`. Podmiana całego `graph`
  // unieważniała każdy odczyt `graph.nodes`/`graph.edges` — evalMemo liczył
  // od nowa CAŁY graf, a każdy podgląd (IonCanvas, Plotly) rysował się od nowa
  // przy KAŻDYM zdarzeniu wheel, stąd lag rosnący z liczbą node'ów. Mutacja
  // pola proxy `$state` unieważnia tylko odczyty `graph.viewport`.
  // Zmiana widoku nie trafia też do historii Ctrl+Z (snapshot = głęboki klon
  // całego grafu) i jest zapisywana z dłuższym debounce'em.
  let viewportSaveTimer: ReturnType<typeof setTimeout> | null = null;
  function setViewport(v: GraphViewport) {
    graph.viewport = v;
    if (viewportSaveTimer) clearTimeout(viewportSaveTimer);
    viewportSaveTimer = setTimeout(() => {
      viewportSaveTimer = null;
      if (activeGraphId) scheduleSaveNodeGraph(activeGraphId, graph);
    }, 1000);
  }
  function setViewportSilent(v: GraphViewport) {
    graph.viewport = v;
  }
  /** Zapisuje od razu oczekującą (debounced) zmianę widoku — przed
   * przełączeniem grafu / zamknięciem, żeby nie zgubić ostatniego pan/zoom. */
  function flushViewportSave() {
    if (!viewportSaveTimer) return;
    clearTimeout(viewportSaveTimer);
    viewportSaveTimer = null;
    if (activeGraphId) scheduleSaveNodeGraph(activeGraphId, graph);
  }

  function screenToWorld(p: { x: number; y: number }): { x: number; y: number } {
    const rect = container?.getBoundingClientRect();
    const sx = p.x - (rect?.left ?? 0);
    const sy = p.y - (rect?.top ?? 0);
    return { x: (sx - viewport.x) / viewport.zoom, y: (sy - viewport.y) / viewport.zoom };
  }

  /** Jak screenToWorld, ale wejście jest już współrzędną względną kontenera
   * (tak jak przechowuje ją zaznaczanie prostokątem — patrz marqueeStartScreen). */
  function containerRelToWorld(p: { x: number; y: number }): { x: number; y: number } {
    return { x: (p.x - viewport.x) / viewport.zoom, y: (p.y - viewport.y) / viewport.zoom };
  }

  // Globalne (nie per-workspace), współdzielone ze WSZYSTKIMI Node Graphami
  // oraz Tablicą — patrz appSettings.svelte.ts, zmieniane z zakładki Ustawienia.
  let zoomSensitivity = $derived(getSetting("canvasZoomSensitivity", 1));
  let panSensitivity = $derived(getSetting("canvasPanSensitivity", 1));

  // Trackpad potrafi wysłać kilka zdarzeń wheel na klatkę — zamiast
  // aktualizować widok przy każdym, zbieramy je w `pendingWheel` (na lokalnej
  // kopii widoku) i stosujemy RAZ per klatkę (requestAnimationFrame).
  let pendingWheel: GraphViewport | null = null;
  let wheelRaf = 0;
  // Klasa `.moving` (will-change: transform) tylko W TRAKCIE pan/zoom —
  // przeglądarka przesuwa wtedy gotową warstwę GPU zamiast repaintu całej
  // treści; zdejmowana po chwili bezczynności, żeby po zoomie tekst/podglądy
  // zostały przerysowane ostro w nowej skali.
  let viewMoving = $state(false);
  let viewMovingTimer: ReturnType<typeof setTimeout> | null = null;

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const rect = container?.getBoundingClientRect();
    const v = pendingWheel ?? { ...viewport };
    if (e.ctrlKey || e.metaKey) {
      const pointer = { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
      const oldScale = v.zoom;
      const pointTo = { x: (pointer.x - v.x) / oldScale, y: (pointer.y - v.y) / oldScale };
      const dir = e.deltaY > 0 ? -1 : 1;
      const newScale = Math.max(0.2, Math.min(3, oldScale * (1 + dir * 0.08 * zoomSensitivity)));
      pendingWheel = { zoom: newScale, x: pointer.x - pointTo.x * newScale, y: pointer.y - pointTo.y * newScale };
    } else {
      pendingWheel = { ...v, x: v.x - e.deltaX * panSensitivity, y: v.y - e.deltaY * panSensitivity };
    }
    if (!viewMoving) viewMoving = true;
    if (viewMovingTimer) clearTimeout(viewMovingTimer);
    viewMovingTimer = setTimeout(() => { viewMoving = false; }, 200);
    if (!wheelRaf) {
      wheelRaf = requestAnimationFrame(() => {
        wheelRaf = 0;
        if (pendingWheel) setViewport(pendingWheel);
        pendingWheel = null;
      });
    }
  }

  let dotSpacingWorld = $derived.by(() => {
    let level = 26;
    while (level * viewport.zoom < 16) level *= 2;
    while (level * viewport.zoom > 42) level /= 2;
    return level;
  });
  const dotRadius = 1.3;

  function outputKind(node: GraphNode): PortKind | undefined {
    return NODE_TYPES[node.type]?.outputs[0]?.kind;
  }

  function nodeWidth(node: GraphNode): number {
    if (node.type === "mapa/map_source" || node.type === "mapa/mz_source") return 240;
    if (node.type === "mapa/combine") return 240;
    if (node.type === "mapa/save_output") return 230;
    if (node.type === "mapa/curve") return 230;
    if (node.type === "segmentacja/kmeans") return 250;
    if (node.type === "segmentacja/select_segments") return 230;
    if (node.type === "segmentacja/merge_segments") return 240;
    if (node.type === "segmentacja/segments_to_segmentation") return 240;
    if (node.type === "segmentacja/remove_islands") return 230;
    if (node.type === "segmentacja/local_density") return 230;
    if (node.type === "segmentacja/morphology") return 250;
    if (node.type === "segmentacja/keep_largest") return 230;
    if (node.type === "segmentacja/active_contour") return 230;
    if (node.type === "segmentacja/spectral_refine") return 250;
    if (node.type === "segmentacja/segment_source") return 240;
    if (node.type === "segmentacja/save_segment") return 230;
    if (node.type === "widmo/spectrum_source") return 240;
    if (node.type === "widmo/from_segment") return 240;
    if (node.type === "widmo/combine") return 240;
    if (node.type === "widmo/compare") return 260;
    if (node.type === "widmo/mz_list") return 260;
    if (node.type === "widmo/save_spectrum") return 230;
    if (node.type === "lcms/set_samples") return 260;
    if (node.type === "analiza/set_tissues") return 250;
    if (node.type === "analiza/set_segments") return 240;
    if (node.type === "analiza/set_spectra") return 230;
    if (node.type === "analiza/preprocess") return 260;
    if (node.type === "analiza/mean_spectrum") return 230;
    if (node.type === "analiza/pls_da") return 270;
    if (node.type === "analiza/top_mz") return 290;
    if (node.type === "markery/peaks" || node.type === "markery/matrix") return 280;
    if (node.type === "markery/peak_filter") return 260;
    if (node.type === "markery/table") return 400;
    if (node.type.startsWith("markery/")) return 300;
    if (node.type === "widmo/transform") return 220;
    if (node.type === "obraz/quality") return 280;
    if (node.type === "obraz/objects" || node.type === "obraz/method_noise") return 270;
    if (node.type.startsWith("obraz/")) return 250;
    return 210;
  }

  /** Zapis mapy jako PNG (aktualna paleta, tło poza tkanką przezroczyste, skalowanie bez wygładzania). */
  function exportMapPng(m: MapaValue, scale: number): void {
    const src = document.createElement("canvas");
    renderToCanvas(src.getContext("2d")!, m.data, m.mask);
    const out = document.createElement("canvas");
    out.width = src.width * scale;
    out.height = src.height * scale;
    const ctx = out.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, out.width, out.height);
    const a = document.createElement("a");
    a.href = out.toDataURL("image/png");
    a.download = `${m.tissueLabel || "mapa"}.png`;
    a.click();
  }

  /** Węzły czysto podglądowe — brak wartości wyjściowej, więc nie pokazują błędu "brak wyniku". */
  const PREVIEW_ONLY_TYPES = new Set(["widmo/compare", "widmo/mz_list", "analiza/top_mz", "markery/table", "obraz/quality", "obraz/export_png"]);

  /** Wysokość listy parametrów renderowanej przez snippet `paramList` (bez wolnych tekstowych). */
  function paramsHeight(node: GraphNode): number {
    return (NODE_TYPES[node.type]?.params ?? []).filter((p) => !(typeof p.default === "string" && !p.options)).length * 40;
  }
  const RANK_TABLE_H = 150;

  const PREVIEW_MIN_H = 90;
  const PREVIEW_MAX_H = 320;
  function previewHeight(node: GraphNode): number {
    const outcome = evalNode(node.id);
    const w = nodeWidth(node) - 20;
    if (outcome.ok && "width" in outcome.value && outcome.value.width > 0 && outcome.value.height > 0) {
      const ratio = outcome.value.height / outcome.value.width;
      return Math.max(PREVIEW_MIN_H, Math.min(PREVIEW_MAX_H, Math.round(w * ratio)));
    }
    return 130;
  }

  // Wydajność: jak evalMemo powyżej — dawniej filtrowało całą tablicę
  // graph.edges przy KAŻDYM wywołaniu (wołane wielokrotnie per node), O(N·E)
  // łącznie. Budowane raz per zmianę grafu, odczyt jest O(1).
  let edgesByTarget = $derived.by(() => {
    const m = new Map<string, GraphEdge[]>();
    for (const e of graph.edges) {
      const key = `${e.to}:${e.toSocket}`;
      const arr = m.get(key);
      if (arr) arr.push(e); else m.set(key, [e]);
    }
    return m;
  });
  function inputsFor(node: GraphNode, socketId: string): GraphEdge[] {
    return edgesByTarget.get(`${node.id}:${socketId}`) ?? [];
  }

  function nodeHeight(node: GraphNode): number {
    let h = 30 + 20; // header + body padding
    if (node.type === "mapa/map_source") {
      h += 30 + 22;
      if (node.expanded) h += 90;
    } else if (node.type === "mapa/mz_source") {
      h += 34 * 4 + 16 + (ionErrors[ionQueryKey(String(node.params.dataset ?? ""), Number(node.params.mz), Number(node.params.tol))] ? 18 : 0);
    } else if (node.type === "mapa/intensity_range") {
      h += 50;
    } else if (node.type === "mapa/curve") {
      h += 110 + 20;
    } else if (node.type === "mapa/combine") {
      h += 34 + Math.max(1, inputsFor(node, "in").length) * 24;
    } else if (node.type === "mapa/save_output") {
      h += 30 + 34 + 16;
    } else if (node.type === "segmentacja/kmeans") {
      h += 40; // dropbox algorytmu
      h += (node.params.algorithm as string) === "dbscan" ? 80 : 40; // eps+minPts (2 pola) albo k (1 pole)
      h += Math.max(1, inputsFor(node, "in").length) * 24 + 10;
      h += 34 + 16;
    } else if (node.type === "segmentacja/select_segments") {
      const inEdge = graph.edges.find((e) => e.to === node.id && e.toSocket === "in");
      const inOutcome = inEdge ? evalEdge(inEdge) : null;
      const kCount = inOutcome?.ok && inOutcome.value.kind === "segmentacja" ? inOutcome.value.legend.length : 1;
      h += Math.max(1, kCount) * 22 + 10;
    } else if (node.type === "segmentacja/merge_segments") {
      h += 34 + Math.max(1, inputsFor(node, "in").length) * 24;
    } else if (node.type === "segmentacja/segments_to_segmentation") {
      h += 10 + Math.max(1, inputsFor(node, "in").length) * 24;
    } else if (node.type === "segmentacja/remove_islands") {
      h += 40 + 26; // suwak + checkbox "odwróć kolory"
    } else if (node.type === "segmentacja/local_density") {
      h += 40 + 40; // suwak promienia + suwak progu
    } else if (node.type === "segmentacja/morphology") {
      h += 40 + 40 + 40; // dropbox operacji, dropbox kształtu, suwak promienia
    } else if (node.type === "segmentacja/keep_largest") {
      h += 40; // suwak K
    } else if (node.type === "segmentacja/active_contour") {
      h += 40 * 2 + 34 + 16; // 2 suwaki (iteracje, wygładzanie) + przycisk "Przetwórz" + status
    } else if (node.type === "segmentacja/spectral_refine") {
      h += 40 * 2 + 34 + 34 + 16; // 2 suwaki + dropdown zestawu danych + przycisk + status
    } else if (node.type === "segmentacja/segment_source") {
      h += 30 + 22;
      if (node.expanded) h += 70;
    } else if (node.type === "segmentacja/save_segment") {
      h += 30 + 34 + 16;
    } else if (node.type === "widmo/spectrum_source") {
      h += 30 + 22;
      if (node.expanded) h += 70;
    } else if (node.type === "widmo/from_segment") {
      h += 34 + 34 + 34 + 16;
    } else if (node.type === "widmo/combine") {
      h += 34 + Math.max(1, inputsFor(node, "in").length) * 24;
    } else if (node.type === "widmo/normalize") {
      h += 34;
    } else if (node.type === "widmo/smooth" || node.type === "widmo/baseline" || node.type === "widmo/peakpick") {
      h += paramsHeight(node) + 34 + 16;
    } else if (node.type === "widmo/transform") {
      h += paramsHeight(node);
    } else if (node.type === "widmo/compare") {
      h += 22 + Math.max(1, inputsFor(node, "a").length) * 24;
      h += 22 + Math.max(1, inputsFor(node, "b").length) * 24;
      h += 30; // checkbox "pokaż różnicę"
      h += 180; // podgląd wykresu — węzeł podglądowy, większy niż domyślny (kind-gate go nie obejmuje, patrz niżej)
    } else if (node.type === "widmo/mz_list") {
      h += 40 * 2; // dwa suwaki progów (dolny/górny)
      h += 180 + 10; // podgląd wykresu z liniami progów
      h += 40 + 34; // pole z listą m/z do skopiowania + przycisk "Kopiuj"
    } else if (node.type === "widmo/save_spectrum") {
      h += 30 + 34 + 16;
    } else if (node.type === "lcms/set_samples") {
      const nParams = node.params.feature === "summed" ? 1 : 4;
      h += 40 + 40 * nParams + 26 + Math.min(150, lcmsSamples().length * 20 + 10) + 34 + 16;
    } else if (node.type === "analiza/set_tissues") {
      const ds = String(node.params.dataset ?? "");
      h += 34 + 34 + Math.min(150, (tissuesByDataset[ds]?.length ?? 1) * 20 + 10) + 34 + 16;
    } else if (node.type === "analiza/set_segments") {
      h += 34 + 34 + 10 + Math.max(1, inputsFor(node, "in").length) * 24 + 34 + 16;
    } else if (node.type === "analiza/set_spectra") {
      h += 10 + Math.max(1, inputsFor(node, "in").length) * 24;
    } else if (node.type === "analiza/preprocess") {
      h += 40 * 4 + 34 + 34 + 16;
    } else if (node.type === "analiza/mean_spectrum") {
      h += 34;
    } else if (node.type === "analiza/pls_da") {
      h += 40 * 4 + 34 + 34 + 34 + 16 + (node.plsCache ? 58 : 0);
    } else if (node.type === "markery/peaks") {
      h += paramsHeight(node) + 34 + 16 + 190;
    } else if (node.type === "markery/peak_filter") {
      h += paramsHeight(node) + 52 + 190;
    } else if (node.type === "markery/matrix") {
      h += 40 + paramsHeight(node) + 22 + Math.max(1, inputsFor(node, "roi").length) * 24 + 10 + 34 + 16;
      h += node.matrixCache ? 16 * (node.matrixCache.info.tissues.length + 1) + 6 : 0;
    } else if (node.type === "markery/spatial" || node.type === "markery/coloc") {
      h += paramsHeight(node) + 34 + 16 + RANK_TABLE_H;
    } else if (node.type === "markery/contrast") {
      h += paramsHeight(node) + 22 + Math.max(1, inputsFor(node, "seg").length) * 24 + 10 + 34 + 16 + RANK_TABLE_H;
      h += node.rankingCache?.note ? 40 : 0;
    } else if (node.type === "markery/consistency" || node.type === "markery/combine") {
      h += paramsHeight(node) + RANK_TABLE_H;
    } else if (node.type === "markery/top_map") {
      h += paramsHeight(node) + 40 + RANK_TABLE_H;
    } else if (node.type === "markery/table") {
      h += paramsHeight(node) + 300 + 8 + 34 * 2 + 16;
    } else if (node.type === "obraz/quality") {
      h += 230;
    } else if (node.type === "obraz/export_png") {
      h += paramsHeight(node) + 34 + 40;
    } else if (node.type.startsWith("obraz/")) {
      h += paramsHeight(node) + 34;
      if (node.type === "obraz/objects") h += 140;
      if (node.type === "obraz/method_noise") h += 20;
    } else if (node.type === "analiza/top_mz") {
      h += 40 * 2 + 34; // k, odstęp, kierunek
      h += 180 + 10; // wykres z markerami
      h += 130 + 8; // tabela rankingu
      h += 40 + 34; // lista m/z + przycisk "Kopiuj"
    }
    const kind = outputKind(node);
    if (kind === "mapa" || kind === "segmentacja" || kind === "segment" || kind === "widmo" || kind === "zestaw") h += previewHeight(node) + 10;
    else if (!PREVIEW_ONLY_TYPES.has(node.type)) h += 22;
    return Math.max(h, 80);
  }

  /** "F" — dopasowuje widok do zaznaczonych node'ów, jeśli coś jest
   * zaznaczone (`selectedNodeIds`), inaczej (jak dawniej) do wszystkich. */
  function fitAll() {
    if (!container || graph.nodes.length === 0) return;
    const targets = selectedNodeIds.size > 0 ? graph.nodes.filter((n) => selectedNodeIds.has(n.id)) : graph.nodes;
    if (targets.length === 0) return;
    const rect = container.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of targets) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + nodeWidth(n));
      maxY = Math.max(maxY, n.y + nodeHeight(n));
    }
    const pad = 48;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const availW = Math.max(1, rect.width - pad * 2);
    const availH = Math.max(1, rect.height - pad * 2);
    const zoom = Math.max(0.2, Math.min(2, Math.min(availW / contentW, availH / contentH)));
    setViewportSilent({ zoom, x: pad - minX * zoom, y: (rect.height - contentH * zoom) / 2 - minY * zoom });
  }

  let fitPending = false;
  function queueFitAll() {
    fitPending = true;
    let attempts = 0;
    const tryFit = () => {
      if (!fitPending) return;
      attempts += 1;
      const rect = container?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        fitPending = false;
        fitAll();
      } else if (attempts < 120) {
        requestAnimationFrame(tryFit);
      } else {
        fitPending = false;
      }
    };
    requestAnimationFrame(tryFit);
  }

  let wasVisible = $state(visible);
  $effect(() => {
    const becameVisible = visible && !wasVisible;
    wasVisible = visible;
    if (becameVisible) queueFitAll();
  });

  onMount(() => { queueFitAll(); });

  // ── Zaznaczanie: pojedyncze/grupowe (shift), przeciąganie grupy,
  // zaznaczanie prostokątem (marquee) na pustym płótnie ─────────────────
  let selectedNodeIds = $state<Set<string>>(new Set());
  let marqueeActive = $state(false);
  let marqueeShift = false;
  let marqueeStartScreen = $state({ x: 0, y: 0 });
  let marqueeCurScreen = $state({ x: 0, y: 0 });

  // ── Node dragging (pojedynczy albo cała zaznaczona grupa naraz) ───────
  // WYDAJNOŚĆ: `graph.nodes` jest jedyną zależnością `evalMemo` (patrz wyżej)
  // — gdyby pointermove podczas przeciągania mutował `graph.nodes[idx]` na
  // KAŻDĄ klatkę (jak robiło to wcześniej), evalMemo przeliczałoby CAŁY graf
  // (evaluate() każdego node'a, w tym realne operacje na pełnych mapach
  // pikseli) przy każdym ruchu myszy — przy wielu node'ach to był główny
  // powód laga przy przeciąganiu. Dlatego pozycja w trakcie przeciągania
  // żyje WYŁĄCZNIE w `dragLiveOffset` (lekki, osobny `$state`, nie czytany
  // przez evalMemo) — `graph.nodes` dostaje JEDNO zbiorcze zapisanie dopiero
  // na pointerup (patrz effectiveNodePos/onNodeHeaderPointerUp).
  let dragNodeId = $state<string | null>(null);
  let dragStart = { x: 0, y: 0 };
  let dragGroupOrigin = new Map<string, { x: number; y: number }>();
  let dragLiveOffset = $state<{ dx: number; dy: number } | null>(null);

  /** Pozycja node'a do renderowania/portów — podczas przeciągania zwraca
   * pozycję przesuniętą o `dragLiveOffset` (bez dotykania `graph.nodes`),
   * dla pozostałych node'ów zwraca ich prawdziwe `x`/`y`. */
  function effectiveNodePos(node: GraphNode): { x: number; y: number } {
    // Najpierw (nie-reaktywny) test przynależności do przeciąganej grupy, a
    // dopiero potem odczyt `dragLiveOffset` — dzięki temu tylko PRZECIĄGANE
    // node'y (i ich krawędzie) subskrybują `dragLiveOffset` i przerysowują
    // się na każdą klatkę; reszta zależy tylko od `dragNodeId` (2 zmiany/drag).
    if (dragNodeId) {
      const origin = dragGroupOrigin.get(node.id);
      if (origin && dragLiveOffset) return { x: origin.x + dragLiveOffset.dx, y: origin.y + dragLiveOffset.dy };
    }
    return { x: node.x, y: node.y };
  }

  function onNodeHeaderPointerDown(e: PointerEvent, node: GraphNode) {
    if ((e.target as HTMLElement).closest(".node-info, .node-menu-trigger")) return;
    e.stopPropagation();
    if (!e.shiftKey) selectedNoteIds = new Set();
    if (e.shiftKey) {
      const next = new Set(selectedNodeIds);
      if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
      selectedNodeIds = next;
    } else if (!selectedNodeIds.has(node.id)) {
      selectedNodeIds = new Set([node.id]);
    }
    dragNodeId = node.id;
    dragStart = { x: e.clientX, y: e.clientY };
    dragGroupOrigin = new Map(
      graph.nodes.filter((n) => selectedNodeIds.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]),
    );
    if (dragGroupOrigin.size === 0) dragGroupOrigin.set(node.id, { x: node.x, y: node.y });
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }

  /** Zaznaczenie BEZ przeciągania, dla kliknięć gdziekolwiek indziej na karcie
   * node'a (nie tylko na nagłówku) — np. w tło/etykiety w `.mnode-body`, które
   * nie są same w sobie kontrolką (te mają własny `onpointerdown` z
   * `stopPropagation()` i tu w ogóle nie dotrą). Bez tego trzeba było trafić
   * dokładnie w wąski pasek nagłówka, żeby zaznaczyć node pod Ctrl+C — inaczej
   * niż w Tablicy, gdzie całe obiekty są klikalne. Zatrzymuje propagację, żeby
   * canvas nie zaczął jednocześnie marquee-zaznaczania (patrz onCanvasPointerDown). */
  function onNodeBodyPointerDown(e: PointerEvent, node: GraphNode) {
    e.stopPropagation();
    if (!e.shiftKey) selectedNoteIds = new Set();
    if (e.shiftKey) {
      const next = new Set(selectedNodeIds);
      if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
      selectedNodeIds = next;
    } else if (!selectedNodeIds.has(node.id)) {
      selectedNodeIds = new Set([node.id]);
    }
  }
  function onNodeHeaderPointerMove(e: PointerEvent) {
    if (!dragNodeId) return;
    const dx = (e.clientX - dragStart.x) / viewport.zoom;
    const dy = (e.clientY - dragStart.y) / viewport.zoom;
    dragLiveOffset = { dx, dy };
  }
  function onNodeHeaderPointerUp() {
    if (dragNodeId) {
      // Jeden zbiorczy zapis do graph.nodes na koniec przeciągania — patrz
      // komentarz przy dragLiveOffset. `dragLiveOffset` może być `null`, gdy
      // pointerdown→pointerup nastąpiło bez żadnego pointermove (zwykły
      // klik, nie drag) — wtedy nie ma czego commitować.
      if (dragLiveOffset) {
        const { dx, dy } = dragLiveOffset;
        // Mutacja x/y W MIEJSCU (nie `graph.nodes[idx] = {...}`) — podmiana
        // elementu tablicy unieważniała `graph.nodes`, więc puszczenie
        // przeciąganego node'a przeliczało cały graf i przerysowywało
        // wszystkie podglądy. evalMemo nie czyta x/y, więc teraz to tani zapis.
        for (const [id, origin] of dragGroupOrigin) {
          const n = nodeById.get(id);
          if (!n) continue;
          n.x = origin.x + dx;
          n.y = origin.y + dy;
        }
      }
      persist();
    }
    dragNodeId = null;
    dragGroupOrigin = new Map();
    dragLiveOffset = null;
    if (dragNoteId) persist();
    dragNoteId = null;
  }

  // ── Notatki tekstowe (pkt 8) — proste, niezależne od typu węzła adnotacje
  // na płótnie (patrz GraphTextNote w nodegraph.ts). Osobne, prostsze
  // zaznaczanie/przeciąganie niż node'y (bez przeciągania grupy naraz —
  // to rzadka, dodatkowa funkcja adnotacji, nie główny przepływ). ─────────
  let selectedNoteIds = $state<Set<string>>(new Set());
  let dragNoteId = $state<string | null>(null);
  let dragNoteStart = { x: 0, y: 0 };
  let dragNoteOrigin = { x: 0, y: 0 };

  function onNoteHeaderPointerDown(e: PointerEvent, note: GraphTextNote) {
    e.stopPropagation();
    if (!e.shiftKey) selectedNodeIds = new Set();
    if (e.shiftKey) {
      const next = new Set(selectedNoteIds);
      if (next.has(note.id)) next.delete(note.id); else next.add(note.id);
      selectedNoteIds = next;
    } else if (!selectedNoteIds.has(note.id)) {
      selectedNoteIds = new Set([note.id]);
    }
    dragNoteId = note.id;
    dragNoteStart = { x: e.clientX, y: e.clientY };
    dragNoteOrigin = { x: note.x, y: note.y };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onNoteHeaderPointerMove(e: PointerEvent) {
    if (!dragNoteId) return;
    const dx = (e.clientX - dragNoteStart.x) / viewport.zoom;
    const dy = (e.clientY - dragNoteStart.y) / viewport.zoom;
    const idx = graph.notes.findIndex((n) => n.id === dragNoteId);
    if (idx === -1) return;
    graph.notes[idx] = { ...graph.notes[idx], x: dragNoteOrigin.x + dx, y: dragNoteOrigin.y + dy };
  }

  function setNoteText(note: GraphTextNote, text: string) {
    const idx = graph.notes.findIndex((n) => n.id === note.id);
    if (idx === -1) return;
    graph.notes[idx] = { ...graph.notes[idx], text };
    persist();
  }

  /** Rozmiar zmienia się przez natywny uchwyt `resize:both` przeglądarki na
   * <textarea> — `ResizeObserver` (zamiast np. "mouseup") łapie to NATYCHMIAST,
   * w trakcie przeciągania uchwytu, nie dopiero po puszczeniu przycisku (stąd
   * wcześniej trzeba było kliknąć gdzie indziej i z powrotem, żeby wygląd się
   * odświeżył). Szuka po `noteId`, nie po zamkniętej referencji `note` — ta
   * może być nieaktualna (obiekt zastępowany przy każdej edycji), a id się
   * nie zmienia. */
  function observeNoteResize(el: HTMLTextAreaElement, noteId: string) {
    const ro = new ResizeObserver(() => syncNoteSize(noteId, el));
    ro.observe(el);
    return { destroy() { ro.disconnect(); } };
  }

  function syncNoteSize(noteId: string, el: HTMLTextAreaElement) {
    const idx = graph.notes.findIndex((n) => n.id === noteId);
    if (idx === -1) return;
    const w = Math.round(el.clientWidth);
    const h = Math.round(el.clientHeight);
    if (w === graph.notes[idx].width && h === graph.notes[idx].height) return;
    graph.notes[idx] = { ...graph.notes[idx], width: w, height: h };
    persist();
  }

  function addTextNote() {
    const rect = container?.getBoundingClientRect();
    const center = rect ? containerRelToWorld({ x: rect.width / 2, y: rect.height / 2 }) : { x: 0, y: 0 };
    const note: GraphTextNote = {
      id: makeId("note"), x: center.x - 90, y: center.y - 40, width: 180, height: 80,
      text: "", color: "#ffffff", fontSize: 14, bold: false,
    };
    graph.notes.push(note);
    selectedNodeIds = new Set();
    selectedNoteIds = new Set([note.id]);
    persist();
  }

  function onCanvasPointerDown(e: PointerEvent) {
    closeMenus();
    if (e.button !== 0) return;
    const rect = container?.getBoundingClientRect();
    const p = { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
    marqueeShift = e.shiftKey;
    marqueeStartScreen = p;
    marqueeCurScreen = p;
    marqueeActive = true;
  }

  function finishMarquee() {
    marqueeActive = false;
    const dx = Math.abs(marqueeCurScreen.x - marqueeStartScreen.x);
    const dy = Math.abs(marqueeCurScreen.y - marqueeStartScreen.y);
    if (dx < 4 && dy < 4) {
      // Zwykłe kliknięcie pustego płótna (bez ruchu) — odznacza grupę, chyba
      // że trzymano shift (wtedy nic nie robimy, żeby nie skasować zaznaczenia
      // przez przypadkowy mikro-ruch podczas shift-klikania).
      if (!marqueeShift) { selectedNodeIds = new Set(); selectedNoteIds = new Set(); }
      return;
    }
    const a = containerRelToWorld(marqueeStartScreen);
    const b = containerRelToWorld(marqueeCurScreen);
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    const found = new Set(
      graph.nodes
        .filter((n) => n.x < maxX && n.x + nodeWidth(n) > minX && n.y < maxY && n.y + nodeHeight(n) > minY)
        .map((n) => n.id),
    );
    const foundNotes = new Set(
      graph.notes
        .filter((n) => n.x < maxX && n.x + n.width > minX && n.y < maxY && n.y + n.height > minY)
        .map((n) => n.id),
    );
    selectedNodeIds = marqueeShift ? new Set([...selectedNodeIds, ...found]) : found;
    selectedNoteIds = marqueeShift ? new Set([...selectedNoteIds, ...foundNotes]) : foundNotes;
  }

  // ── Połączenia — gniazda typowane, łączy się tylko ten sam `kind` ───────
  interface DragConn { nodeId: string; socketId: string; direction: "in" | "out"; kind: PortKind; x: number; y: number; }
  let connDrag = $state<DragConn | null>(null);
  let cursorWorld = $state<{ x: number; y: number }>({ x: 0, y: 0 });
  let lastMouseClient = { x: 0, y: 0 };

  const HEADER_H = 30;
  const ROW_H = 20;

  function portPos(node: GraphNode, direction: "in" | "out", socketId: string): { x: number; y: number } {
    const def = NODE_TYPES[node.type];
    const sockets = direction === "in" ? def?.inputs ?? [] : def?.outputs ?? [];
    const idx = Math.max(0, sockets.findIndex((s) => s.id === socketId));
    const pos = effectiveNodePos(node);
    return { x: pos.x + (direction === "in" ? 0 : nodeWidth(node)), y: pos.y + HEADER_H / 2 + idx * ROW_H };
  }

  function onPortPointerDown(e: PointerEvent, node: GraphNode, direction: "in" | "out", socket: PortSocketDef) {
    e.stopPropagation();
    cursorWorld = screenToWorld({ x: e.clientX, y: e.clientY });
    if (direction === "in" && !socket.multi) {
      // Blender-style: chwytanie za końcówkę już podłączonego (single) wejścia
      // odłącza istniejące połączenie i zaczyna ciągnąć je od strony źródła.
      const existing = graph.edges.find((e2) => e2.to === node.id && e2.toSocket === socket.id);
      if (existing) {
        const sourceNode = graph.nodes.find((n) => n.id === existing.from);
        graph.edges = graph.edges.filter((e2) => e2.id !== existing.id);
        persist();
        if (sourceNode) {
          const outSocket = NODE_TYPES[sourceNode.type]?.outputs.find((s) => s.id === existing.fromSocket);
          if (outSocket) {
            const sp = portPos(sourceNode, "out", outSocket.id);
            connDrag = { nodeId: sourceNode.id, socketId: outSocket.id, direction: "out", kind: outSocket.kind, x: sp.x, y: sp.y };
            return;
          }
        }
      }
    }
    const p = portPos(node, direction, socket.id);
    connDrag = { nodeId: node.id, socketId: socket.id, direction, kind: socket.kind, x: p.x, y: p.y };
  }

  function onCanvasPointerMove(e: PointerEvent) {
    lastMouseClient = { x: e.clientX, y: e.clientY };
    // `cursorWorld` czyta tylko podgląd ciągniętego połączenia — liczony
    // (getBoundingClientRect + zapis $state) tylko wtedy, gdy jest potrzebny.
    if (connDrag) cursorWorld = screenToWorld(lastMouseClient);
    if (dragNodeId) onNodeHeaderPointerMove(e);
    if (dragNoteId) onNoteHeaderPointerMove(e);
    if (marqueeActive) {
      const rect = container?.getBoundingClientRect();
      marqueeCurScreen = { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
    }
  }

  const CONNECT_RADIUS_SCREEN = 26;
  function findNearestSocket(pos: { x: number; y: number }, wantDir: "in" | "out", excludeNodeId: string, wantKind: PortKind) {
    let best: { node: GraphNode; socket: PortSocketDef } | null = null;
    let bestDist = CONNECT_RADIUS_SCREEN / viewport.zoom;
    for (const n of graph.nodes) {
      if (n.id === excludeNodeId) continue;
      const def = NODE_TYPES[n.type];
      if (!def) continue;
      const sockets = wantDir === "in" ? def.inputs : def.outputs;
      for (const s of sockets) {
        if (s.kind !== wantKind) continue;
        const p = portPos(n, wantDir, s.id);
        const d = Math.hypot(p.x - pos.x, p.y - pos.y);
        if (d < bestDist) { bestDist = d; best = { node: n, socket: s }; }
      }
    }
    return best;
  }

  function onPortPointerUp(e: PointerEvent) {
    e.stopPropagation();
    // false: puszczenie DOKŁADNIE na (niepasującym) porcie to nie "puste
    // miejsce" — po prostu nic się nie łączy, bez otwierania wyszukiwarki.
    resolveConnection(false);
  }
  function onCanvasPointerUp(e: PointerEvent) {
    resolveConnection(true, e);
    onNodeHeaderPointerUp();
    if (marqueeActive) finishMarquee();
  }
  /** Puszczenie ciągniętego połączenia. Gdy trafia w pasujące gniazdo — łączy.
   * Gdy `openSearchIfEmpty` i miejsce jest puste (nic nie trafione) — zamiast
   * po prostu porzucić przeciąganie, otwiera wyszukiwarkę dodawania node'a w
   * tym miejscu, WSTĘPNIE PRZEFILTROWANĄ do typów mających pasujące gniazdo
   * (patrz `pendingConn` + `filteredTypes`); wybór typu w tej wyszukiwarce
   * od razu łączy nowy node (patrz `addNode`). */
  function resolveConnection(openSearchIfEmpty: boolean, e?: PointerEvent) {
    if (!connDrag) return;
    const wantDir: "in" | "out" = connDrag.direction === "out" ? "in" : "out";
    const target = findNearestSocket(screenToWorld(e ? { x: e.clientX, y: e.clientY } : lastMouseClient), wantDir, connDrag.nodeId, connDrag.kind);
    if (target) {
      finishConnection(connDrag, { nodeId: target.node.id, socketId: target.socket.id, direction: wantDir });
      connDrag = null;
    } else if (openSearchIfEmpty) {
      const drag = connDrag;
      connDrag = null;
      openPaletteAt(e?.clientX ?? lastMouseClient.x, e?.clientY ?? lastMouseClient.y, drag);
    } else {
      connDrag = null;
    }
  }

  function finishConnection(a: DragConn, b: { nodeId: string; socketId: string; direction: "in" | "out" }) {
    if (a.nodeId === b.nodeId) return; // no self-connect
    if (a.direction === b.direction) return; // must be in+out
    const fromId = a.direction === "out" ? a.nodeId : b.nodeId;
    const fromSocket = a.direction === "out" ? a.socketId : b.socketId;
    const toId = a.direction === "in" ? a.nodeId : b.nodeId;
    const toSocket = a.direction === "in" ? a.socketId : b.socketId;
    if (wouldCreateCycle(graph, fromId, toId)) return;
    const targetNode = graph.nodes.find((n) => n.id === toId);
    const targetSocket = targetNode ? NODE_TYPES[targetNode.type]?.inputs.find((s) => s.id === toSocket) : undefined;
    if (targetSocket?.multi) {
      if (graph.edges.some((e) => e.from === fromId && e.fromSocket === fromSocket && e.to === toId && e.toSocket === toSocket)) return;
      graph.edges.push({ id: makeId("edge"), from: fromId, fromSocket, to: toId, toSocket });
    } else {
      graph.edges = graph.edges.filter((e) => !(e.to === toId && e.toSocket === toSocket));
      graph.edges.push({ id: makeId("edge"), from: fromId, fromSocket, to: toId, toSocket });
    }
    persist();
  }

  function removeEdge(id: string) {
    graph.edges = graph.edges.filter((e) => e.id !== id);
    persist();
  }

  /** Przestawia krawędzie wejściowe node'a (gniazdo `socketId`) z pozycji
   * `fromIndex` na `toIndex` — WŚRÓD krawędzi wchodzących do tego gniazda
   * (indeksy liczone jak w `inputsFor`), fizycznie przestawiając je wewnątrz
   * `graph.edges` (kolejność tam = kolejność warstw w kompozycie, patrz
   * "segmentacja/segments_to_segmentation" i evaluateInner w nodegraph.ts).
   * Inne krawędzie w tablicy (nienależące do tego gniazda) zostają na swoich
   * miejscach względem siebie. */
  function reorderInputEdge(node: GraphNode, socketId: string, fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex) return;
    const ownEdges = inputsFor(node, socketId);
    if (fromIndex < 0 || fromIndex >= ownEdges.length || toIndex < 0 || toIndex >= ownEdges.length) return;
    const reordered = [...ownEdges];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    const ownIds = new Set(ownEdges.map((e) => e.id));
    let cursor = 0;
    graph.edges = graph.edges.map((e) => (ownIds.has(e.id) ? reordered[cursor++] : e));
    persist();
  }

  function toggleHiddenSegmentEdge(node: GraphNode, edgeId: string) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    const cur = graph.nodes[idx].hiddenSegmentEdges ?? [];
    const next = cur.includes(edgeId) ? cur.filter((id) => id !== edgeId) : [...cur, edgeId];
    graph.nodes[idx] = { ...graph.nodes[idx], hiddenSegmentEdges: next };
    persist();
  }

  // ── Drag reorder dla listy segmentów "Kolorowanie segmentów" ───────────
  let segDrag = $state<{ nodeId: string; socketId: string; fromIndex: number; overIndex: number } | null>(null);

  function segDragStart(node: GraphNode, socketId: string, index: number) {
    segDrag = { nodeId: node.id, socketId, fromIndex: index, overIndex: index };
  }
  function segDragOverItem(index: number) {
    if (!segDrag) return;
    segDrag = { ...segDrag, overIndex: index };
  }
  function segDragEnd(node: GraphNode) {
    if (!segDrag || segDrag.nodeId !== node.id) { segDrag = null; return; }
    const { socketId, fromIndex, overIndex } = segDrag;
    segDrag = null;
    reorderInputEdge(node, socketId, fromIndex, overIndex);
  }

  function edgePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
    const dx = Math.max(40, Math.abs(to.x - from.x) * 0.5);
    return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
  }

  // O(1) zamiast O(N) .find() — czytane dla KAŻDEJ krawędzi przy KAŻDYM
  // renderze (w tym na każdej klatce przeciągania node'a, patrz
  // effectiveNodePos/dragLiveOffset wyżej), więc przy wielu node'ach/
  // krawędziach .find() robiło z tego O(N·E) per klatka — ten sam powód co
  // edgesByTarget poniżej.
  let nodeById = $derived.by(() => {
    const m = new Map<string, GraphNode>();
    for (const n of graph.nodes) m.set(n.id, n);
    return m;
  });
  function nodePos(id: string): GraphNode | undefined {
    return nodeById.get(id);
  }

  // Wyprowadzone z PORT_KIND_COLORS (zamiast osobno wpisanych rgba) — żeby
  // kolor krawędzi/kropki portu i kolor legendy w sidebarze NIGDY nie mogły
  // się rozjechać, gdyby ktoś zmienił tylko jedno z tych miejsc.
  function hexToRgba(hex: string, alpha: number): string {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const PORT_KINDS = Object.keys(PORT_KIND_COLORS) as PortKind[];
  const EDGE_COLORS: Record<PortKind, string> = Object.fromEntries(
    PORT_KINDS.map((k) => [k, hexToRgba(PORT_KIND_COLORS[k], 0.55)]),
  ) as Record<PortKind, string>;
  const EDGE_COLOR_DRAG: Record<PortKind, string> = Object.fromEntries(
    PORT_KINDS.map((k) => [k, hexToRgba(PORT_KIND_COLORS[k], 0.4)]),
  ) as Record<PortKind, string>;
  function edgeKind(edge: GraphEdge): PortKind {
    const n = nodePos(edge.from);
    return (n && NODE_TYPES[n.type]?.outputs.find((s) => s.id === edge.fromSocket)?.kind) || "mapa";
  }

  // ── Menu kontekstowe (prawy klik ALBO spacja — ten sam punkt wejścia) ───
  let paletteOpen = $state(false);
  let paletteEl = $state<HTMLDivElement | null>(null);
  let palettePos = $state({ screen: { x: 0, y: 0 }, world: { x: 0, y: 0 } });
  let paletteRenderPos = $state({ x: 0, y: 0 });
  let paletteFilter = $state("");
  let paletteMaxHeight = $state(360);

  let nodeMenuOpen = $state(false);
  let nodeMenuEl = $state<HTMLDivElement | null>(null);
  let nodeMenuTarget = $state<string | null>(null);
  let nodeMenuPos = $state({ x: 0, y: 0 });
  let nodeMenuRenderPos = $state({ x: 0, y: 0 });

  const MENU_MARGIN = 12;

  /** Po wyrenderowaniu menu (rozmiar zależy od treści — kategorii/wyników
   * wyszukiwania) sprawdza, czy nie wychodzi poza krawędź płótna, i jeśli
   * tak — przestawia je na drugą stronę kursora zamiast pozwolić, żeby się
   * ucięło. */
  function clampMenuPos(el: HTMLElement | null, anchor: { x: number; y: number }): { x: number; y: number } {
    if (!el || !container) return anchor;
    const menuRect = el.getBoundingClientRect();
    const rect = container.getBoundingClientRect();
    let x = anchor.x, y = anchor.y;
    if (x + menuRect.width > rect.width) x = Math.max(0, anchor.x - menuRect.width);
    if (y + menuRect.height > rect.height) y = Math.max(0, anchor.y - menuRect.height);
    return { x, y };
  }

  $effect(() => {
    void paletteFilter; // przeliczaj też przy zmianie filtra (inny rozmiar listy)
    if (!paletteOpen) { paletteRenderPos = palettePos.screen; return; }
    requestAnimationFrame(() => {
      if (!paletteOpen) return;
      paletteRenderPos = clampMenuPos(paletteEl, palettePos.screen);
    });
  });

  $effect(() => {
    if (!nodeMenuOpen) { nodeMenuRenderPos = nodeMenuPos; return; }
    requestAnimationFrame(() => {
      if (!nodeMenuOpen) return;
      nodeMenuRenderPos = clampMenuPos(nodeMenuEl, nodeMenuPos);
    });
  });

  /** Gdy wyszukiwarka jest otwarta jako następstwo puszczenia ciągniętego
   * połączenia w puste miejsce (patrz `resolveConnection`) — lista jest
   * przefiltrowana do typów mających pasujące gniazdo, a wybór typu od razu
   * dokańcza połączenie (patrz `addNode`). */
  let pendingConn = $state<DragConn | null>(null);

  function openPaletteAt(clientX: number, clientY: number, forConn: DragConn | null = null) {
    closeMenus();
    const rect = container?.getBoundingClientRect();
    const screenY = clientY - (rect?.top ?? 0);
    palettePos.screen = { x: clientX - (rect?.left ?? 0), y: screenY };
    palettePos.world = screenToWorld({ x: clientX, y: clientY });
    paletteMaxHeight = 360;
    paletteFilter = "";
    pendingConn = forConn;
    paletteOpen = true;
  }

  function onCanvasContextMenu(e: MouseEvent) {
    e.preventDefault();
    openPaletteAt(e.clientX, e.clientY);
  }

  function onNodeContextMenu(e: MouseEvent, node: GraphNode) {
    e.preventDefault();
    e.stopPropagation();
    closeMenus();
    const rect = container?.getBoundingClientRect();
    nodeMenuPos = { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
    nodeMenuTarget = node.id;
    nodeMenuOpen = true;
  }

  function closeMenus() {
    paletteOpen = false;
    nodeMenuOpen = false;
    pendingConn = null;
    onCtxItemLeave();
  }

  // ── Opis typu węzła w menu — nie od razu, tylko jako "chmurka" po chwili
  // najechania (ten sam duch co .node-info-tip na karcie node'a), i poza
  // przewijanym/przyciętym menu (position:fixed, żeby nigdy się nie ucinała). ──
  const TIP_DELAY_MS = 500;
  const TIP_WIDTH = 220;
  let hoveredTip = $state<{ text: string; x: number; y: number } | null>(null);
  let tipTimer: ReturnType<typeof setTimeout> | null = null;

  function onCtxItemEnter(e: PointerEvent, t: NodeTypeDef) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (tipTimer) clearTimeout(tipTimer);
    const overflowsRight = rect.right + 8 + TIP_WIDTH > window.innerWidth;
    const x = overflowsRight ? rect.left - 8 - TIP_WIDTH : rect.right + 8;
    tipTimer = setTimeout(() => { hoveredTip = { text: nodeDescription(t), x, y: rect.top }; }, TIP_DELAY_MS);
  }
  function onCtxItemLeave() {
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = null;
    hoveredTip = null;
  }

  function addNode(typeId: string, pos?: { x: number; y: number }) {
    const worldPos = pos ?? palettePos.world;
    const node: GraphNode = {
      id: makeId("node"),
      type: typeId,
      x: worldPos.x,
      y: worldPos.y,
      params: defaultParamsFor(typeId),
    };
    if (typeId === "mapa/map_source") {
      node.savedMapId = nonSegmentSavedMaps[0]?.id;
      node.expanded = false;
      ensureMapLoaded(node.savedMapId);
    }
    if (typeId === "mapa/mz_source") {
      node.params = { ...node.params, dataset: activeDatasetId() || RAW_DATASET_ID, tissue: "" };
      ensureIonLoaded(node);
    }
    if (typeId === "segmentacja/segment_source") {
      node.savedMapId = segmentSavedMaps[0]?.id;
      node.expanded = false;
      ensureMapLoaded(node.savedMapId);
    }
    if (typeId === "mapa/intensity_range") node.params = { min: 0, max: 100 };
    if (typeId === "mapa/curve") node.curvePoints = DEFAULT_CURVE_POINTS.map((p) => ({ ...p }));
    if (typeId === "mapa/combine") node.params = { mode: "mean" };
    if (typeId === "mapa/save_output") node.saveName = "";
    if (typeId === "segmentacja/select_segments") node.selectedLabels = [];
    if (typeId === "segmentacja/save_segment") node.saveName = "";
    if (typeId === "widmo/spectrum_source") {
      node.savedSpectrumId = savedSpectraList()[0]?.id;
      node.expanded = false;
      ensureSpectrumLoaded(node.savedSpectrumId);
    }
    if (typeId === "widmo/from_segment") node.params = { ...node.params, dataset: RAW_DATASET_ID };
    if (typeId === "widmo/save_spectrum") node.saveName = "";
    if (typeId === "analiza/set_tissues") {
      node.tissueIds = [];
      node.params = { ...node.params, dataset: activeDatasetId() };
      ensureDatasetTissues(activeDatasetId());
    }
    if (typeId === "lcms/set_samples") node.lcmsSampleIds = [];
    if (typeId === "analiza/set_segments") node.params = { ...node.params, dataset: activeDatasetId() || RAW_DATASET_ID };
    if (typeId === "markery/matrix") node.params = { ...node.params, dataset: RAW_DATASET_ID };
    if (typeId === "markery/peak_filter") node.excludeMz = String(FMP10_LOCK_MZ);
    graph.nodes.push(node);
    if (pendingConn) {
      const def = NODE_TYPES[typeId];
      const wantDir: "in" | "out" = pendingConn.direction === "out" ? "in" : "out";
      const sockets = wantDir === "in" ? def?.inputs ?? [] : def?.outputs ?? [];
      const socket = sockets.find((s) => s.kind === pendingConn!.kind);
      if (socket) finishConnection(pendingConn, { nodeId: node.id, socketId: socket.id, direction: wantDir });
    }
    persist();
    closeMenus();
  }

  // ── Usuwanie — pojedynczego node'a/notatki ALBO całego zaznaczenia naraz,
  // zawsze z potwierdzeniem pokazującym WSZYSTKIE elementy, które znikną. ──
  let confirmDeleteOpen = $state(false);
  let deleteIds = $state<string[]>([]);
  let deleteNoteIds = $state<string[]>([]);

  function deleteNodeLabel(id: string): string {
    const n = graph.nodes.find((x) => x.id === id);
    return (n && NODE_TYPES[n.type]?.label) ?? "?";
  }

  let deleteMessage = $derived.by(() => {
    const total = deleteIds.length + deleteNoteIds.length;
    if (total === 0) return "";
    if (total === 1) {
      if (deleteIds.length === 1) return `Czy na pewno chcesz usunąć node "${deleteNodeLabel(deleteIds[0])}"?`;
      return "Czy na pewno chcesz usunąć notatkę tekstową?";
    }
    const labels = [...deleteIds.map((id) => deleteNodeLabel(id)), ...deleteNoteIds.map(() => "notatka tekstowa")];
    return `Czy na pewno chcesz usunąć ${total} zaznaczone elementy: ${labels.join(", ")}?`;
  });

  /** Wywołane z menu prawego klawisza na node'ie (nodeMenuTarget). Jeśli
   * kliknięty node jest częścią aktualnego wieloznaczenia — usuwa CAŁĄ grupę,
   * nie tylko ten jeden node. */
  function requestDeleteNode() {
    nodeMenuOpen = false;
    const id = nodeMenuTarget;
    if (!id) return;
    deleteIds = selectedNodeIds.has(id) && selectedNodeIds.size > 1 ? [...selectedNodeIds] : [id];
    deleteNoteIds = [];
    confirmDeleteOpen = true;
  }

  /** Wywołane z klawisza Delete/Backspace — usuwa całe bieżące zaznaczenie
   * (node'y i/albo notatki), a jeśli nic nie jest zaznaczone, node pod
   * kursorem (jak wcześniej). */
  function requestDeleteSelection() {
    if (selectedNodeIds.size > 0 || selectedNoteIds.size > 0) {
      deleteIds = [...selectedNodeIds];
      deleteNoteIds = [...selectedNoteIds];
    } else if (hoveredNodeId) {
      deleteIds = [hoveredNodeId];
      deleteNoteIds = [];
    } else return;
    confirmDeleteOpen = true;
  }

  function confirmDeleteNode() {
    const ids = new Set(deleteIds);
    const noteIds = new Set(deleteNoteIds);
    if (ids.size > 0) {
      graph.nodes = graph.nodes.filter((n) => !ids.has(n.id));
      graph.edges = graph.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to));
    }
    if (noteIds.size > 0) {
      graph.notes = graph.notes.filter((n) => !noteIds.has(n.id));
    }
    if (ids.size > 0 || noteIds.size > 0) persist();
    selectedNodeIds = new Set([...selectedNodeIds].filter((id) => !ids.has(id)));
    selectedNoteIds = new Set([...selectedNoteIds].filter((id) => !noteIds.has(id)));
    confirmDeleteOpen = false;
    deleteIds = [];
    deleteNoteIds = [];
    nodeMenuTarget = null;
  }
  function cancelDeleteNode() {
    confirmDeleteOpen = false;
    deleteIds = [];
    deleteNoteIds = [];
    nodeMenuTarget = null;
  }

  let hoveredNodeId = $state<string | null>(null);

  // ── Kopiuj/wklej/wytnij (Ctrl/Cmd+C/V/X) — schowek w pamięci modułu, NIE
  // systemowy — wklejanie ma sens tylko w obrębie tego samego grafu, ten sam
  // duch co Tablica (BoardCanvas.svelte) dla swoich obiektów. ─────────────
  let nodeClipboard: GraphNode[] = [];

  function copySelection() {
    const ids = selectedNodeIds.size > 0 ? selectedNodeIds : (hoveredNodeId ? new Set([hoveredNodeId]) : new Set<string>());
    if (ids.size === 0) return;
    nodeClipboard = graph.nodes.filter((n) => ids.has(n.id)).map((n) => structuredClone(n));
  }

  /** Wkleja skopiowane node'y przesunięte o stały offset, duplikując też
   * krawędzie MIĘDZY nimi (nie krawędzie do node'ów spoza kopii — wejścia
   * wklejonych node'ów z takich krawędzi zostają puste). Nowo wklejone
   * node'y stają się nowym zaznaczeniem — I zastępują schowek, żeby kolejne
   * Ctrl+V (bez ponownego kopiowania) przesuwało się dalej po przekątnej
   * zamiast wklejać dokładnie w to samo miejsce co poprzednio. */
  function pasteClipboard() {
    if (nodeClipboard.length === 0) return;
    const idMap = new Map<string, string>();
    const copiedIds = new Set(nodeClipboard.map((n) => n.id));
    const pasted: GraphNode[] = nodeClipboard.map((n) => {
      const id = makeId("node");
      idMap.set(n.id, id);
      return { ...structuredClone(n), id, x: n.x + 30, y: n.y + 30 };
    });
    const newEdges: GraphEdge[] = graph.edges
      .filter((e) => copiedIds.has(e.from) && copiedIds.has(e.to))
      .map((e) => ({ id: makeId("edge"), from: idMap.get(e.from)!, fromSocket: e.fromSocket, to: idMap.get(e.to)!, toSocket: e.toSocket }));
    graph.nodes.push(...pasted);
    graph.edges.push(...newEdges);
    nodeClipboard = pasted.map((n) => structuredClone(n));
    selectedNodeIds = new Set(pasted.map((n) => n.id));
    persist();
  }

  /** Wycięcie usuwa BEZ modala potwierdzenia (inaczej niż Delete) — schowek
   * pozwala cofnąć wycięcie przez wklejenie. */
  function cutSelection() {
    copySelection();
    if (nodeClipboard.length === 0) return;
    const ids = new Set(nodeClipboard.map((n) => n.id));
    graph.nodes = graph.nodes.filter((n) => !ids.has(n.id));
    graph.edges = graph.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to));
    selectedNodeIds = new Set([...selectedNodeIds].filter((id) => !ids.has(id)));
    persist();
  }

  function onWindowKeydown(e: KeyboardEvent) {
    // document.activeElement (nie e.target) — ten sam sposób co Tablica.svelte,
    // dla spójności zachowania między oboma edytorami.
    const tag = document.activeElement?.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA";
    if (e.key === "Escape") closeMenus();
    if (!typing && (e.key === "f" || e.key === "F")) { e.preventDefault(); fitAll(); }
    if (!typing && visible && e.key === " " && !paletteOpen) {
      e.preventDefault();
      openPaletteAt(lastMouseClient.x, lastMouseClient.y);
    }
    if (!typing && (e.key === "Delete" || e.key === "Backspace") && (selectedNodeIds.size > 0 || selectedNoteIds.size > 0 || hoveredNodeId)) {
      e.preventDefault();
      requestDeleteSelection();
    }
    if (!typing && visible && (e.ctrlKey || e.metaKey)) {
      const k = e.key.toLowerCase();
      if (k === "c") { e.preventDefault(); copySelection(); }
      else if (k === "x") { e.preventDefault(); cutSelection(); }
      else if (k === "v") { e.preventDefault(); pasteClipboard(); }
      else if (k === "z" && e.shiftKey) { e.preventDefault(); redoGraph(); }
      else if (k === "z") { e.preventDefault(); undoGraph(); }
      else if (k === "y") { e.preventDefault(); redoGraph(); }
    }
  }

  /** Czy typ węzła ma gniazdo pasujące do drugiego końca ciągniętego
   * połączenia (przeciwny kierunek, ten sam `kind`) — patrz `pendingConn`. */
  function typeAcceptsConn(t: NodeTypeDef, conn: DragConn): boolean {
    const wantDir: "in" | "out" = conn.direction === "out" ? "in" : "out";
    const sockets = wantDir === "in" ? t.inputs : t.outputs;
    return sockets.some((s) => s.kind === conn.kind);
  }

  let filteredTypes = $derived(
    nodeTypeList().filter((t) => {
      if (!allowedDomains.has(t.domain)) return false;
      if (pendingConn && !typeAcceptsConn(t, pendingConn)) return false;
      const q = paletteFilter.trim().toLowerCase();
      if (!q) return true;
      return t.label.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || (t.detail?.toLowerCase().includes(q) ?? false);
    })
  );
  let paletteHasFilter = $derived(paletteFilter.trim().length > 0);

  // ── Pola specyficzne dla typów węzłów ──────────────────────────────
  function setNodeSavedMap(node: GraphNode, id: string) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], savedMapId: id };
    persist();
    ensureMapLoaded(id);
  }

  function toggleExpanded(node: GraphNode) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], expanded: !graph.nodes[idx].expanded };
    persist();
  }

  function setNodeSpectrumSource(node: GraphNode, id: string) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], savedSpectrumId: id };
    persist();
    ensureSpectrumLoaded(id);
  }

  /** Generyczny setter dla parametrów tekstowych węzła (params.mode/params.dataset
   * itd.) — odpowiednik setNodeParamClamped, ale dla stringów zamiast liczb. */
  function setNodeStringParam(node: GraphNode, key: string, value: string) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], params: { ...graph.nodes[idx].params, [key]: value } };
    persist();
  }

  function toggleShowDiff(node: GraphNode) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], showDiff: !graph.nodes[idx].showDiff };
    persist();
  }

  function toggleInvertIslandTarget(node: GraphNode) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], invertIslandTarget: !graph.nodes[idx].invertIslandTarget };
    persist();
  }

  function setIntensityRange(node: GraphNode, lo: number, hi: number) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], params: { ...graph.nodes[idx].params, min: Math.round(lo * 100), max: Math.round(hi * 100) } };
    persist();
  }

  function setCurvePoints(node: GraphNode, points: CurvePoint[]) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], curvePoints: points };
    persist();
  }

  function setCombineMode(node: GraphNode, mode: string) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], params: { ...graph.nodes[idx].params, mode } };
    persist();
  }

  function setSaveName(node: GraphNode, value: string) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], saveName: value };
  }

  /** Generyczny setter dla całkowitoliczbowych parametrów suwaka (k-means'owe
   * `k`, "Usuwanie wysepek"'owe `islandMax` itd.) — zaokrągla i przycina do
   * [min,max] w jednym miejscu, zamiast powielać tę samą logikę per pole. */
  function setNodeParamClamped(node: GraphNode, key: string, value: number, min: number, max: number) {
    if (!Number.isFinite(value)) return;
    const clamped = Math.min(max, Math.max(min, Math.round(value)));
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], params: { ...graph.nodes[idx].params, [key]: clamped } };
    persist();
  }

  function setKmeansK(node: GraphNode, k: number) {
    setNodeParamClamped(node, "k", k, 2, 10);
  }

  /** Jak setNodeParamClamped, ale bez zaokrąglania do liczby całkowitej — dla
   * parametrów widma z krokiem dziesiętnym (np. "prominence_frac" w
   * widmo/peakpick, krok 0.001). */
  function setNodeParamClampedFloat(node: GraphNode, key: string, value: number, min: number, max: number) {
    if (!Number.isFinite(value)) return;
    const clamped = Math.min(max, Math.max(min, value));
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], params: { ...graph.nodes[idx].params, [key]: clamped } };
    persist();
  }

  function toggleSegmentLabel(node: GraphNode, label: number) {
    const idx = graph.nodes.findIndex((n) => n.id === node.id);
    if (idx === -1) return;
    const cur = graph.nodes[idx].selectedLabels ?? [];
    const next = cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label];
    graph.nodes[idx] = { ...graph.nodes[idx], selectedLabels: next };
    persist();
  }

  function sourceLabel(nodeId: string): string {
    const n = graph.nodes.find((x) => x.id === nodeId);
    if (!n) return "?";
    if (n.type === "mapa/map_source" || n.type === "segmentacja/segment_source") {
      const meta = savedMapsList().find((m) => m.id === n.savedMapId);
      return meta?.name ?? "— wybierz —";
    }
    if (n.type === "mapa/mz_source") return `m/z ${Number(n.params.mz).toFixed(2)} ±${n.params.tol}`;
    if (n.type === "widmo/spectrum_source") {
      const meta = savedSpectraList().find((m) => m.id === n.savedSpectrumId);
      return meta?.name ?? "— wybierz —";
    }
    if (n.type === "mapa/intensity_range") return `Zakres intensywności (${n.params.min ?? 0}–${n.params.max ?? 100}%)`;
    if (n.type === "mapa/curve") return `Krzywa intensywności (${n.curvePoints?.length ?? 2} pkt)`;
    if (n.type === "mapa/combine") return `Łączenie (${COMBINE_MODE_LABELS[(n.params.mode as CombineModeExt) ?? "mean"]})`;
    if (n.type === "widmo/combine") return `Łączenie (${WIDMO_COMBINE_MODE_LABELS[(n.params.mode as keyof typeof WIDMO_COMBINE_MODE_LABELS) ?? "sum"]})`;
    if (n.type === "segmentacja/kmeans") {
      const algo = (n.params.algorithm as string) ?? "kmeans";
      const algoLabel = KMEANS_ALGORITHM_LABELS[algo] ?? algo;
      return algo === "dbscan" ? `Segmentacja (${algoLabel})` : `Segmentacja (${algoLabel}, k=${n.params.k ?? 3})`;
    }
    return NODE_TYPES[n.type]?.label ?? n.type;
  }

  // ── K-means: przeliczane ręcznie (przycisk) ─────────────────────────
  let runningNodeId = $state<string | null>(null);
  let kmeansStatus = $state<Record<string, string>>({});

  function runKmeansNode(node: GraphNode) {
    const inEdges = inputsFor(node, "in");
    if (inEdges.length === 0) { kmeansStatus = { ...kmeansStatus, [node.id]: "podłącz przynajmniej jedną mapę" }; return; }
    const inputs: MapaValue[] = [];
    for (const e of inEdges) {
      const r = evalEdge(e);
      if (!r.ok) { kmeansStatus = { ...kmeansStatus, [node.id]: r.error }; return; }
      if (r.value.kind !== "mapa") { kmeansStatus = { ...kmeansStatus, [node.id]: "wejście musi być mapą" }; return; }
      inputs.push(r.value);
    }
    const { width, height, tissueId, tissueLabel } = inputs[0];
    if (inputs.some((r) => r.width !== width || r.height !== height)) {
      kmeansStatus = { ...kmeansStatus, [node.id]: "podłączone mapy mają różne wymiary" };
      return;
    }
    if (inputs.some((r) => r.tissueId !== tissueId)) {
      kmeansStatus = { ...kmeansStatus, [node.id]: "podłączone mapy pochodzą z różnych tkanek" };
      return;
    }
    const k = Math.round(Number(node.params.k ?? 3));
    const eps = Number(node.params.eps ?? 0.1);
    const minPts = Math.round(Number(node.params.minPts ?? 4));
    const algorithm = (node.params.algorithm as string) ?? "kmeans";
    const validMask = combineMasks(inputs.map((r) => r.mask), height, width);
    runningNodeId = node.id;
    kmeansStatus = { ...kmeansStatus, [node.id]: "" };
    setTimeout(() => {
      try {
        const channels = inputs.map((r) => r.data);
        const { labels, legend } =
          algorithm === "dbscan" ? runDBSCAN(channels, eps, minPts, validMask) :
          algorithm === "hierarchical" ? runHierarchical(channels, k, validMask) :
          algorithm === "gmm" ? runGMM(channels, k, validMask) :
          algorithm === "quantile" ? runQuantile(channels, k, validMask) :
          runKmeans(channels, k, validMask);
        // Rzeczywista liczba grup (dla DBSCAN to wynik emergentny, nie `k`
        // wejściowe — DBSCAN w ogóle nie bierze `k`).
        const actualK = legend.length;
        const idx = graph.nodes.findIndex((n) => n.id === node.id);
        if (idx !== -1) {
          graph.nodes[idx] = {
            ...graph.nodes[idx],
            kmeansResult: { k: actualK, width, height, tissueId, tissueLabel, labels, legend, mask: validMask, sources: dedupeMapSources(inputs.flatMap((r) => r.sources)) },
          };
          persist();
        }
        kmeansStatus = { ...kmeansStatus, [node.id]: actualK === 0 ? "brak gęstych skupisk — zwiększ eps/zmniejsz minPts" : `gotowe — ${actualK} grup` };
      } catch (e) {
        kmeansStatus = { ...kmeansStatus, [node.id]: e instanceof Error ? e.message : String(e) };
      } finally {
        runningNodeId = null;
      }
    }, 20);
  }

  function dedupeMapSources(all: MapaValue["sources"]): MapaValue["sources"] {
    const seen = new Set<string>();
    const out: MapaValue["sources"] = [];
    for (const s of all) {
      const key = `${s.mz}|${s.tol}|${s.datasetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
    return out;
  }

  // ── Zapis mapy wynikowej ────────────────────────────────────────────
  let savingNodeId = $state<string | null>(null);
  let saveStatus = $state<Record<string, string>>({});

  async function saveOutputNode(node: GraphNode) {
    const outcome = evalNode(node.id);
    if (!outcome.ok) { saveStatus = { ...saveStatus, [node.id]: outcome.error }; return; }
    if (outcome.value.kind !== "mapa") { saveStatus = { ...saveStatus, [node.id]: "nieprawidłowe wejście" }; return; }
    const name = (node.saveName ?? "").trim();
    if (!name) { saveStatus = { ...saveStatus, [node.id]: "podaj nazwę" }; return; }
    savingNodeId = node.id;
    try {
      const r = outcome.value;
      await savePixelMap({
        name, tissueId: r.tissueId, tissueLabel: r.tissueLabel, width: r.width, height: r.height,
        vmax: maxOf(r.data), mode: r.mode as SavedPixelMapMode, sources: r.sources, data: r.data, mask: r.mask,
      });
      saveStatus = { ...saveStatus, [node.id]: `✓ zapisano jako "${name}"` };
    } catch (e) {
      saveStatus = { ...saveStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      savingNodeId = null;
    }
  }

  /** Jak saveOutputNode, ale dla SegmentValue — segment to inny rodzaj danych
   * niż mapa (patrz nodegraph.ts), więc nie ma pola `mode` (zawsze zapisuje
   * jako mode: "segment", nie odczytuje go z wartości). */
  async function saveSegmentNode(node: GraphNode) {
    const outcome = evalNode(node.id);
    if (!outcome.ok) { saveStatus = { ...saveStatus, [node.id]: outcome.error }; return; }
    if (outcome.value.kind !== "segment") { saveStatus = { ...saveStatus, [node.id]: "nieprawidłowe wejście" }; return; }
    const name = (node.saveName ?? "").trim();
    if (!name) { saveStatus = { ...saveStatus, [node.id]: "podaj nazwę" }; return; }
    savingNodeId = node.id;
    try {
      const r = outcome.value;
      await savePixelMap({
        name, tissueId: r.tissueId, tissueLabel: r.tissueLabel, width: r.width, height: r.height,
        vmax: maxOf(r.data), mode: "segment", sources: r.sources, data: r.data, mask: r.mask,
      });
      saveStatus = { ...saveStatus, [node.id]: `✓ zapisano jako "${name}"` };
    } catch (e) {
      saveStatus = { ...saveStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      savingNodeId = null;
    }
  }

  // ── Widmo: węzły wymagające backendu, przeliczane ręcznie (ten sam wzorzec
  // co K-means powyżej — patrz komentarz na górze nodegraph.widmo.ts). ──────
  let widmoRunStatus = $state<Record<string, string>>({});

  // ── Segmentacja: dwa węzły postprocessingu wymagające backendu (aktywny
  // kontur, rafinacja na podstawie widm) — ten sam wzorzec "Przetwórz" +
  // cache na węźle co K-means/Widmo powyżej. ─────────────────────────────
  let segPostStatus = $state<Record<string, string>>({});

  /** "segmentacja/active_contour" — dopasowuje aktywny kontur (morphological
   * Chan-Vese) na backendzie (patrz /segment_morphsnakes w sidecarze) i
   * cache'uje wynik na węźle. */
  async function runMorphSnakesNode(node: GraphNode) {
    const inEdges = inputsFor(node, "in");
    if (inEdges.length === 0) { segPostStatus = { ...segPostStatus, [node.id]: "podłącz segment" }; return; }
    const r = evalEdge(inEdges[0]);
    if (!r.ok) { segPostStatus = { ...segPostStatus, [node.id]: r.error }; return; }
    if (r.value.kind !== "segment") { segPostStatus = { ...segPostStatus, [node.id]: "wejście musi być segmentem" }; return; }
    const seg = r.value;
    const iterations = Number(node.params.iterations ?? 20);
    const smoothing = Number(node.params.smoothing ?? 2);
    runningNodeId = node.id;
    segPostStatus = { ...segPostStatus, [node.id]: "" };
    try {
      const res = await fetchSegmentMorphsnakes(seg.data, iterations, smoothing);
      const idx = graph.nodes.findIndex((n) => n.id === node.id);
      if (idx !== -1) {
        graph.nodes[idx] = {
          ...graph.nodes[idx],
          morphSnakesCache: {
            inputSignature: segMaskInputSignature(seg.tissueId, seg.width, seg.height, seg.data, node.params),
            data: res.mask,
          },
        };
        persist();
      }
      segPostStatus = { ...segPostStatus, [node.id]: "gotowe" };
    } catch (e) {
      segPostStatus = { ...segPostStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      runningNodeId = null;
    }
  }

  /** "segmentacja/spectral_refine" — rafinuje segment na podstawie
   * podobieństwa widm na backendzie (patrz /segment_spectral_refine w
   * sidecarze) i cache'uje wynik na węźle. */
  async function runSpectralRefineNode(node: GraphNode) {
    const inEdges = inputsFor(node, "in");
    if (inEdges.length === 0) { segPostStatus = { ...segPostStatus, [node.id]: "podłącz segment" }; return; }
    const r = evalEdge(inEdges[0]);
    if (!r.ok) { segPostStatus = { ...segPostStatus, [node.id]: r.error }; return; }
    if (r.value.kind !== "segment") { segPostStatus = { ...segPostStatus, [node.id]: "wejście musi być segmentem" }; return; }
    const seg = r.value;
    const dataset = (node.params.dataset as string) ?? "";
    const iterations = Number(node.params.iterations ?? 1);
    const erosionRadius = Number(node.params.erosionRadius ?? 2);
    runningNodeId = node.id;
    segPostStatus = { ...segPostStatus, [node.id]: "" };
    try {
      const res = await fetchSegmentSpectralRefine(seg.tissueId, dataset, seg.data, iterations, erosionRadius);
      const idx = graph.nodes.findIndex((n) => n.id === node.id);
      if (idx !== -1) {
        graph.nodes[idx] = {
          ...graph.nodes[idx],
          spectralRefineCache: {
            inputSignature: segMaskInputSignature(seg.tissueId, seg.width, seg.height, seg.data, node.params),
            data: res.mask,
          },
        };
        persist();
      }
      segPostStatus = { ...segPostStatus, [node.id]: `gotowe — rdzeń ${res.core_n}px, tło ${res.bg_n}px` };
    } catch (e) {
      segPostStatus = { ...segPostStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      runningNodeId = null;
    }
  }

  /** "widmo/from_segment" — agreguje widma pikseli segmentu na backendzie
   * (patrz /segment_spectrum w sidecarze) i cache'uje wynik na węźle. */
  async function runFromSegmentNode(node: GraphNode) {
    const inEdges = inputsFor(node, "in");
    if (inEdges.length === 0) { widmoRunStatus = { ...widmoRunStatus, [node.id]: "podłącz segment" }; return; }
    const r = evalEdge(inEdges[0]);
    if (!r.ok) { widmoRunStatus = { ...widmoRunStatus, [node.id]: r.error }; return; }
    if (r.value.kind !== "segment") { widmoRunStatus = { ...widmoRunStatus, [node.id]: "wejście musi być segmentem" }; return; }
    const seg = r.value;
    const mode = (node.params.mode as string) ?? "mean";
    const datasetChoice = (node.params.dataset as string) ?? RAW_DATASET_ID;
    const source: "raw" | "binned" = datasetChoice === RAW_DATASET_ID ? "raw" : "binned";
    const dataset = source === "raw" ? "" : datasetChoice;
    runningNodeId = node.id;
    widmoRunStatus = { ...widmoRunStatus, [node.id]: "" };
    try {
      const res = await fetchSegmentSpectrum(seg.tissueId, source, dataset, seg.data, mode as SegmentSpectrumMode);
      const idx = graph.nodes.findIndex((n) => n.id === node.id);
      if (idx !== -1) {
        graph.nodes[idx] = {
          ...graph.nodes[idx],
          widmoProcessCache: {
            inputSignature: segmentInputSignature(seg.tissueId, seg.width, seg.height, mode, datasetChoice),
            mz: res.mz, intensity: res.intensity,
          },
        };
        persist();
      }
      widmoRunStatus = { ...widmoRunStatus, [node.id]: `gotowe — ${res.n_pixels}px` };
    } catch (e) {
      widmoRunStatus = { ...widmoRunStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      runningNodeId = null;
    }
  }

  const WIDMO_PROCESS_METHOD: Record<string, SpectrumProcessMethod> = {
    "widmo/smooth": "smooth", "widmo/baseline": "baseline", "widmo/peakpick": "peakpick",
  };

  /** "widmo/smooth" / "widmo/baseline" / "widmo/peakpick" — algorytmy scipy,
   * liczone na backendzie (patrz /spectrum_process w sidecarze). Wspólna
   * funkcja dla wszystkich trzech, bo różni je tylko metoda/parametry. */
  async function runSpectrumProcessNode(node: GraphNode) {
    const method = WIDMO_PROCESS_METHOD[node.type];
    if (!method) return;
    const inEdges = inputsFor(node, "in");
    if (inEdges.length === 0) { widmoRunStatus = { ...widmoRunStatus, [node.id]: "podłącz widmo" }; return; }
    const r = evalEdge(inEdges[0]);
    if (!r.ok) { widmoRunStatus = { ...widmoRunStatus, [node.id]: r.error }; return; }
    if (r.value.kind !== "widmo") { widmoRunStatus = { ...widmoRunStatus, [node.id]: "wejście musi być widmem" }; return; }
    const src = r.value;
    runningNodeId = node.id;
    widmoRunStatus = { ...widmoRunStatus, [node.id]: "" };
    try {
      const res = await fetchSpectrumProcess(method, src.mz, src.intensity, node.params as Record<string, number>);
      const idx = graph.nodes.findIndex((n) => n.id === node.id);
      if (idx !== -1) {
        graph.nodes[idx] = {
          ...graph.nodes[idx],
          widmoProcessCache: {
            inputSignature: widmoInputSignature(src.mz, src.intensity, node.params),
            mz: src.mz, intensity: res.intensity,
          },
        };
        persist();
      }
      widmoRunStatus = { ...widmoRunStatus, [node.id]: "gotowe" };
    } catch (e) {
      widmoRunStatus = { ...widmoRunStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      runningNodeId = null;
    }
  }

  /** Jak saveOutputNode/saveSegmentNode, ale dla WidmoValue — inna biblioteka
   * ("Zapisane widma", nie "Zapisane" mapy pikseli), patrz spectraLibrary.svelte.ts. */
  async function saveSpectrumNode(node: GraphNode) {
    const outcome = evalNode(node.id);
    if (!outcome.ok) { saveStatus = { ...saveStatus, [node.id]: outcome.error }; return; }
    if (outcome.value.kind !== "widmo") { saveStatus = { ...saveStatus, [node.id]: "nieprawidłowe wejście" }; return; }
    const name = (node.saveName ?? "").trim();
    if (!name) { saveStatus = { ...saveStatus, [node.id]: "podaj nazwę" }; return; }
    savingNodeId = node.id;
    try {
      const r = outcome.value;
      await saveSpectrum({
        name, tissueId: r.tissueId, tissueLabel: r.tissueLabel, mode: r.mode, sources: r.sources,
        mz: r.mz, intensity: r.intensity,
      });
      saveStatus = { ...saveStatus, [node.id]: `✓ zapisano jako "${name}"` };
    } catch (e) {
      saveStatus = { ...saveStatus, [node.id]: e instanceof Error ? e.message : String(e) };
    } finally {
      savingNodeId = null;
    }
  }

  /** "widmo/mz_list" — kopiuje wygenerowaną listę m/z do schowka (Web
   * Clipboard API — działa w webview Tauri bez dodatkowych uprawnień, bo to
   * zwykłe wywołanie z JS, nie komenda Tauri). Status czyści się po chwili,
   * ten sam wzorzec co `savedFlash` w MzColumn.svelte. */
  let mzListCopyStatus = $state<Record<string, boolean>>({});
  async function copyMzList(node: GraphNode, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      mzListCopyStatus = { ...mzListCopyStatus, [node.id]: true };
      setTimeout(() => { mzListCopyStatus = { ...mzListCopyStatus, [node.id]: false }; }, 1200);
    } catch {
      // cichy błąd — przycisk po prostu nie pokaże "Skopiowano ✓"
    }
  }
  // ── Domena "Analiza grup" (PLS-DA, odpowiednik workflow MATLAB) ──────────
  // Węzły budujące/przetwarzające ZESTAW widm (patrz nodegraph.analiza.ts) liczą na
  // backendzie po ręcznym "Przetwórz" i cache'ują wynik na węźle — ten sam wzorzec
  // co "widmo/smooth" i "segmentacja/kmeans".
  let analizaStatus = $state<Record<string, string>>({});
  let tissuesByDataset = $state<Record<string, DatasetTissue[]>>({});
  const tissuesLoading = new Set<string>();

  function setAnalizaStatus(nodeId: string, msg: string) {
    analizaStatus = { ...analizaStatus, [nodeId]: msg };
  }

  function patchNode(nodeId: string, patch: Partial<GraphNode>) {
    const idx = graph.nodes.findIndex((n) => n.id === nodeId);
    if (idx === -1) return;
    graph.nodes[idx] = { ...graph.nodes[idx], ...patch };
    persist();
  }

  async function ensureDatasetTissues(dataset: string) {
    if (tissuesByDataset[dataset] || tissuesLoading.has(dataset)) return;
    tissuesLoading.add(dataset);
    try {
      tissuesByDataset = { ...tissuesByDataset, [dataset]: await fetchDatasetTissues(dataset) };
    } catch {
      // lista pozostaje pusta — węzeł pokaże "brak tkanek w zestawie"
    } finally {
      tissuesLoading.delete(dataset);
    }
  }

  $effect(() => {
    for (const n of graph.nodes) if (n.type === "analiza/set_tissues") ensureDatasetTissues(String(n.params.dataset ?? ""));
  });

  function tissueDisplayLabel(t: DatasetTissue): string {
    return wsGet<Record<string, string>>("dane_tissueLabels", {})[t.id] || t.label;
  }

  function toggleSetTissue(node: GraphNode, id: string) {
    const picked = new Set(node.tissueIds ?? []);
    if (picked.has(id)) picked.delete(id); else picked.add(id);
    // kolejność próbek = kolejność tkanek na liście (deterministyczna, niezależna od kolejności klikania)
    const order = (tissuesByDataset[String(node.params.dataset ?? "")] ?? []).map((t) => t.id);
    patchNode(node.id, { tissueIds: order.filter((x) => picked.has(x)) });
  }

  function setSetTissuesDataset(node: GraphNode, dataset: string) {
    patchNode(node.id, { params: { ...node.params, dataset }, tissueIds: [] });
    ensureDatasetTissues(dataset);
  }

  async function runSetTissuesNode(node: GraphNode) {
    const ids = node.tissueIds ?? [];
    if (ids.length === 0) { setAnalizaStatus(node.id, "zaznacz przynajmniej jedną tkankę"); return; }
    const dataset = String(node.params.dataset ?? "");
    const mode = String(node.params.mode ?? "mean");
    runningNodeId = node.id;
    setAnalizaStatus(node.id, "");
    try {
      const res = await fetchTissueSpectra(dataset, ids, mode as "mean" | "sum");
      const custom = wsGet<Record<string, string>>("dane_tissueLabels", {});
      const known = tissuesByDataset[dataset] ?? [];
      patchNode(node.id, {
        zestawCache: {
          inputSignature: tissuesSetSignature(dataset, ids, mode),
          mz: res.mz,
          samples: res.samples.map((s) => ({
            label: custom[s.id] || known.find((t) => t.id === s.id)?.label || s.id, tissueId: s.id, intensity: s.intensity,
          })),
        },
      });
      setAnalizaStatus(node.id, `gotowe — ${res.samples.length} próbek × ${res.mz.length} m/z`);
    } catch (e) {
      setAnalizaStatus(node.id, e instanceof Error ? e.message : String(e));
    } finally {
      runningNodeId = null;
    }
  }

  function toggleLcmsSample(node: GraphNode, id: string) {
    const picked = new Set(node.lcmsSampleIds ?? []);
    if (picked.has(id)) picked.delete(id); else picked.add(id);
    patchNode(node.id, { lcmsSampleIds: lcmsSamples().map((s) => s.id).filter((x) => picked.has(x)) });
  }

  function pickLcmsGroup(node: GraphNode, group: string) {
    patchNode(node.id, {
      lcmsSampleIds: lcmsSamples().filter((s) => sampleUi(s.id).enabled && sampleUi(s.id).group === group).map((s) => s.id),
    });
  }

  async function runLcmsSetNode(node: GraphNode) {
    const ids = node.lcmsSampleIds ?? [];
    if (ids.length === 0) { setAnalizaStatus(node.id, "zaznacz przynajmniej jedną próbkę"); return; }
    const universe = lcmsUniverse;
    runningNodeId = node.id;
    setAnalizaStatus(node.id, "liczenie cech…");
    try {
      const res = await fetchLcmsZestaw(ids, universe, lcmsZestawParams(node.params));
      patchNode(node.id, {
        zestawCache: {
          inputSignature: lcmsSetSignature(ids, universe, node.params), mz: res.mz,
          samples: res.samples.map((s) => ({ label: sampleLabel(s.id), tissueId: s.id, intensity: s.intensity })),
          featureLabels: res.labels ?? undefined,
        },
      });
      setAnalizaStatus(node.id, `gotowe — ${res.samples.length} próbek × ${res.mz.length} ${res.labels ? "cech" : "m/z"} (uniwersum: ${universe.length})`);
    } catch (e) {
      setAnalizaStatus(node.id, e instanceof Error ? e.message : String(e));
    } finally {
      runningNodeId = null;
    }
  }

  async function runSetSegmentsNode(node: GraphNode) {
    const edges = inputsFor(node, "in");
    if (edges.length === 0) { setAnalizaStatus(node.id, "podłącz segmenty"); return; }
    const segs: SegmentValue[] = [];
    for (const e of edges) {
      const r = evalEdge(e);
      if (!r.ok) { setAnalizaStatus(node.id, r.error); return; }
      if (r.value.kind !== "segment") { setAnalizaStatus(node.id, "wejścia muszą być segmentami"); return; }
      segs.push(r.value);
    }
    const mode = String(node.params.mode ?? "mean");
    const datasetChoice = String(node.params.dataset ?? "");
    const source: "raw" | "binned" = datasetChoice === RAW_DATASET_ID ? "raw" : "binned";
    const dataset = source === "raw" ? "" : datasetChoice;
    const totals = new Map<string, number>();
    for (const sg of segs) totals.set(sg.tissueLabel, (totals.get(sg.tissueLabel) ?? 0) + 1);
    const seen = new Map<string, number>();
    runningNodeId = node.id;
    try {
      const samples: { label: string; tissueId: string; intensity: number[] }[] = [];
      let mz: number[] = [];
      for (let i = 0; i < segs.length; i++) {
        const sg = segs[i];
        setAnalizaStatus(node.id, `segment ${i + 1}/${segs.length}…`);
        const res = await fetchSegmentSpectrum(sg.tissueId, source, dataset, sg.data, mode as SegmentSpectrumMode);
        if (i === 0) mz = res.mz;
        else if (res.mz.length !== mz.length) throw new Error("segmenty mają różne siatki m/z");
        const n = (seen.get(sg.tissueLabel) ?? 0) + 1;
        seen.set(sg.tissueLabel, n);
        samples.push({
          label: (totals.get(sg.tissueLabel) ?? 1) > 1 ? `${sg.tissueLabel} #${n}` : sg.tissueLabel,
          tissueId: sg.tissueId, intensity: res.intensity,
        });
      }
      patchNode(node.id, { zestawCache: { inputSignature: segmentsSetSignature(segs, datasetChoice, mode), mz, samples } });
      setAnalizaStatus(node.id, `gotowe — ${samples.length} próbek × ${mz.length} m/z`);
    } catch (e) {
      setAnalizaStatus(node.id, e instanceof Error ? e.message : String(e));
    } finally {
      runningNodeId = null;
    }
  }

  /** Wartość zestawu z wejścia węzła (po ewaluacji), albo komunikat błędu do statusu. */
  function zestawInput(node: GraphNode, socketId: string, what: string): ZestawValue | string {
    const edge = inputsFor(node, socketId)[0];
    if (!edge) return `podłącz ${what}`;
    const r = evalEdge(edge);
    if (!r.ok) return r.error;
    if (r.value.kind !== "zestaw") return `${what} musi być zestawem widm`;
    return r.value;
  }

  async function runPreprocessNode(node: GraphNode) {
    const src = zestawInput(node, "in", "zestaw");
    if (typeof src === "string") { setAnalizaStatus(node.id, src); return; }
    runningNodeId = node.id;
    setAnalizaStatus(node.id, "");
    // Cechy LC-MS (prekursor × RT) to nie widmo — oś nieregularna, więc bez przycinania
    // zakresu, wygładzania i linii bazowej; zostaje sama normalizacja (etykiety cech bez zmian).
    const features = !!src.featureLabels;
    try {
      const res = await fetchSetPreprocess(src.mz, src.samples.map((s) => s.intensity), features ? {
        mz_min: src.mz[0], mz_max: src.mz[src.mz.length - 1], smooth_window: 0, baseline_iterations: 0,
        normalize: String(node.params.normalize ?? "tic"),
      } : {
        mz_min: Number(node.params.mz_min ?? 300), mz_max: Number(node.params.mz_max ?? 1500),
        smooth_window: Math.round(Number(node.params.smooth_window ?? 3)),
        baseline_iterations: Math.round(Number(node.params.baseline_iterations ?? 40)),
        normalize: String(node.params.normalize ?? "tic"),
      });
      patchNode(node.id, {
        zestawCache: {
          inputSignature: preprocessSignature(src, node.params), mz: res.mz,
          samples: src.samples.map((s, i) => ({ ...s, intensity: res.samples[i] })),
          featureLabels: features ? src.featureLabels : undefined,
        },
      });
      setAnalizaStatus(node.id, features
        ? `gotowe — ${res.mz.length} cech, tylko normalizacja (cechy prekursorowe)`
        : `gotowe — ${res.mz.length} m/z (${res.mz[0]}–${res.mz[res.mz.length - 1]})`);
    } catch (e) {
      setAnalizaStatus(node.id, e instanceof Error ? e.message : String(e));
    } finally {
      runningNodeId = null;
    }
  }

  async function runPlsNode(node: GraphNode) {
    const a = zestawInput(node, "a", "zestaw A");
    if (typeof a === "string") { setAnalizaStatus(node.id, a); return; }
    const b = zestawInput(node, "b", "zestaw B");
    if (typeof b === "string") { setAnalizaStatus(node.id, b); return; }
    if (!sameGrid(a, b)) { setAnalizaStatus(node.id, "zestawy A i B mają różne siatki m/z"); return; }
    runningNodeId = node.id;
    setAnalizaStatus(node.id, "liczenie…");
    try {
      const result = await fetchPlsDa(a.samples.map((s) => s.intensity), b.samples.map((s) => s.intensity), {
        lv: Math.round(Number(node.params.lv ?? 8)), folds: Math.round(Number(node.params.folds ?? 5)),
        seed: Math.round(Number(node.params.seed ?? 0)), n_perm: Math.round(Number(node.params.n_perm ?? 0)),
      });
      patchNode(node.id, { plsCache: { inputSignature: plsSignature(a, b, node.params), result, mz: a.mz } });
      setAnalizaStatus(node.id, "gotowe");
    } catch (e) {
      setAnalizaStatus(node.id, e instanceof Error ? e.message : String(e));
    } finally {
      runningNodeId = null;
    }
  }

  // ── Domena "Markery przestrzenne" (patrz nodegraph.markery.ts) ─────────────
  // Węzły z backendem: ręczny "Przetwórz" + cache na węźle (peaksCache / matrixCache /
  // rankingCache); statusy w analizaStatus (wspólny runBlock).

  /** Wartość wejścia węzła danego rodzaju (po ewaluacji), albo komunikat błędu do statusu. */
  function inputOf<K extends "widmo" | "piki" | "macierz" | "ranking">(node: GraphNode, socketId: string, kind: K, what: string) {
    const edge = inputsFor(node, socketId)[0];
    if (!edge) return `podłącz ${what}`;
    const r = evalEdge(edge);
    if (!r.ok) return r.error;
    if (r.value.kind !== kind) return `${what}: zły rodzaj wejścia`;
    return r.value as Extract<typeof r.value, { kind: K }>;
  }

  function multiInputs<K extends "segment" | "segmentacja">(node: GraphNode, socketId: string, kind: K) {
    const out: Extract<NodeValue, { kind: K }>[] = [];
    for (const e of inputsFor(node, socketId)) {
      const r = evalEdge(e);
      if (!r.ok) return r.error;
      if (r.value.kind !== kind) return "zły rodzaj wejścia";
      out.push(r.value as Extract<NodeValue, { kind: K }>);
    }
    return out;
  }

  async function runMarkerTask(node: GraphNode, task: () => Promise<string>) {
    runningNodeId = node.id;
    setAnalizaStatus(node.id, "liczenie…");
    try {
      setAnalizaStatus(node.id, await task());
    } catch (e) {
      setAnalizaStatus(node.id, e instanceof Error ? e.message : String(e));
    } finally {
      runningNodeId = null;
    }
  }

  function runPeaksNode(node: GraphNode) {
    const src = inputOf(node, "in", "widmo", "widmo");
    if (typeof src === "string") { setAnalizaStatus(node.id, src); return; }
    runMarkerTask(node, async () => {
      const res = await fetchMarkerPeaks(src.mz, src.intensity, {
        snr: Number(node.params.snr ?? 3), half_window_da: Number(node.params.half_window_da ?? 0.1),
        min_distance_da: Number(node.params.min_distance_da ?? 0), max_peaks: Math.round(Number(node.params.max_peaks ?? 400)),
        noise: String(node.params.noise ?? "local"), fit: true,
      });
      patchNode(node.id, { peaksCache: { inputSignature: widmoInputSignature(src.mz, src.intensity, node.params), peaks: res.peaks } });
      const iso = res.peaks.filter((p) => p.isotope_of !== undefined).length;
      return `gotowe — ${res.peaks.length} pików (${iso} wygląda na izotopy)`;
    });
  }

  function runMatrixNode(node: GraphNode) {
    const src = inputOf(node, "in", "piki", "listę pików");
    if (typeof src === "string") { setAnalizaStatus(node.id, src); return; }
    const rois = multiInputs(node, "roi", "segment");
    if (typeof rois === "string") { setAnalizaStatus(node.id, rois); return; }
    const datasetChoice = String(node.params.dataset ?? RAW_DATASET_ID);
    const raw = datasetChoice === RAW_DATASET_ID;
    runMarkerTask(node, async () => {
      setAnalizaStatus(node.id, `budowanie macierzy (${src.peaks.length} pików × wszystkie piksele) — to może potrwać 1–2 min…`);
      const res = await fetchMarkerMatrix({
        source: raw ? "raw" : "binned", dataset: raw ? "" : datasetChoice,
        peaks: src.peaks.map((p) => ({ mz: p.mz, lo: p.lo, hi: p.hi, fwhm: p.fwhm })),
        window: String(node.params.window ?? "fwhm"), fwhm_factor: Number(node.params.fwhm_factor ?? 1),
        tol_ppm: Number(node.params.tol_ppm ?? 50), normalize: String(node.params.normalize ?? "tic"),
        baseline: node.params.baseline !== "no", recal: node.params.recal !== "no",
        lock_mz: Number(node.params.lock_mz ?? FMP10_LOCK_MZ),
        rois: rois.map((r) => ({ tissue: r.tissueId, mask: r.data })),
      });
      patchNode(node.id, {
        matrixCache: {
          inputSignature: matrixSignature(src.peaks, rois, node.params),
          info: { matrixId: res.matrix_id, nPixels: res.n_pixels, nPeaks: res.n_peaks, tissues: res.tissues, coverage: res.coverage, seconds: res.seconds },
        },
      });
      return `gotowe w ${res.seconds}s — ${res.n_pixels} pikseli × ${res.n_peaks} pików`;
    });
  }

  function runSpatialNode(node: GraphNode) {
    const m = inputOf(node, "in", "macierz", "macierz");
    if (typeof m === "string") { setAnalizaStatus(node.id, m); return; }
    runMarkerTask(node, async () => {
      const res = await fetchMarkerSpatial(m.matrixId, Number(node.params.min_coverage ?? 0.1));
      patchNode(node.id, { rankingCache: { inputSignature: spatialSignature(m, node.params), rows: res.rows } });
      return `gotowe — ${res.rows.length} m/z`;
    });
  }

  /** Czy segmentacja powstała z m/z, które są też kolumnami macierzy (±0.05 Da) — double dipping. */
  function contrastOverlap(m: MacierzValue, segs: SegmentacjaValue[]): number[] {
    const used = segs.flatMap((s) => s.sources.map((src) => Number(src.mz))).filter((v) => Number.isFinite(v) && v > 0);
    return [...new Set(used.filter((u) => m.peaks.some((p) => Math.abs(p.mz - u) <= 0.05)))];
  }

  function runContrastNode(node: GraphNode) {
    const m = inputOf(node, "in", "macierz", "macierz");
    if (typeof m === "string") { setAnalizaStatus(node.id, m); return; }
    const segs = multiInputs(node, "seg", "segmentacja");
    if (typeof segs === "string") { setAnalizaStatus(node.id, segs); return; }
    if (segs.length === 0) { setAnalizaStatus(node.id, "podłącz segmentację (regiony)"); return; }
    runMarkerTask(node, async () => {
      const res = await fetchMarkerContrast(m.matrixId, segs.map((sg) => ({ tissue: sg.tissueId, labels: sg.labels })), Number(node.params.min_region ?? 20));
      const overlap = contrastOverlap(m, segs);
      patchNode(node.id, {
        rankingCache: {
          inputSignature: contrastSignature(m, segs, node.params), rows: res.rows,
          note: overlap.length ? `⚠ segmentacja liczona z m/z obecnych w macierzy (${overlap.slice(0, 4).map((v) => v.toFixed(2)).join(", ")}${overlap.length > 4 ? "…" : ""}) — kontrast tych m/z jest zawyżony (double dipping)` : undefined,
        },
      });
      return `gotowe — regiony: ${Object.entries(res.regions).map(([t, r]) => `${t}: ${r.length}`).join(", ")}`;
    });
  }

  function runColocNode(node: GraphNode) {
    const r = inputOf(node, "in", "ranking", "ranking");
    if (typeof r === "string") { setAnalizaStatus(node.id, r); return; }
    const m = inputOf(node, "mat", "macierz", "macierz");
    if (typeof m === "string") { setAnalizaStatus(node.id, m); return; }
    if (r.matrixId !== m.matrixId) { setAnalizaStatus(node.id, "ranking pochodzi z innej macierzy"); return; }
    runMarkerTask(node, async () => {
      const res = await fetchMarkerColoc(m.matrixId, r.rows.map((x) => x.peak), Number(node.params.r_threshold ?? 0.8));
      const sizes = new Map<number, number>();
      for (const g of Object.values(res.groups)) sizes.set(g.group, (sizes.get(g.group) ?? 0) + 1);
      const rows: RankingRow[] = r.rows.map((x) => {
        const g = res.groups[String(x.peak)];
        if (!g) return x;
        return { ...x, group: g.group, group_size: sizes.get(g.group), metrics: { ...x.metrics, rep: g.rep === x.peak ? 1 : 0, r_rep: g.r } };
      });
      patchNode(node.id, { rankingCache: { inputSignature: colocSignature(m, r, node.params), rows } });
      const multi = [...sizes.values()].filter((n) => n > 1).length;
      return `gotowe — ${sizes.size} grup, ${multi} z więcej niż jednym pikiem`;
    });
  }

  // Mapy dla "Mapa z rankingu" — pobierane, gdy zmieni się wybrana pozycja/macierz.
  $effect(() => {
    for (const n of graph.nodes) {
      if (n.type !== "markery/top_map") continue;
      const re = inputsFor(n, "in")[0];
      if (!re) continue;
      const r = evalEdge(re);
      if (!r.ok || r.value.kind !== "ranking") continue;
      const row = r.value.rows[Math.max(0, Math.round(Number(n.params.rank ?? 1)) - 1)];
      if (row) ensureMarkerImage(r.value.matrixId, row.peak);
    }
  });

  function setTopMapRank(node: GraphNode, rank: number) {
    patchNode(node.id, { params: { ...node.params, rank } });
  }

  let csvCopyStatus = $state<Record<string, boolean>>({});
  async function copyRankingCsv(node: GraphNode, rows: RankingRow[]) {
    try {
      await navigator.clipboard.writeText(rankingCsv(rows));
      csvCopyStatus = { ...csvCopyStatus, [node.id]: true };
      setTimeout(() => { csvCopyStatus = { ...csvCopyStatus, [node.id]: false }; }, 1200);
    } catch {
      // jak copyMzList — cichy błąd
    }
  }

  function setExcludeMz(node: GraphNode, text: string) {
    patchNode(node.id, { excludeMz: text });
  }

  /** Wartość rankingu z wyjścia węzła (dla podglądu tabeli w węźle). */
  function rankingOf(node: GraphNode): RankingValue | null {
    const r = evalNode(node.id);
    return r.ok && r.value.kind === "ranking" ? r.value : null;
  }

  /** Komórka tabeli rankingu: metryka albo pola specjalne (adnotacja FMP-10, grupa kolokalizacji). */
  function cellValue(r: RankingRow, key: string): string {
    if (key === "fmp") return fmpCandidates(r.mz)[0] ?? "";
    if (key === "group") return r.group === undefined ? "–" : `${r.group}${(r.group_size ?? 1) > 1 ? ` (${r.group_size})` : ""}`;
    return fmtMetric(r.metrics[key]);
  }

  function fmtQ(v: number, digits = 3): string {
    return Number.isFinite(v) ? v.toFixed(digits) : "–";
  }

  function fmtMetric(v: number | null | undefined): string {
    if (v === null || v === undefined) return "–";
    return Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v * 100) / 100) : v.toFixed(3);
  }

  const peaksTraceMemo = new WeakMap<PikiValue, { mz: number[]; intensity: number[]; label: string; color: string; markers?: boolean }[]>();
  /** Widmo + znaczniki wykrytych pików (izotopy innym kolorem) — memo jak zestawTraces. */
  function peaksTraces(pk: PikiValue) {
    let t = peaksTraceMemo.get(pk);
    if (!t) {
      const sp = pk.spectrum!;
      const height = (m: number) => {
        let lo = 0, hi = sp.mz.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (sp.mz[mid] < m) lo = mid + 1; else hi = mid; }
        return sp.intensity[lo] ?? 0;
      };
      const mono = pk.peaks.filter((p) => p.isotope_of === undefined);
      const iso = pk.peaks.filter((p) => p.isotope_of !== undefined);
      t = [
        { mz: mono.map((p) => p.mz), intensity: mono.map((p) => height(p.mz)), label: "piki", color: "#ff5b5b", markers: true },
        { mz: iso.map((p) => p.mz), intensity: iso.map((p) => height(p.mz)), label: "izotopy", color: "#c0ca33", markers: true },
        { mz: sp.mz, intensity: sp.intensity, label: pk.label, color: "#5b9bd5" },
      ];
      peaksTraceMemo.set(pk, t);
    }
    return t;
  }

  let plsDiagNodeId = $state<string | null>(null);
  let plsDiagNode = $derived(plsDiagNodeId ? graph.nodes.find((n) => n.id === plsDiagNodeId) ?? null : null);

  /** Kolory próbek zestawu na wykresie nałożonych widm (równomiernie po kole barw). */
  function sampleColor(i: number, n: number): string {
    return `hsl(${Math.round((360 * i) / Math.max(n, 1))},65%,62%)`;
  }
  // Memo per obiekt wartości (nowy obiekt tylko gdy graf przeliczył węzeł) — bez tego każdy
  // render tworzyłby świeże tablice śladów i wymuszał pełne Plotly.react dla zestawu.
  const zestawTraceMemo = new WeakMap<ZestawValue, { mz: number[]; intensity: number[]; label: string; color: string }[]>();
  function zestawTraces(z: ZestawValue) {
    let t = zestawTraceMemo.get(z);
    if (!t) {
      t = z.samples.map((s, i) => ({ mz: z.mz, intensity: s.intensity, label: s.label, color: sampleColor(i, z.samples.length) }));
      zestawTraceMemo.set(z, t);
    }
    return t;
  }
</script>

<svelte:window onkeydown={onWindowKeydown} onpointerup={() => { if (segDrag) segDrag = null; }} />

{#snippet numParam(node: GraphNode, p: NodeParamDef)}
  <label class="field">
    <span class="field-head">
      <input type="text" inputmode="decimal" class="param-value-input"
             value={node.params[p.key] ?? p.default}
             onpointerdown={(e) => e.stopPropagation()}
             onchange={(e) => {
               const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
               if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default); return; }
               setNodeParamClampedFloat(node, p.key, raw, p.min ?? raw, p.max ?? raw);
               (e.target as HTMLInputElement).value = String(Math.min(p.max ?? raw, Math.max(p.min ?? raw, raw)));
             }}
             onkeydown={(e) => {
               if (e.key === "Enter") (e.target as HTMLInputElement).blur();
               if (e.key === "Escape") {
                 (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default);
                 (e.target as HTMLInputElement).blur();
               }
             }} />
      <span>{p.label}</span>
    </span>
    <input type="range" min={p.min} max={p.max} step={p.step}
           value={node.params[p.key] ?? p.default}
           onpointerdown={(e) => e.stopPropagation()}
           oninput={(e) => setNodeParamClampedFloat(node, p.key, Number((e.target as HTMLInputElement).value), p.min ?? 0, p.max ?? 100)} />
  </label>
{/snippet}

{#snippet selParam(node: GraphNode, p: NodeParamDef, labels: Record<string, string>)}
  <label class="field">
    <span>{p.label}</span>
    <select class="ds-select" value={node.params[p.key] ?? p.default}
            onpointerdown={(e) => e.stopPropagation()}
            onchange={(e) => setNodeStringParam(node, p.key, (e.target as HTMLSelectElement).value)}>
      {#each p.options ?? [] as opt}
        <option value={opt}>{labels[opt] ?? opt}</option>
      {/each}
    </select>
  </label>
{/snippet}

{#snippet paramList(node: GraphNode, labels: Record<string, string>)}
  {#each NODE_TYPES[node.type]?.params ?? [] as p (p.key)}
    {#if typeof p.default === "string" && !p.options}
      <!-- parametry tekstowe bez listy (zestaw danych, tkanka) mają dedykowane kontrolki w węźle -->
    {:else if p.options}
      {@render selParam(node, p, labels)}
    {:else}
      {@render numParam(node, p)}
    {/if}
  {/each}
{/snippet}

{#snippet inputList(node: GraphNode, socketId: string, emptyText: string)}
  <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
    {#if inputsFor(node, socketId).length === 0}
      <div class="combine-list-empty">{emptyText}</div>
    {:else}
      {#each inputsFor(node, socketId) as edge (edge.id)}
        <div class="combine-list-item">
          <span class="combine-list-label">{sourceLabel(edge.from)}</span>
          <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
        </div>
      {/each}
    {/if}
  </div>
{/snippet}

{#snippet rankingTable(rows: RankingRow[], keys: string[], limit: number, pick?: (rank: number) => void, selected?: number)}
  <div class="rank-table" style="max-height:{limit > 8 ? 300 : 130}px"
       onpointerdown={(e) => e.stopPropagation()} onwheel={(e) => e.stopPropagation()}>
    <div class="rank-row rank-head" style="grid-template-columns: 24px 62px 46px repeat({keys.length}, 1fr)">
      <span>#</span><span>m/z</span><span>wynik</span>
      {#each keys as k (k)}<span title={k}>{METRIC_LABELS[k] ?? k}</span>{/each}
    </div>
    {#each rows.slice(0, limit) as r, i (r.peak + ":" + i)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="rank-row" class:rank-pick={!!pick} class:rank-sel={selected === i + 1}
           style="grid-template-columns: 24px 62px 46px repeat({keys.length}, 1fr)"
           title={fmpCandidates(r.mz).join("; ") || undefined}
           onclick={() => pick?.(i + 1)}>
        <span class="top-rank">{i + 1}</span>
        <span>{r.mz.toFixed(3)}{(r.group_size ?? 1) > 1 ? "*" : ""}</span>
        <span>{fmtMetric(r.score)}</span>
        {#each keys as k (k)}<span>{cellValue(r, k)}</span>{/each}
      </div>
    {:else}
      <div class="combine-list-empty">ranking jest pusty</div>
    {/each}
  </div>
{/snippet}

{#snippet nodeRanking(node: GraphNode, keys: string[])}
  {@const rv = rankingOf(node)}
  {#if rv}
    {@render rankingTable(rv.rows, keys, 8)}
  {/if}
{/snippet}

{#snippet runBlock(node: GraphNode, onrun: () => void)}
  <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
          disabled={runningNodeId === node.id}
          onclick={onrun}>
    {runningNodeId === node.id ? "Przetwarzanie…" : "Przetwórz"}
  </button>
  {#if analizaStatus[node.id]}
    <span class="preview-result">{analizaStatus[node.id]}</span>
  {/if}
{/snippet}

<div class="ng-layout">
<div
  bind:this={container}
  class="nodegraph-canvas"
  style="
    background-position: {viewport.x}px {viewport.y}px;
    background-size: {dotSpacingWorld * viewport.zoom}px {dotSpacingWorld * viewport.zoom}px;
    background-image: radial-gradient(rgba(255,255,255,0.16) {dotRadius}px, transparent {dotRadius}px);
  "
  onwheel={onWheel}
  oncontextmenu={onCanvasContextMenu}
  onpointermove={onCanvasPointerMove}
  onpointerup={onCanvasPointerUp}
  onpointerdown={onCanvasPointerDown}
  role="application"
  aria-label="Edytor grafu node'ów"
>
  <div class="nodegraph-content" class:moving={viewMoving} style="transform: translate({viewport.x}px, {viewport.y}px) scale({viewport.zoom});">

    <!-- Edges -->
    <svg class="edges-layer">
      {#each graph.edges as edge (edge.id)}
        {@const fromNode = nodePos(edge.from)}
        {@const toNode = nodePos(edge.to)}
        {#if fromNode && toNode}
          <path d={edgePath(portPos(fromNode, "out", edge.fromSocket), portPos(toNode, "in", edge.toSocket))}
                stroke={EDGE_COLORS[edgeKind(edge)]} stroke-width="2" fill="none" />
        {/if}
      {/each}
      {#if connDrag}
        <path d={edgePath({ x: connDrag.x, y: connDrag.y }, cursorWorld)}
              stroke={EDGE_COLOR_DRAG[connDrag.kind]} stroke-width="2" fill="none" stroke-dasharray="4 3" />
      {/if}
    </svg>

    <!-- Nodes -->
    {#each graph.nodes as node (node.id)}
      {@const def = NODE_TYPES[node.type]}
      {@const pos = effectiveNodePos(node)}
      {#if def}
        <div class="mnode" class:selected={selectedNodeIds.has(node.id)}
             style="left:{pos.x}px; top:{pos.y}px; width:{nodeWidth(node)}px;"
             oncontextmenu={(e) => onNodeContextMenu(e, node)}
             onpointerdown={(e) => onNodeBodyPointerDown(e, node)}
             onpointerenter={() => (hoveredNodeId = node.id)}
             onpointerleave={() => (hoveredNodeId = null)}>
          <div class="mnode-header"
               onpointerdown={(e) => onNodeHeaderPointerDown(e, node)}
               onpointerup={onNodeHeaderPointerUp}>
            <span class="mnode-title">{def.label}</span>
            <span class="node-info" tabindex="0" role="button"
                  title="Otwórz w Dokumentacji"
                  onpointerdown={(e) => e.stopPropagation()}
                  onclick={(e) => { e.stopPropagation(); requestDocsSection({ kind: "node", typeId: node.type }); }}
                  onkeydown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); requestDocsSection({ kind: "node", typeId: node.type }); } }}>
              <span class="node-info-icon">i</span>
              <span class="node-info-tip">{nodeDescription(def)}</span>
            </span>
          </div>

          <div class="mnode-body">
            {#if node.type === "mapa/map_source"}
              {@const meta = nonSegmentSavedMaps.find((m) => m.id === node.savedMapId)}
              <label class="field">
                <span>Zapisana mapa</span>
                <select class="ds-select" value={node.savedMapId ?? ""}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeSavedMap(node, (e.target as HTMLSelectElement).value)}>
                  <option value="">— wybierz —</option>
                  {#each nonSegmentSavedMaps as m (m.id)}
                    <option value={m.id}>{m.name}</option>
                  {/each}
                </select>
              </label>
              <button class="mz-expand-toggle" onpointerdown={(e) => e.stopPropagation()} onclick={() => toggleExpanded(node)}>
                {node.expanded ? "▾ szczegóły" : "▸ szczegóły"}
              </button>
              {#if node.expanded && meta}
                <div class="mz-details" onpointerdown={(e) => e.stopPropagation()}>
                  <input class="mz-details-name-input" value={meta.name}
                         onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                         onblur={(e) => renameSavedMap(meta.id, (e.target as HTMLInputElement).value)} />
                  <div class="saved-meta-row">
                    <span class="mode-tag">{savedMapModeLabel[meta.mode] ?? meta.mode}</span>
                  </div>
                  <div class="saved-sources">
                    {#each meta.sources as s, i (i)}
                      <span class="source-tag">m/z {s.mz.toFixed(2)} ±{s.tol} · {s.datasetLabel}</span>
                    {/each}
                  </div>
                </div>
              {/if}
            {:else if node.type === "mapa/mz_source"}
              {@const ionKey = ionQueryKey(String(node.params.dataset ?? ""), Number(node.params.mz), Number(node.params.tol))}
              {@const tissueOpts = ionTissues(node)}
              <label class="field">
                <span>m/z</span>
                <input class="num-input" type="number" step="0.01" value={node.params.mz ?? 500}
                       onpointerdown={(e) => e.stopPropagation()}
                       onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                       onchange={(e) => { setNodeParamClampedFloat(node, "mz", parseFloat((e.target as HTMLInputElement).value), 50, 3000); ensureIonLoaded(graph.nodes.find((n) => n.id === node.id)!); }} />
              </label>
              <label class="field">
                <span>tolerancja ±[Da]</span>
                <input class="num-input" type="number" step="0.01" min="0.001" value={node.params.tol ?? 0.3}
                       onpointerdown={(e) => e.stopPropagation()}
                       onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                       onchange={(e) => { setNodeParamClampedFloat(node, "tol", parseFloat((e.target as HTMLInputElement).value), 0.001, 5); ensureIonLoaded(graph.nodes.find((n) => n.id === node.id)!); }} />
              </label>
              <label class="field">
                <span>Zestaw danych</span>
                <select class="ds-select" value={(node.params.dataset as string) || activeDatasetId()}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => { setNodeStringParam(node, "dataset", (e.target as HTMLSelectElement).value); setNodeStringParam(node, "tissue", ""); ensureIonLoaded(graph.nodes.find((n) => n.id === node.id)!); }}>
                  <option value={RAW_DATASET_ID}>Dane oryginalne</option>
                  {#each datasets() as d (d.id)}
                    <option value={d.id}>{d.name}</option>
                  {/each}
                </select>
              </label>
              <label class="field">
                <span>Tkanka</span>
                <select class="ds-select" value={(node.params.tissue as string) || tissueOpts[0]?.id || ""}
                        disabled={tissueOpts.length === 0}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "tissue", (e.target as HTMLSelectElement).value)}>
                  {#if tissueOpts.length === 0}
                    <option value="">wczytywanie…</option>
                  {/if}
                  {#each tissueOpts as t (t.id)}
                    <option value={t.id}>{t.label}</option>
                  {/each}
                </select>
              </label>
              {#if ionErrors[ionKey]}
                <span class="preview-result">{ionErrors[ionKey]}</span>
              {/if}
            {:else if node.type === "segmentacja/segment_source"}
              {@const meta = segmentSavedMaps.find((m) => m.id === node.savedMapId)}
              <label class="field">
                <span>Zapisany segment</span>
                <select class="ds-select" value={node.savedMapId ?? ""}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeSavedMap(node, (e.target as HTMLSelectElement).value)}>
                  <option value="">— wybierz —</option>
                  {#each segmentSavedMaps as m (m.id)}
                    <option value={m.id}>{m.name}</option>
                  {/each}
                </select>
              </label>
              <button class="mz-expand-toggle" onpointerdown={(e) => e.stopPropagation()} onclick={() => toggleExpanded(node)}>
                {node.expanded ? "▾ szczegóły" : "▸ szczegóły"}
              </button>
              {#if node.expanded && meta}
                <div class="mz-details" onpointerdown={(e) => e.stopPropagation()}>
                  <input class="mz-details-name-input" value={meta.name}
                         onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                         onblur={(e) => renameSavedMap(meta.id, (e.target as HTMLInputElement).value)} />
                  <div class="saved-sources">
                    {#each meta.sources as s, i (i)}
                      <span class="source-tag">m/z {s.mz.toFixed(2)} ±{s.tol} · {s.datasetLabel}</span>
                    {/each}
                  </div>
                </div>
              {/if}
            {:else if node.type === "mapa/intensity_range"}
              <div class="field" onpointerdown={(e) => e.stopPropagation()}>
                <DualRange
                  min={Number(node.params.min ?? 0) / 100}
                  max={Number(node.params.max ?? 100) / 100}
                  ondisprange={(lo, hi) => setIntensityRange(node, lo, hi)}
                />
              </div>
            {:else if node.type === "mapa/curve"}
              {@const inEdge = graph.edges.find((e) => e.to === node.id && e.toSocket === "in")}
              {@const inOutcome = inEdge ? evalEdge(inEdge) : null}
              {@const histogram = inOutcome?.ok && inOutcome.value.kind === "mapa" ? computeHistogram(inOutcome.value.data, 40, inOutcome.value.mask) : []}
              <div class="field" onpointerdown={(e) => e.stopPropagation()}>
                <CurveEditor
                  points={node.curvePoints ?? DEFAULT_CURVE_POINTS}
                  {histogram}
                  onchange={(points) => setCurvePoints(node, points)}
                />
              </div>
            {:else if node.type === "mapa/combine"}
              <label class="field">
                <span>Sposób łączenia</span>
                <select class="ds-select" value={(node.params.mode as string) ?? "mean"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setCombineMode(node, (e.target as HTMLSelectElement).value)}>
                  {#each COMBINE_MODE_LIST as m}
                    <option value={m}>{COMBINE_MODE_LABELS[m]}</option>
                  {/each}
                </select>
              </label>
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
                {#if inputsFor(node, "in").length === 0}
                  <div class="combine-list-empty">brak podłączonych map</div>
                {:else}
                  {#each inputsFor(node, "in") as edge (edge.id)}
                    <div class="combine-list-item">
                      <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                      <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                    </div>
                  {/each}
                {/if}
              </div>
            {:else if node.type === "mapa/save_output"}
              <label class="field" onpointerdown={(e) => e.stopPropagation()}>
                <span>Nazwa nowej mapy</span>
                <input class="mz-name-input" type="text" placeholder="nazwa…"
                       value={node.saveName ?? ""}
                       oninput={(e) => setSaveName(node, (e.target as HTMLInputElement).value)} />
              </label>
              <button class="run-btn save-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={savingNodeId === node.id}
                      onclick={() => saveOutputNode(node)}>
                {savingNodeId === node.id ? "Zapisywanie…" : "Zapisz jako nową mapę"}
              </button>
              {#if saveStatus[node.id]}
                <span class="preview-result">{saveStatus[node.id]}</span>
              {/if}
            {:else if node.type === "segmentacja/kmeans"}
              <label class="field">
                <span>Algorytm</span>
                <select class="ds-select" value={(node.params.algorithm as string) ?? "kmeans"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "algorithm", (e.target as HTMLSelectElement).value)}>
                  {#each KMEANS_ALGORITHM_LIST as a}
                    <option value={a}>{KMEANS_ALGORITHM_LABELS[a]}</option>
                  {/each}
                </select>
              </label>
              {#if (node.params.algorithm as string) !== "dbscan"}
                <label class="field">
                  <span class="field-head">
                    <input type="text" inputmode="numeric" class="param-value-input"
                           value={node.params.k ?? 3}
                           onpointerdown={(e) => e.stopPropagation()}
                           onchange={(e) => {
                             const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                             if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.k ?? 3); return; }
                             setKmeansK(node, raw);
                             (e.target as HTMLInputElement).value = String(Math.min(10, Math.max(2, Math.round(raw))));
                           }}
                           onkeydown={(e) => {
                             if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                             if (e.key === "Escape") {
                               (e.target as HTMLInputElement).value = String(node.params.k ?? 3);
                               (e.target as HTMLInputElement).blur();
                             }
                           }} />
                    <span>k (liczba grup)</span>
                  </span>
                  <input type="range" min="2" max="10" step="1"
                         value={Number(node.params.k ?? 3)}
                         onpointerdown={(e) => e.stopPropagation()}
                         oninput={(e) => setKmeansK(node, Number((e.target as HTMLInputElement).value))} />
                </label>
              {:else}
                <label class="field">
                  <span class="field-head">
                    <input type="text" inputmode="decimal" class="param-value-input"
                           value={node.params.eps ?? 0.1}
                           onpointerdown={(e) => e.stopPropagation()}
                           onchange={(e) => {
                             const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                             if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.eps ?? 0.1); return; }
                             setNodeParamClampedFloat(node, "eps", raw, 0.01, 1);
                           }}
                           onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                    <span>eps (promień sąsiedztwa)</span>
                  </span>
                  <input type="range" min="0.01" max="1" step="0.01"
                         value={Number(node.params.eps ?? 0.1)}
                         onpointerdown={(e) => e.stopPropagation()}
                         oninput={(e) => setNodeParamClampedFloat(node, "eps", Number((e.target as HTMLInputElement).value), 0.01, 1)} />
                </label>
                <label class="field">
                  <span class="field-head">
                    <input type="text" inputmode="numeric" class="param-value-input"
                           value={node.params.minPts ?? 4}
                           onpointerdown={(e) => e.stopPropagation()}
                           onchange={(e) => {
                             const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                             if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.minPts ?? 4); return; }
                             setNodeParamClamped(node, "minPts", raw, 2, 50);
                           }}
                           onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                    <span>minPts (min. sąsiadów)</span>
                  </span>
                  <input type="range" min="2" max="50" step="1"
                         value={Number(node.params.minPts ?? 4)}
                         onpointerdown={(e) => e.stopPropagation()}
                         oninput={(e) => setNodeParamClamped(node, "minPts", Number((e.target as HTMLInputElement).value), 2, 50)} />
                </label>
              {/if}
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
                {#if inputsFor(node, "in").length === 0}
                  <div class="combine-list-empty">brak podłączonej mapy</div>
                {:else}
                  {#each inputsFor(node, "in") as edge (edge.id)}
                    <div class="combine-list-item">
                      <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                      <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                    </div>
                  {/each}
                {/if}
              </div>
              <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={runningNodeId === node.id}
                      onclick={() => runKmeansNode(node)}>
                {runningNodeId === node.id ? "Przetwarzanie…" : "Przetwórz"}
              </button>
              {#if kmeansStatus[node.id]}
                <span class="preview-result">{kmeansStatus[node.id]}</span>
              {/if}
            {:else if node.type === "segmentacja/select_segments"}
              {@const inEdge = graph.edges.find((e) => e.to === node.id && e.toSocket === "in")}
              {@const inOutcome = inEdge ? evalEdge(inEdge) : null}
              <div class="seg-checklist" onpointerdown={(e) => e.stopPropagation()}>
                {#if inOutcome?.ok && inOutcome.value.kind === "segmentacja"}
                  {#each inOutcome.value.legend as l (l.label)}
                    <label class="seg-check-item">
                      <input type="checkbox" class="cb-input cb-input-sm"
                             checked={(node.selectedLabels ?? []).includes(l.label)}
                             onchange={() => toggleSegmentLabel(node, l.label)} />
                      <span class="seg-swatch" style="background:{SEG_PALETTE[l.label % SEG_PALETTE.length]}"></span>
                      <span class="cb-label">klasa {l.label} ({l.count}px)</span>
                    </label>
                  {/each}
                {:else}
                  <div class="combine-list-empty">podłącz wynik k-means</div>
                {/if}
              </div>
            {:else if node.type === "segmentacja/merge_segments"}
              <label class="field">
                <span>Sposób łączenia</span>
                <select class="ds-select" value={(node.params.mode as string) ?? "sum"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setCombineMode(node, (e.target as HTMLSelectElement).value)}>
                  {#each MERGE_MODE_LIST as m}
                    <option value={m}>{MERGE_MODE_LABELS[m]}</option>
                  {/each}
                </select>
              </label>
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
                {#if inputsFor(node, "in").length === 0}
                  <div class="combine-list-empty">brak podłączonych segmentów</div>
                {:else}
                  {#each inputsFor(node, "in") as edge (edge.id)}
                    <div class="combine-list-item">
                      <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                      <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                    </div>
                  {/each}
                {/if}
              </div>
            {:else if node.type === "segmentacja/segments_to_segmentation"}
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
                {#if inputsFor(node, "in").length === 0}
                  <div class="combine-list-empty">brak podłączonych segmentów</div>
                {:else}
                  {#each inputsFor(node, "in") as edge, i (edge.id)}
                    {@const hidden = (node.hiddenSegmentEdges ?? []).includes(edge.id)}
                    <div class="combine-list-item seg-layer-item"
                         class:seg-layer-dragging={segDrag?.nodeId === node.id && segDrag.fromIndex === i}
                         class:seg-layer-dropzone={segDrag?.nodeId === node.id && segDrag.overIndex === i && segDrag.fromIndex !== i}
                         class:seg-layer-hidden={hidden}
                         onpointerup={() => segDragEnd(node)}
                         onpointerenter={() => segDragOverItem(i)}>
                      <span class="seg-drag-handle" title="Przeciągnij, aby zmienić kolejność warstw"
                            onpointerdown={(e) => { e.stopPropagation(); segDragStart(node, "in", i); }}>⠿</span>
                      <span class="seg-swatch" style="background:{SEG_PALETTE[i % SEG_PALETTE.length]}"></span>
                      <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                      <button class="seg-visibility-toggle" class:seg-visibility-off={hidden}
                              onclick={() => toggleHiddenSegmentEdge(node, edge.id)}
                              title={hidden ? "Pokaż segment" : "Wygaś segment"}>
                        {hidden ? "◌" : "●"}
                      </button>
                      <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                    </div>
                  {/each}
                {/if}
              </div>
            {:else if node.type === "segmentacja/remove_islands"}
              <label class="field">
                <span class="field-head">
                  <input type="text" inputmode="numeric" class="param-value-input"
                         value={node.params.islandMax ?? 1}
                         onpointerdown={(e) => e.stopPropagation()}
                         onchange={(e) => {
                           const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                           if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.islandMax ?? 1); return; }
                           setNodeParamClamped(node, "islandMax", raw, 1, 20);
                           (e.target as HTMLInputElement).value = String(Math.min(20, Math.max(1, Math.round(raw))));
                         }}
                         onkeydown={(e) => {
                           if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                           if (e.key === "Escape") {
                             (e.target as HTMLInputElement).value = String(node.params.islandMax ?? 1);
                             (e.target as HTMLInputElement).blur();
                           }
                         }} />
                  <span>maks. rozmiar (px)</span>
                </span>
                <input type="range" min="1" max="20" step="1"
                       value={Number(node.params.islandMax ?? 1)}
                       onpointerdown={(e) => e.stopPropagation()}
                       oninput={(e) => setNodeParamClamped(node, "islandMax", Number((e.target as HTMLInputElement).value), 1, 20)} />
              </label>
              <label class="seg-check-item" onpointerdown={(e) => e.stopPropagation()}>
                <input type="checkbox" class="cb-input cb-input-sm" checked={node.invertIslandTarget ?? false} onchange={() => toggleInvertIslandTarget(node)} />
                <span class="cb-label">Odwróć kolory (usuń wysepki poza segmentem)</span>
              </label>
            {:else if node.type === "segmentacja/local_density"}
              <label class="field">
                <span class="field-head">
                  <input type="text" inputmode="numeric" class="param-value-input"
                         value={node.params.radius ?? 3}
                         onpointerdown={(e) => e.stopPropagation()}
                         onchange={(e) => {
                           const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                           if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.radius ?? 3); return; }
                           setNodeParamClamped(node, "radius", raw, 1, 15);
                           (e.target as HTMLInputElement).value = String(Math.min(15, Math.max(1, Math.round(raw))));
                         }}
                         onkeydown={(e) => {
                           if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                           if (e.key === "Escape") {
                             (e.target as HTMLInputElement).value = String(node.params.radius ?? 3);
                             (e.target as HTMLInputElement).blur();
                           }
                         }} />
                  <span>promień okna (px)</span>
                </span>
                <input type="range" min="1" max="15" step="1"
                       value={Number(node.params.radius ?? 3)}
                       onpointerdown={(e) => e.stopPropagation()}
                       oninput={(e) => setNodeParamClamped(node, "radius", Number((e.target as HTMLInputElement).value), 1, 15)} />
              </label>
              <label class="field">
                <span class="field-head">
                  <input type="text" inputmode="decimal" class="param-value-input"
                         value={node.params.threshold ?? 0.5}
                         onpointerdown={(e) => e.stopPropagation()}
                         onchange={(e) => {
                           const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                           if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.threshold ?? 0.5); return; }
                           setNodeParamClampedFloat(node, "threshold", raw, 0.05, 0.95);
                           (e.target as HTMLInputElement).value = String(Math.min(0.95, Math.max(0.05, raw)));
                         }}
                         onkeydown={(e) => {
                           if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                           if (e.key === "Escape") {
                             (e.target as HTMLInputElement).value = String(node.params.threshold ?? 0.5);
                             (e.target as HTMLInputElement).blur();
                           }
                         }} />
                  <span>próg gęstości (0–1)</span>
                </span>
                <input type="range" min="0.05" max="0.95" step="0.05"
                       value={Number(node.params.threshold ?? 0.5)}
                       onpointerdown={(e) => e.stopPropagation()}
                       oninput={(e) => setNodeParamClampedFloat(node, "threshold", Number((e.target as HTMLInputElement).value), 0.05, 0.95)} />
              </label>
            {:else if node.type === "segmentacja/morphology"}
              <label class="field">
                <span>Operacja</span>
                <select class="ds-select" value={(node.params.mode as string) ?? "close"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "mode", (e.target as HTMLSelectElement).value)}>
                  {#each MORPHOLOGY_MODE_LIST as m}
                    <option value={m}>{MORPHOLOGY_MODE_LABELS[m]}</option>
                  {/each}
                </select>
              </label>
              <label class="field">
                <span>Kształt sąsiedztwa</span>
                <select class="ds-select" value={(node.params.shape as string) ?? "diamond"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "shape", (e.target as HTMLSelectElement).value)}>
                  {#each MORPHOLOGY_SHAPE_LIST as s}
                    <option value={s}>{MORPHOLOGY_SHAPE_LABELS[s]}</option>
                  {/each}
                </select>
              </label>
              <label class="field">
                <span class="field-head">
                  <input type="text" inputmode="numeric" class="param-value-input"
                         value={node.params.radius ?? 1}
                         onpointerdown={(e) => e.stopPropagation()}
                         onchange={(e) => {
                           const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                           if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.radius ?? 1); return; }
                           setNodeParamClamped(node, "radius", raw, 1, 10);
                           (e.target as HTMLInputElement).value = String(Math.min(10, Math.max(1, Math.round(raw))));
                         }}
                         onkeydown={(e) => {
                           if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                           if (e.key === "Escape") {
                             (e.target as HTMLInputElement).value = String(node.params.radius ?? 1);
                             (e.target as HTMLInputElement).blur();
                           }
                         }} />
                  <span>promień (px)</span>
                </span>
                <input type="range" min="1" max="10" step="1"
                       value={Number(node.params.radius ?? 1)}
                       onpointerdown={(e) => e.stopPropagation()}
                       oninput={(e) => setNodeParamClamped(node, "radius", Number((e.target as HTMLInputElement).value), 1, 10)} />
              </label>
            {:else if node.type === "segmentacja/keep_largest"}
              <label class="field">
                <span class="field-head">
                  <input type="text" inputmode="numeric" class="param-value-input"
                         value={node.params.keepK ?? 1}
                         onpointerdown={(e) => e.stopPropagation()}
                         onchange={(e) => {
                           const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                           if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params.keepK ?? 1); return; }
                           setNodeParamClamped(node, "keepK", raw, 1, 10);
                           (e.target as HTMLInputElement).value = String(Math.min(10, Math.max(1, Math.round(raw))));
                         }}
                         onkeydown={(e) => {
                           if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                           if (e.key === "Escape") {
                             (e.target as HTMLInputElement).value = String(node.params.keepK ?? 1);
                             (e.target as HTMLInputElement).blur();
                           }
                         }} />
                  <span>liczba składowych (K)</span>
                </span>
                <input type="range" min="1" max="10" step="1"
                       value={Number(node.params.keepK ?? 1)}
                       onpointerdown={(e) => e.stopPropagation()}
                       oninput={(e) => setNodeParamClamped(node, "keepK", Number((e.target as HTMLInputElement).value), 1, 10)} />
              </label>
            {:else if node.type === "segmentacja/active_contour"}
              {#each NODE_TYPES[node.type]?.params ?? [] as p (p.key)}
                <label class="field">
                  <span class="field-head">
                    <input type="text" inputmode="decimal" class="param-value-input"
                           value={node.params[p.key] ?? p.default}
                           onpointerdown={(e) => e.stopPropagation()}
                           onchange={(e) => {
                             const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                             if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default); return; }
                             setNodeParamClampedFloat(node, p.key, raw, p.min ?? raw, p.max ?? raw);
                             (e.target as HTMLInputElement).value = String(Math.min(p.max ?? raw, Math.max(p.min ?? raw, raw)));
                           }}
                           onkeydown={(e) => {
                             if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                             if (e.key === "Escape") {
                               (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default);
                               (e.target as HTMLInputElement).blur();
                             }
                           }} />
                    <span>{p.label}</span>
                  </span>
                  <input type="range" min={p.min} max={p.max} step={p.step}
                         value={node.params[p.key] ?? p.default}
                         onpointerdown={(e) => e.stopPropagation()}
                         oninput={(e) => setNodeParamClampedFloat(node, p.key, Number((e.target as HTMLInputElement).value), p.min ?? 0, p.max ?? 100)} />
                </label>
              {/each}
              <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={runningNodeId === node.id}
                      onclick={() => runMorphSnakesNode(node)}>
                {runningNodeId === node.id ? "Przetwarzanie…" : "Przetwórz"}
              </button>
              {#if segPostStatus[node.id]}
                <span class="preview-result">{segPostStatus[node.id]}</span>
              {/if}
            {:else if node.type === "segmentacja/spectral_refine"}
              {#each NODE_TYPES[node.type]?.params ?? [] as p (p.key)}
                <label class="field">
                  <span class="field-head">
                    <input type="text" inputmode="decimal" class="param-value-input"
                           value={node.params[p.key] ?? p.default}
                           onpointerdown={(e) => e.stopPropagation()}
                           onchange={(e) => {
                             const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                             if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default); return; }
                             setNodeParamClampedFloat(node, p.key, raw, p.min ?? raw, p.max ?? raw);
                             (e.target as HTMLInputElement).value = String(Math.min(p.max ?? raw, Math.max(p.min ?? raw, raw)));
                           }}
                           onkeydown={(e) => {
                             if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                             if (e.key === "Escape") {
                               (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default);
                               (e.target as HTMLInputElement).blur();
                             }
                           }} />
                    <span>{p.label}</span>
                  </span>
                  <input type="range" min={p.min} max={p.max} step={p.step}
                         value={node.params[p.key] ?? p.default}
                         onpointerdown={(e) => e.stopPropagation()}
                         oninput={(e) => setNodeParamClampedFloat(node, p.key, Number((e.target as HTMLInputElement).value), p.min ?? 0, p.max ?? 100)} />
                </label>
              {/each}
              <label class="field">
                <span>Zestaw danych</span>
                <select class="ds-select" value={(node.params.dataset as string) ?? ""}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "dataset", (e.target as HTMLSelectElement).value)}>
                  <option value="">Aktywny zestaw</option>
                  {#each datasets() as d}
                    <option value={d.id}>{d.name}</option>
                  {/each}
                </select>
              </label>
              <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={runningNodeId === node.id}
                      onclick={() => runSpectralRefineNode(node)}>
                {runningNodeId === node.id ? "Przetwarzanie…" : "Przetwórz"}
              </button>
              {#if segPostStatus[node.id]}
                <span class="preview-result">{segPostStatus[node.id]}</span>
              {/if}
            {:else if node.type === "segmentacja/save_segment"}
              <label class="field" onpointerdown={(e) => e.stopPropagation()}>
                <span>Nazwa nowego segmentu</span>
                <input class="mz-name-input" type="text" placeholder="nazwa…"
                       value={node.saveName ?? ""}
                       oninput={(e) => setSaveName(node, (e.target as HTMLInputElement).value)} />
              </label>
              <button class="run-btn save-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={savingNodeId === node.id}
                      onclick={() => saveSegmentNode(node)}>
                {savingNodeId === node.id ? "Zapisywanie…" : "Zapisz jako nowy segment"}
              </button>
              {#if saveStatus[node.id]}
                <span class="preview-result">{saveStatus[node.id]}</span>
              {/if}
            {:else if node.type === "widmo/spectrum_source"}
              {@const meta = savedSpectraList().find((m) => m.id === node.savedSpectrumId)}
              <label class="field">
                <span>Zapisane widmo</span>
                <select class="ds-select" value={node.savedSpectrumId ?? ""}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeSpectrumSource(node, (e.target as HTMLSelectElement).value)}>
                  <option value="">— wybierz —</option>
                  {#each savedSpectraList() as m (m.id)}
                    <option value={m.id}>{m.name}</option>
                  {/each}
                </select>
              </label>
              <button class="mz-expand-toggle" onpointerdown={(e) => e.stopPropagation()} onclick={() => toggleExpanded(node)}>
                {node.expanded ? "▾ szczegóły" : "▸ szczegóły"}
              </button>
              {#if node.expanded && meta}
                <div class="mz-details" onpointerdown={(e) => e.stopPropagation()}>
                  <input class="mz-details-name-input" value={meta.name}
                         onkeydown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                         onblur={(e) => renameSavedSpectrum(meta.id, (e.target as HTMLInputElement).value)} />
                  <div class="saved-sources">
                    {#each meta.sources as s, i (i)}
                      <span class="source-tag">{s.note ?? `(${s.x},${s.y}) · ${s.datasetLabel ?? s.datasetId ?? "?"}`}</span>
                    {/each}
                  </div>
                </div>
              {/if}
            {:else if node.type === "widmo/from_segment"}
              {#each NODE_TYPES[node.type]?.params ?? [] as p (p.key)}
                <label class="field">
                  <span>{p.label}</span>
                  <select class="ds-select" value={node.params[p.key] ?? p.default}
                          onpointerdown={(e) => e.stopPropagation()}
                          onchange={(e) => setCombineMode(node, (e.target as HTMLSelectElement).value)}>
                    {#each p.options ?? [] as opt}
                      <option value={opt}>{WIDMO_COMBINE_MODE_LABELS[opt as keyof typeof WIDMO_COMBINE_MODE_LABELS] ?? opt}</option>
                    {/each}
                  </select>
                </label>
              {/each}
              <label class="field">
                <span>Zestaw danych</span>
                <select class="ds-select" value={(node.params.dataset as string) ?? RAW_DATASET_ID}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "dataset", (e.target as HTMLSelectElement).value)}>
                  <option value={RAW_DATASET_ID}>Dane oryginalne</option>
                  {#each datasets() as d}
                    <option value={d.id}>{d.name}</option>
                  {/each}
                </select>
              </label>
              <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={runningNodeId === node.id}
                      onclick={() => runFromSegmentNode(node)}>
                {runningNodeId === node.id ? "Przetwarzanie…" : "Przetwórz"}
              </button>
              {#if widmoRunStatus[node.id]}
                <span class="preview-result">{widmoRunStatus[node.id]}</span>
              {/if}
            {:else if node.type === "widmo/combine"}
              <label class="field">
                <span>Sposób łączenia</span>
                <select class="ds-select" value={(node.params.mode as string) ?? "sum"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setCombineMode(node, (e.target as HTMLSelectElement).value)}>
                  {#each WIDMO_COMBINE_MODE_LIST as m}
                    <option value={m}>{WIDMO_COMBINE_MODE_LABELS[m]}</option>
                  {/each}
                </select>
              </label>
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
                {#if inputsFor(node, "in").length === 0}
                  <div class="combine-list-empty">brak podłączonych widm</div>
                {:else}
                  {#each inputsFor(node, "in") as edge (edge.id)}
                    <div class="combine-list-item">
                      <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                      <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                    </div>
                  {/each}
                {/if}
              </div>
            {:else if node.type === "widmo/normalize"}
              <label class="field">
                <span>Tryb</span>
                <select class="ds-select" value={(node.params.mode as string) ?? "tic"}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setCombineMode(node, (e.target as HTMLSelectElement).value)}>
                  {#each WIDMO_NORMALIZE_MODE_LIST as m}
                    <option value={m}>{WIDMO_NORMALIZE_MODE_LABELS[m]}</option>
                  {/each}
                </select>
              </label>
            {:else if node.type === "widmo/transform"}
              {@render paramList(node, TRANSFORM_MODE_LABELS)}
            {:else if node.type === "widmo/smooth" || node.type === "widmo/baseline" || node.type === "widmo/peakpick"}
              {@render paramList(node, BASELINE_METHOD_LABELS)}
              <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={runningNodeId === node.id}
                      onclick={() => runSpectrumProcessNode(node)}>
                {runningNodeId === node.id ? "Przetwarzanie…" : "Przetwórz"}
              </button>
              {#if widmoRunStatus[node.id]}
                <span class="preview-result">{widmoRunStatus[node.id]}</span>
              {/if}
            {:else if node.type === "widmo/compare"}
              <div class="field" onpointerdown={(e) => e.stopPropagation()}>
                <span>Widmo A</span>
                <div class="combine-list">
                  {#if inputsFor(node, "a").length === 0}
                    <div class="combine-list-empty">podłącz widmo A</div>
                  {:else}
                    {#each inputsFor(node, "a") as edge (edge.id)}
                      <div class="combine-list-item">
                        <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                        <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                      </div>
                    {/each}
                  {/if}
                </div>
              </div>
              <div class="field" onpointerdown={(e) => e.stopPropagation()}>
                <span>Widmo B</span>
                <div class="combine-list">
                  {#if inputsFor(node, "b").length === 0}
                    <div class="combine-list-empty">podłącz widmo B</div>
                  {:else}
                    {#each inputsFor(node, "b") as edge (edge.id)}
                      <div class="combine-list-item">
                        <span class="combine-list-label">{sourceLabel(edge.from)}</span>
                        <button class="combine-remove" onclick={() => removeEdge(edge.id)} title="Usuń połączenie">×</button>
                      </div>
                    {/each}
                  {/if}
                </div>
              </div>
              <label class="seg-check-item" onpointerdown={(e) => e.stopPropagation()}>
                <input type="checkbox" class="cb-input cb-input-sm" checked={node.showDiff ?? false} onchange={() => toggleShowDiff(node)} />
                <span class="cb-label">pokaż różnicę (A−B)</span>
              </label>
              {#if true}
                {@const aEdge = graph.edges.find((e) => e.to === node.id && e.toSocket === "a")}
                {@const bEdge = graph.edges.find((e) => e.to === node.id && e.toSocket === "b")}
                {@const aOutcome = aEdge ? evalEdge(aEdge) : null}
                {@const bOutcome = bEdge ? evalEdge(bEdge) : null}
                {@const aVal = aOutcome?.ok && aOutcome.value.kind === "widmo" ? aOutcome.value : null}
                {@const bVal = bOutcome?.ok && bOutcome.value.kind === "widmo" ? bOutcome.value : null}
                <div class="mz-preview" style="height:180px">
                  {#if aVal && bVal}
                    {@const traces = [
                      { mz: aVal.mz, intensity: aVal.intensity, label: "A", color: "#5b9bd5" },
                      { mz: bVal.mz, intensity: bVal.intensity, label: "B", color: "#ffc951" },
                      ...(node.showDiff && aVal.mz.length === bVal.mz.length
                        ? [{ mz: aVal.mz, intensity: aVal.intensity.map((v, i) => v - bVal.intensity[i]), label: "A−B", color: "#7bc47f" }]
                        : []),
                    ]}
                    <SpectrumTracesPlot {traces} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomWidmoTraces = traces)} title="Powiększ">⤢</button>
                  {:else}
                    <div class="mz-preview-empty">podłącz oba widma (A i B)</div>
                  {/if}
                </div>
              {/if}
            {:else if node.type === "widmo/mz_list"}
              {#each NODE_TYPES[node.type]?.params ?? [] as p (p.key)}
                <label class="field">
                  <span class="field-head">
                    <input type="text" inputmode="decimal" class="param-value-input"
                           value={node.params[p.key] ?? p.default}
                           onpointerdown={(e) => e.stopPropagation()}
                           onchange={(e) => {
                             const raw = Number((e.target as HTMLInputElement).value.replace(',', '.'));
                             if (Number.isNaN(raw)) { (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default); return; }
                             setNodeParamClampedFloat(node, p.key, raw, p.min ?? raw, p.max ?? raw);
                             (e.target as HTMLInputElement).value = String(Math.min(p.max ?? raw, Math.max(p.min ?? raw, raw)));
                           }}
                           onkeydown={(e) => {
                             if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                             if (e.key === "Escape") {
                               (e.target as HTMLInputElement).value = String(node.params[p.key] ?? p.default);
                               (e.target as HTMLInputElement).blur();
                             }
                           }} />
                    <span>{p.label}</span>
                  </span>
                  <input type="range" min={p.min} max={p.max} step={p.step}
                         value={node.params[p.key] ?? p.default}
                         onpointerdown={(e) => e.stopPropagation()}
                         oninput={(e) => setNodeParamClampedFloat(node, p.key, Number((e.target as HTMLInputElement).value), p.min ?? 0, p.max ?? 100)} />
                </label>
              {/each}
              {#if true}
                {@const inEdge = graph.edges.find((e) => e.to === node.id && e.toSocket === "in")}
                {@const inOutcome = inEdge ? evalEdge(inEdge) : null}
                {@const widmoVal = inOutcome?.ok && inOutcome.value.kind === "widmo" ? inOutcome.value : null}
                {@const t1 = Number(node.params.threshold1_frac ?? 0.05)}
                {@const t2 = Number(node.params.threshold2_frac ?? 1)}
                {@const maxI = widmoVal ? maxIntensity(widmoVal.intensity) : 0}
                {@const lo = Math.min(t1, t2) * maxI}
                {@const hi = Math.max(t1, t2) * maxI}
                {@const matches = widmoVal ? filterMzByIntensityBand(widmoVal.mz, widmoVal.intensity, lo, hi) : []}
                {@const listText = formatMzListText(matches, mzListDecimals())}
                <div class="mz-preview" style="height:180px">
                  {#if widmoVal}
                    {@const traces = [
                      { mz: widmoVal.mz, intensity: widmoVal.intensity, label: widmoVal.label, color: "#5b9bd5" },
                      { mz: widmoVal.mz, intensity: widmoVal.mz.map(() => lo), label: "Próg dolny", color: "#ff8a5b" },
                      { mz: widmoVal.mz, intensity: widmoVal.mz.map(() => hi), label: "Próg górny", color: "#4dd0e1" },
                    ]}
                    <SpectrumTracesPlot {traces} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomWidmoTraces = traces)} title="Powiększ">⤢</button>
                  {:else}
                    <div class="mz-preview-empty">podłącz wejście (widmo)</div>
                  {/if}
                </div>
                {#if widmoVal}
                  <label class="field" onpointerdown={(e) => e.stopPropagation()}>
                    <span>Lista m/z ({matches.length}) — do skopiowania</span>
                    <textarea class="mz-name-input mz-list-output" readonly rows="2">{listText}</textarea>
                  </label>
                  <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                          onclick={() => copyMzList(node, listText)}>
                    {mzListCopyStatus[node.id] ? "Skopiowano ✓" : "Kopiuj listę m/z"}
                  </button>
                {/if}
              {/if}
            {:else if node.type === "lcms/set_samples"}
              {@const lp = NODE_TYPES[node.type].params}
              {@render selParam(node, lp[0], LCMS_PARAM_LABELS)}
              {#if node.params.feature === "summed"}
                {@render numParam(node, lp[5])}
              {:else}
                {@render selParam(node, lp[1], LCMS_PARAM_LABELS)}
                {@render numParam(node, lp[2])}
                {@render numParam(node, lp[3])}
                {@render numParam(node, lp[4])}
              {/if}
              <div class="lcms-groups" onpointerdown={(e) => e.stopPropagation()}>
                {#each sampleGroups() as g (g)}
                  <button class="lcms-group-btn" onclick={() => pickLcmsGroup(node, g)} title="Zaznacz włączone próbki grupy">{g}</button>
                {:else}
                  <span class="combine-list-empty">nadaj grupy w zakładce Próbki</span>
                {/each}
              </div>
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()} onwheel={(e) => e.stopPropagation()}>
                {#each lcmsSamples() as s (s.id)}
                  <label class="seg-check-item" class:lcms-off={!sampleUi(s.id).enabled}>
                    <input type="checkbox" class="cb-input cb-input-sm" disabled={!sampleUi(s.id).enabled}
                           checked={(node.lcmsSampleIds ?? []).includes(s.id)}
                           onchange={() => toggleLcmsSample(node, s.id)} />
                    <span class="seg-swatch" style="background:{sampleUi(s.id).color}"></span>
                    <span class="cb-label">{sampleLabel(s.id)}{sampleUi(s.id).group ? ` · ${sampleUi(s.id).group}` : ""}</span>
                  </label>
                {:else}
                  <div class="combine-list-empty">brak próbek — wczytaj pliki .mgf w zakładce Próbki</div>
                {/each}
              </div>
              {@render runBlock(node, () => runLcmsSetNode(node))}
            {:else if node.type === "analiza/set_tissues"}
              {@const ds = String(node.params.dataset ?? "")}
              <label class="field">
                <span>Zestaw danych</span>
                <select class="ds-select" value={ds}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setSetTissuesDataset(node, (e.target as HTMLSelectElement).value)}>
                  {#each datasets() as d (d.id)}
                    <option value={d.id}>{d.name}</option>
                  {/each}
                </select>
              </label>
              {@render selParam(node, NODE_TYPES[node.type].params[0], SET_MODE_LABELS)}
              <div class="combine-list" onpointerdown={(e) => e.stopPropagation()}>
                {#each tissuesByDataset[ds] ?? [] as t (t.id)}
                  <label class="seg-check-item">
                    <input type="checkbox" class="cb-input cb-input-sm"
                           checked={(node.tissueIds ?? []).includes(t.id)}
                           onchange={() => toggleSetTissue(node, t.id)} />
                    <span class="cb-label">{tissueDisplayLabel(t)}</span>
                  </label>
                {:else}
                  <div class="combine-list-empty">brak tkanek w zestawie</div>
                {/each}
              </div>
              {@render runBlock(node, () => runSetTissuesNode(node))}
            {:else if node.type === "analiza/set_segments"}
              <label class="field">
                <span>Zestaw danych</span>
                <select class="ds-select" value={String(node.params.dataset ?? "")}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "dataset", (e.target as HTMLSelectElement).value)}>
                  <option value={RAW_DATASET_ID}>Dane oryginalne</option>
                  {#each datasets() as d (d.id)}
                    <option value={d.id}>{d.name}</option>
                  {/each}
                </select>
              </label>
              {@render selParam(node, NODE_TYPES[node.type].params[0], SET_MODE_LABELS)}
              {@render inputList(node, "in", "brak podłączonych segmentów")}
              {@render runBlock(node, () => runSetSegmentsNode(node))}
            {:else if node.type === "analiza/set_spectra"}
              {@render inputList(node, "in", "brak podłączonych widm")}
            {:else if node.type === "analiza/preprocess"}
              {@render paramList(node, PRE_NORMALIZE_LABELS)}
              {@render runBlock(node, () => runPreprocessNode(node))}
            {:else if node.type === "analiza/mean_spectrum"}
              {@render paramList(node, MEAN_MODE_LABELS)}
            {:else if node.type === "analiza/pls_da"}
              {@render paramList(node, PLS_OUTPUT_LABELS)}
              {@render runBlock(node, () => runPlsNode(node))}
              {#if node.plsCache}
                {@const r = node.plsCache.result}
                <div class="pls-stats" onpointerdown={(e) => e.stopPropagation()}>
                  <span>LV <b>{r.lv}</b>{r.lv !== r.lv_requested ? ` (z ${r.lv_requested})` : ""} · {r.n_a} vs {r.n_b} próbek</span>
                  <span>R² <b>{r.r2.toFixed(2)}</b> · Q² <b class:pls-bad={r.q2 < 0.3}>{r.q2.toFixed(2)}</b> · trafność CV <b>{(r.cv_accuracy * 100).toFixed(0)}%</b></span>
                  {#if r.perm_p !== null}<span>p (permutacje) <b>{r.perm_p.toFixed(3)}</b></span>{/if}
                  {#if r.q2 < 0.3}<span class="pls-bad">słaby model — różnice mogą być przypadkowe</span>{/if}
                </div>
                <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                        onclick={() => (plsDiagNodeId = node.id)}>Diagnostyka</button>
              {/if}
            {:else if node.type === "analiza/top_mz"}
              {@render paramList(node, TOP_MZ_SIGN_LABELS)}
              {#if true}
                {@const betaEdge = inputsFor(node, "in")[0]}
                {@const bgEdge = inputsFor(node, "bg")[0]}
                {@const betaOut = betaEdge ? evalEdge(betaEdge) : null}
                {@const bgOut = bgEdge ? evalEdge(bgEdge) : null}
                {@const betaVal = betaOut?.ok && betaOut.value.kind === "widmo" ? betaOut.value : null}
                {@const bgCand = bgOut?.ok && bgOut.value.kind === "widmo" ? bgOut.value : null}
                {@const bgVal = betaVal && bgCand && bgCand.mz.length === betaVal.mz.length ? bgCand : null}
                {@const featLabels = betaVal?.featureLabels}
                {@const top = betaVal ? topMzPeaks(betaVal.mz, betaVal.intensity, Math.round(Number(node.params.k ?? 10)), featLabels ? 0 : Number(node.params.min_gap ?? 0.5), ((node.params.sign as TopMzSign) ?? "abs")) : []}
                {@const listText = formatMzListText(top.map((e) => e.mz).sort((x, y) => x - y), mzListDecimals())}
                <div class="mz-preview" style="height:180px">
                  {#if betaVal}
                    {@const base = bgVal ?? betaVal}
                    {@const traces = [
                      { mz: top.map((e) => base.mz[e.index]), intensity: top.map((e) => base.intensity[e.index]), label: "Top m/z", color: "#ff5b5b", markers: true },
                      { mz: base.mz, intensity: base.intensity, label: base.label, color: "#5b9bd5" },
                    ]}
                    <SpectrumTracesPlot {traces} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomWidmoTraces = traces)} title="Powiększ">⤢</button>
                  {:else}
                    <div class="mz-preview-empty">{betaOut && !betaOut.ok ? betaOut.error : "podłącz widmo beta (wyjście PLS-DA)"}</div>
                  {/if}
                </div>
                {#if betaVal}
                  {@const signed = betaVal.intensity.some((v) => v < 0)}
                  {#if bgCand && !bgVal}
                    <span class="preview-result">tło ma inną siatkę m/z niż beta — pominięte</span>
                  {/if}
                  <div class="top-table" onpointerdown={(e) => e.stopPropagation()} onwheel={(e) => e.stopPropagation()}>
                    {#each top as e (e.rank)}
                      <div class="top-row" style={featLabels ? "grid-template-columns: 22px 3fr 1fr 26px" : undefined}>
                        <span class="top-rank">{e.rank}</span>
                        <span title={featLabels?.[e.index]}>{featLabels ? featLabels[e.index] : e.mz.toFixed(3)}</span>
                        <span>{e.value.toExponential(2)}</span>
                        <span class="top-dir">{signed ? (e.value > 0 ? "↑A" : "↓B") : "·"}</span>
                      </div>
                    {:else}
                      <div class="combine-list-empty">brak m/z spełniających kryteria</div>
                    {/each}
                  </div>
                  <label class="field" onpointerdown={(e) => e.stopPropagation()}>
                    <span>Lista m/z ({top.length}) — do skopiowania</span>
                    <textarea class="mz-name-input mz-list-output" readonly rows="2">{listText}</textarea>
                  </label>
                  <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                          onclick={() => copyMzList(node, listText)}>
                    {mzListCopyStatus[node.id] ? "Skopiowano ✓" : "Kopiuj listę m/z"}
                  </button>
                {/if}
              {/if}
            {:else if node.type === "markery/peaks" || node.type === "markery/peak_filter"}
              {@render paramList(node, { ...NOISE_LABELS, ...YESNO_LABELS })}
              {#if node.type === "markery/peak_filter"}
                <label class="field" onpointerdown={(e) => e.stopPropagation()}>
                  <span>Wyklucz m/z (np. jony matrycy)</span>
                  <input class="mz-name-input" type="text" value={node.excludeMz ?? ""}
                         placeholder="555.2231; …"
                         onchange={(e) => setExcludeMz(node, (e.target as HTMLInputElement).value)} />
                </label>
              {:else}
                {@render runBlock(node, () => runPeaksNode(node))}
              {/if}
              {#if true}
                {@const out = evalNode(node.id)}
                {@const pk = out.ok && out.value.kind === "piki" ? (out.value as PikiValue) : null}
                <div class="mz-preview" style="height:180px">
                  {#if pk && pk.spectrum}
                    {@const traces = peaksTraces(pk)}
                    <SpectrumTracesPlot {traces} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomWidmoTraces = traces)} title="Powiększ">⤢</button>
                  {:else}
                    <div class="mz-preview-empty">{out.ok ? "" : out.error}</div>
                  {/if}
                </div>
                {#if pk && node.type === "markery/peak_filter"}
                  <span class="preview-result">{pk.label}</span>
                {/if}
                {#if pk}
                  {@const listText = formatMzListText(pk.peaks.map((p) => p.mz).sort((x, y) => x - y), mzListDecimals())}
                  <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                          onclick={() => copyMzList(node, listText)}>
                    {mzListCopyStatus[node.id] ? "Skopiowano ✓" : `Kopiuj listę m/z (${pk.peaks.length})`}
                  </button>
                {/if}
              {/if}
            {:else if node.type === "markery/matrix"}
              <label class="field">
                <span>Zestaw danych</span>
                <select class="ds-select" value={String(node.params.dataset ?? RAW_DATASET_ID)}
                        onpointerdown={(e) => e.stopPropagation()}
                        onchange={(e) => setNodeStringParam(node, "dataset", (e.target as HTMLSelectElement).value)}>
                  <option value={RAW_DATASET_ID}>Dane oryginalne (imzML — z rekalibracją)</option>
                  {#each datasets() as d (d.id)}
                    <option value={d.id}>{d.name} (biny — bez rekalibracji)</option>
                  {/each}
                </select>
              </label>
              {@render paramList(node, { ...WINDOW_LABELS, ...MATRIX_NORM_LABELS, ...YESNO_LABELS })}
              <span class="preview-result">ROI (opcjonalne — brak = całe tkanki):</span>
              {@render inputList(node, "roi", "całe tkanki")}
              {@render runBlock(node, () => runMatrixNode(node))}
              {#if node.matrixCache}
                {@const info = node.matrixCache.info}
                <div class="pls-stats" onpointerdown={(e) => e.stopPropagation()}>
                  <span><b>{info.nPixels}</b> pikseli × <b>{info.nPeaks}</b> pików ({info.seconds}s)</span>
                  {#each info.tissues as t (t.id)}
                    <span>{wsGet<Record<string, string>>("dane_tissueLabels", {})[t.id] || t.label}: {t.n} px{t.ppm_median !== null && node.params.recal !== "no" && String(node.params.dataset ?? RAW_DATASET_ID) === RAW_DATASET_ID ? ` · przesunięcie ${t.ppm_median} ppm` : ""}</span>
                  {/each}
                </div>
              {/if}
            {:else if node.type === "markery/spatial"}
              {@render paramList(node, {})}
              {@render runBlock(node, () => runSpatialNode(node))}
              {@render nodeRanking(node, ["moran", "gini", "coverage"])}
            {:else if node.type === "markery/contrast"}
              {@render paramList(node, {})}
              {@render inputList(node, "seg", "brak podłączonych segmentacji")}
              {@render runBlock(node, () => runContrastNode(node))}
              {#if node.rankingCache?.note}
                <span class="pls-bad contrast-note">{node.rankingCache.note}</span>
              {/if}
              {@render nodeRanking(node, ["eps2", "best_region", "log2fc_best"])}
            {:else if node.type === "markery/coloc"}
              {@render paramList(node, COLOC_MODE_LABELS)}
              {@render runBlock(node, () => runColocNode(node))}
              {@render nodeRanking(node, ["group", "r_rep"])}
            {:else if node.type === "markery/consistency"}
              {@render paramList(node, CONSISTENCY_LABELS)}
              {@render nodeRanking(node, ["min_pct", "spec"])}
            {:else if node.type === "markery/combine"}
              {@render paramList(node, {})}
              {@render nodeRanking(node, ["wej_a", "wej_b", "wej_c"])}
            {:else if node.type === "markery/top_map"}
              {@render paramList(node, {})}
              {#if true}
                {@const re = inputsFor(node, "in")[0]}
                {@const ro = re ? evalEdge(re) : null}
                {@const rv = ro?.ok && ro.value.kind === "ranking" ? ro.value : null}
                {@const me = inputsFor(node, "mat")[0]}
                {@const mo = me ? evalEdge(me) : null}
                {@const mv = mo?.ok && mo.value.kind === "macierz" ? mo.value : null}
                <label class="field">
                  <span>Tkanka</span>
                  <select class="ds-select" value={String(node.params.tissue ?? "")}
                          onpointerdown={(e) => e.stopPropagation()}
                          onchange={(e) => setNodeStringParam(node, "tissue", (e.target as HTMLSelectElement).value)}>
                    <option value="">(pierwsza)</option>
                    {#each mv?.info.tissues ?? [] as t (t.id)}
                      <option value={t.id}>{wsGet<Record<string, string>>("dane_tissueLabels", {})[t.id] || t.label}</option>
                    {/each}
                  </select>
                </label>
                {#if rv}
                  {@render rankingTable(rv.rows, ["fmp"], 50, (k) => setTopMapRank(node, k), Math.round(Number(node.params.rank ?? 1)))}
                {/if}
              {/if}
            {:else if node.type === "markery/table"}
              {@render paramList(node, {})}
              {#if true}
                {@const te = inputsFor(node, "in")[0]}
                {@const to = te ? evalEdge(te) : null}
                {@const tv = to?.ok && to.value.kind === "ranking" ? to.value : null}
                {#if tv}
                  {@const n = Math.round(Number(node.params.n ?? 25))}
                  {@const keys = [...new Set(tv.rows.slice(0, 5).flatMap((r) => Object.keys(r.metrics)))].filter((k) => k !== "rep").slice(0, 4)}
                  {@render rankingTable(tv.rows, [...keys, "fmp"], n)}
                  {@const listText = formatMzListText(tv.rows.slice(0, n).map((r) => r.mz).sort((x, y) => x - y), mzListDecimals())}
                  <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                          onclick={() => copyMzList(node, listText)}>
                    {mzListCopyStatus[node.id] ? "Skopiowano ✓" : `Kopiuj listę m/z (top ${Math.min(n, tv.rows.length)})`}
                  </button>
                  <button class="run-btn" onpointerdown={(e) => e.stopPropagation()}
                          onclick={() => copyRankingCsv(node, tv.rows)}>
                    {csvCopyStatus[node.id] ? "Skopiowano ✓" : `Kopiuj CSV (wszystkie ${tv.rows.length})`}
                  </button>
                  <span class="preview-result">{tv.label} · * = pik ma partnerów kolokalizacji · najedź na wiersz: kandydaci FMP-10</span>
                {:else}
                  <div class="mz-preview-empty">{to && !to.ok ? to.error : "podłącz ranking"}</div>
                {/if}
              {/if}
            {:else if node.type === "obraz/quality"}
              {#if true}
                {@const qe = inputsFor(node, "in")[0]}
                {@const qo = qe ? evalEdge(qe) : null}
                {@const qm = qo?.ok && qo.value.kind === "mapa" ? qo.value : null}
                {#if qm}
                  {@const q = qualityOf(qm)}
                  {@const hmax = Math.max(1, ...q.hist)}
                  <div class="q-card" onpointerdown={(e) => e.stopPropagation()}>
                    <span>Moran I</span><b>{fmtQ(q.moran)}</b>
                    <span>spatial chaos</span><b>{fmtQ(q.chaos, 4)}</b>
                    <span>Gini</span><b>{fmtQ(q.gini)}</b>
                    <span>CV (σ/μ)</span><b>{fmtQ(q.cv)}</b>
                    <span>% pikseli z sygnałem</span><b>{(q.fracSignal * 100).toFixed(1)}%</b>
                    <span>szum σ</span><b>{q.noise.toPrecision(3)}</b>
                    <span>SNR (P95−med)/σ</span><b>{fmtQ(q.snr, 1)}</b>
                    <span>mediana · P95 · maks.</span><b>{q.p50.toPrecision(2)} · {q.p95.toPrecision(2)} · {q.max.toPrecision(2)}</b>
                  </div>
                  <svg class="q-hist" viewBox="0 0 {q.hist.length} 40" preserveAspectRatio="none">
                    {#each q.hist as c, i (i)}
                      <rect x={i + 0.1} width="0.8" y={40 - (40 * c) / hmax} height={(40 * c) / hmax} />
                    {/each}
                  </svg>
                  <span class="preview-result">histogram {q.histLo.toPrecision(2)} … {q.histHi.toPrecision(2)} · {q.n} px</span>
                {:else}
                  <div class="mz-preview-empty">{qo && !qo.ok ? qo.error : "podłącz mapę"}</div>
                {/if}
              {/if}
            {:else if node.type === "obraz/export_png"}
              {@render paramList(node, OBRAZ_PARAM_LABELS)}
              {#if true}
                {@const xe = inputsFor(node, "in")[0]}
                {@const xo = xe ? evalEdge(xe) : null}
                {@const xm = xo?.ok && xo.value.kind === "mapa" ? xo.value : null}
                <button class="run-btn save-btn" onpointerdown={(e) => e.stopPropagation()}
                        disabled={!xm}
                        onclick={() => xm && exportMapPng(xm, Number(node.params.scale) || 8)}>
                  Zapisz PNG
                </button>
              {/if}
            {:else if node.type.startsWith("obraz/")}
              {@render paramList(node, OBRAZ_PARAM_LABELS)}
              {#if true}
                {@const oo = evalNode(node.id)}
                {@const info = oo.ok ? OBRAZ_INFO.get(oo.value) : undefined}
                {#if info?.text}
                  <span class="preview-result" class:pls-bad={!!info.bad}>{info.text}</span>
                {/if}
                {#if info?.objects}
                  {@const objs = info.objects as ObjectStats[]}
                  <div class="rank-table" style="max-height:130px" onpointerdown={(e) => e.stopPropagation()} onwheel={(e) => e.stopPropagation()}>
                    <div class="rank-row rank-head" style="grid-template-columns: 24px 1fr 1fr 1fr 1fr">
                      <span>#</span><span>pole</span><span>środek x,y</span><span>średnia</span><span>maks.</span>
                    </div>
                    {#each objs as o, i (o.label)}
                      <div class="rank-row" style="grid-template-columns: 24px 1fr 1fr 1fr 1fr">
                        <span class="top-rank">{i + 1}</span><span>{o.area}</span><span>{o.cx.toFixed(0)},{o.cy.toFixed(0)}</span>
                        <span>{info.withIntensity ? o.mean.toPrecision(3) : "–"}</span><span>{info.withIntensity ? o.max.toPrecision(3) : "–"}</span>
                      </div>
                    {:else}
                      <div class="combine-list-empty">brak obiektów spełniających kryteria</div>
                    {/each}
                  </div>
                  <span class="preview-result">{objs.length} z {info.total} obiektów</span>
                {/if}
              {/if}
            {:else if node.type === "widmo/save_spectrum"}
              <label class="field" onpointerdown={(e) => e.stopPropagation()}>
                <span>Nazwa nowego widma</span>
                <input class="mz-name-input" type="text" placeholder="nazwa…"
                       value={node.saveName ?? ""}
                       oninput={(e) => setSaveName(node, (e.target as HTMLInputElement).value)} />
              </label>
              <button class="run-btn save-btn" onpointerdown={(e) => e.stopPropagation()}
                      disabled={savingNodeId === node.id}
                      onclick={() => saveSpectrumNode(node)}>
                {savingNodeId === node.id ? "Zapisywanie…" : "Zapisz jako nowe widmo"}
              </button>
              {#if saveStatus[node.id]}
                <span class="preview-result">{saveStatus[node.id]}</span>
              {/if}
            {/if}

            <!-- Podgląd na żywo — {#if true} to jedyny sposób, by {@const} mógł tu
                 być użyty (musi być bezpośrednim dzieckiem konstrukcji blokowej). -->
            {#if true}
              {@const outcome = evalNode(node.id)}
              {@const kind = outputKind(node)}
              {#if kind === "mapa" || kind === "segmentacja" || kind === "segment" || kind === "widmo" || kind === "zestaw"}
                <div class="mz-preview" style="height:{previewHeight(node)}px">
                  {#if outcome.ok && outcome.value.kind === "mapa"}
                    {@const mapVal = outcome.value}
                    <IonCanvas tissue={resultTissue(mapVal)} dispMin={0} dispMax={1} invertColors={false} showColorbar={false} showVmax={false} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomTissue = resultTissue(mapVal))} title="Powiększ">⤢</button>
                  {:else if outcome.ok && outcome.value.kind === "segmentacja"}
                    <SegLabelCanvas labels={outcome.value.labels} legend={outcome.value.legend} />
                  {:else if outcome.ok && outcome.value.kind === "segment"}
                    <SegmentMaskCanvas data={outcome.value.data} mask={outcome.value.mask} />
                  {:else if outcome.ok && outcome.value.kind === "widmo"}
                    {@const wTraces = widmoTraces(outcome.value)}
                    <SpectrumTracesPlot traces={wTraces} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomWidmoTraces = wTraces)} title="Powiększ">⤢</button>
                  {:else if outcome.ok && outcome.value.kind === "zestaw"}
                    {@const zTraces = zestawTraces(outcome.value)}
                    <SpectrumTracesPlot traces={zTraces} compact />
                    <button class="mz-zoom-btn" onpointerdown={(e) => e.stopPropagation()}
                            onclick={() => (zoomWidmoTraces = zTraces)} title="Powiększ">⤢</button>
                  {:else if !outcome.ok}
                    <div class="mz-preview-empty">{outcome.error}</div>
                  {/if}
                </div>
              {:else if !outcome.ok && !PREVIEW_ONLY_TYPES.has(node.type)}
                <div class="node-status">{outcome.error}</div>
              {/if}
            {/if}
          </div>

          {#each def.inputs as socket, i (socket.id)}
            <div class="port" title={socket.label}
                 style="left:-6px; top:{9 + i * ROW_H}px; background:{PORT_KIND_COLORS[socket.kind]};"
                 onpointerdown={(e) => onPortPointerDown(e, node, "in", socket)}
                 onpointerup={onPortPointerUp}></div>
          {/each}
          {#each def.outputs as socket, i (socket.id)}
            <div class="port" title={socket.label}
                 style="right:-6px; top:{9 + i * ROW_H}px; background:{PORT_KIND_COLORS[socket.kind]};"
                 onpointerdown={(e) => onPortPointerDown(e, node, "out", socket)}
                 onpointerup={onPortPointerUp}></div>
          {/each}
        </div>
      {/if}
    {/each}

    <!-- Notatki tekstowe (pkt 8) -->
    {#each graph.notes as note (note.id)}
      <div class="gnote" class:selected={selectedNoteIds.has(note.id)}
           style="left:{note.x}px; top:{note.y}px;">
        <div class="gnote-handle"
             onpointerdown={(e) => onNoteHeaderPointerDown(e, note)}
             onpointerup={onNodeHeaderPointerUp}>⠿</div>
        <textarea
          class="gnote-text"
          style="width:{note.width}px; height:{note.height}px; color:{note.color}; font-size:{note.fontSize}px; font-weight:{note.bold ? 700 : 400};"
          placeholder="Notatka…"
          value={note.text}
          onpointerdown={(e) => e.stopPropagation()}
          oninput={(e) => setNoteText(note, (e.target as HTMLTextAreaElement).value)}
          use:observeNoteResize={note.id}
        ></textarea>
      </div>
    {/each}
  </div>

  {#if marqueeActive}
    {@const mx = Math.min(marqueeStartScreen.x, marqueeCurScreen.x)}
    {@const my = Math.min(marqueeStartScreen.y, marqueeCurScreen.y)}
    {@const mw = Math.abs(marqueeCurScreen.x - marqueeStartScreen.x)}
    {@const mh = Math.abs(marqueeCurScreen.y - marqueeStartScreen.y)}
    <div class="marquee" style="left:{mx}px; top:{my}px; width:{mw}px; height:{mh}px;"></div>
  {/if}

  {#if paletteOpen}
    <div bind:this={paletteEl} class="ctx-menu palette" style="left:{paletteRenderPos.x}px; top:{paletteRenderPos.y}px; max-height:{paletteMaxHeight}px;"
         onpointerdown={(e) => e.stopPropagation()}
         onwheel={(e) => e.stopPropagation()}>
      {#if pendingConn}
        <div class="ctx-conn-hint">
          Podłącz {pendingConn.direction === "out" ? "wejście" : "wyjście"} — {PORT_KIND_LABELS[pendingConn.kind]}
        </div>
      {/if}
      <input class="ctx-filter" type="text" placeholder="Szukaj node'a…" bind:value={paletteFilter} autofocus />
      <div class="ctx-list">
        {#if filteredTypes.length === 0}
          <div class="ctx-empty">{pendingConn ? "brak pasujących node'ów" : "brak wyników"}</div>
        {:else if paletteHasFilter}
          {#each filteredTypes as t (t.id)}
            <button class="ctx-item" onclick={() => addNode(t.id)}
                    onpointerenter={(e) => onCtxItemEnter(e, t)} onpointerleave={onCtxItemLeave}>
              <span class="ctx-item-label">{t.label} <span class="ctx-item-domain">· {DOMAIN_LABELS[t.domain]}</span></span>
            </button>
          {/each}
        {:else}
          {#each DOMAIN_ORDER as dom (dom)}
            {@const domItems = filteredTypes.filter((t) => t.domain === dom)}
            {#if domItems.length > 0}
              <div class="ctx-domain">{DOMAIN_LABELS[dom]}</div>
              {#each STAGE_ORDER as st (st)}
                {@const items = domItems.filter((t) => t.stage === st)}
                {#if items.length > 0}
                  <div class="ctx-cat">{STAGE_LABELS[st]}</div>
                  {#each items as t (t.id)}
                    <button class="ctx-item" onclick={() => addNode(t.id)}
                            onpointerenter={(e) => onCtxItemEnter(e, t)} onpointerleave={onCtxItemLeave}>
                      <span class="ctx-item-label">{t.label}</span>
                    </button>
                  {/each}
                {/if}
              {/each}
            {/if}
          {/each}
        {/if}
      </div>
    </div>
  {/if}

  {#if nodeMenuOpen}
    <div bind:this={nodeMenuEl} class="ctx-menu node-menu" style="left:{nodeMenuRenderPos.x}px; top:{nodeMenuRenderPos.y}px;"
         onpointerdown={(e) => e.stopPropagation()}>
      <button class="ctx-item danger" onclick={requestDeleteNode}>
        {nodeMenuTarget && selectedNodeIds.has(nodeMenuTarget) && selectedNodeIds.size > 1
          ? `Usuń zaznaczone (${selectedNodeIds.size})`
          : "Usuń"}
      </button>
    </div>
  {/if}
</div>

<aside class="ng-sidebar" class:collapsed={!sidebarOpen}>
  <div class="ng-sidebar-inner">
    <div class="ng-graph-switcher">
      <select class="ng-graph-select" value={activeGraphId}
              onchange={(e) => switchGraph((e.target as HTMLSelectElement).value)}
              title="Przełącz graf">
        {#each nodeGraphs() as g (g.id)}
          <option value={g.id}>{g.name}</option>
        {/each}
      </select>
      <button class="ng-graph-new" onclick={newGraph} title="Nowy graf">+</button>
    </div>
    <button class="ng-add-text" onclick={addTextNote}>+ Tekst</button>
    <div class="ng-sidebar-title">Node'y</div>
    <div class="ng-sidebar-list">
      {#each groupedNodeTypes as g (g.domain)}
        <div class="ctx-domain">{g.label}</div>
        {#each g.stages as s (s.label)}
          <div class="ctx-cat">{s.label}</div>
          {#each s.items as t (t.id)}
            <div class="ng-sidebar-item" class:dragging={paletteDrag?.typeId === t.id}
                 onpointerdown={(e) => onSidebarItemPointerDown(e, t)}
                 title={nodeDescription(t)}>
              <span class="ng-item-dot" style="background:{nodeTypeDotBackground(t)}"></span>
              <span class="ng-item-label">{t.label}</span>
            </div>
          {/each}
        {/each}
      {/each}
    </div>
  </div>
</aside>

<button class="ng-sidebar-toggle" style="right:{sidebarOpen ? SIDEBAR_WIDTH + 8 : 0}px"
        onclick={() => (sidebarOpen = !sidebarOpen)}
        title={sidebarOpen ? "Zwiń panel node'ów" : "Rozwiń panel node'ów"}>
  <span class="ng-toggle-arrow">{sidebarOpen ? "›" : "‹"}</span>
</button>

{#if paletteDrag}
  <div class="palette-drag-ghost" style="left:{paletteDrag.x}px; top:{paletteDrag.y}px;">{paletteDrag.label}</div>
{/if}

{#if insertGhostPos && pendingGraphInsert()}
  <div class="palette-drag-ghost" style="left:{insertGhostPos.x}px; top:{insertGhostPos.y}px;">
    ↓ {pendingGraphInsert()?.label} — kliknij, aby wstawić (Esc anuluje)
  </div>
{/if}

{#if hoveredTip}
  <div class="ctx-item-tip" style="left:{hoveredTip.x}px; top:{hoveredTip.y}px; width:{TIP_WIDTH}px;">{hoveredTip.text}</div>
{/if}
</div>

<ConfirmModal
  open={confirmDeleteOpen}
  title={deleteIds.length > 1 ? `Usuń ${deleteIds.length} node'y` : "Usuń node"}
  message={deleteMessage}
  confirmLabel="Usuń"
  danger
  onconfirm={confirmDeleteNode}
  oncancel={cancelDeleteNode}
/>

{#if zoomTissue}
  <PixelMapZoomModal tissue={zoomTissue} dispMin={0} dispMax={1} invertColors={false} onclose={() => (zoomTissue = null)} />
{/if}

{#if zoomWidmoTraces}
  <SpectrumZoomModal traces={zoomWidmoTraces} onclose={() => (zoomWidmoTraces = null)} />
{/if}

{#if plsDiagNode?.plsCache}
  <PlsDiagnostics result={plsDiagNode.plsCache.result} onclose={() => (plsDiagNodeId = null)} />
{/if}

<style>
  .ng-layout {
    display: flex;
    flex-direction: row;
    width: 100%;
    height: 100%;
    min-height: 0;
    position: relative;
  }

  .nodegraph-canvas {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 100%;
    overflow: hidden;
    background-color: #1a1a1a;
    border-radius: 10px;
    border: 1px solid rgba(255,255,255,0.07);
    cursor: default;
    touch-action: none;
  }

  .nodegraph-content {
    position: absolute;
    left: 0; top: 0;
    transform-origin: 0 0;
  }
  /* Tylko w trakcie pan/zoom (patrz viewMoving) — stała warstwa GPU, przesuwana
     bez repaintu treści; na stałe dałoby rozmyty tekst po zoomie. */
  .nodegraph-content.moving { will-change: transform; }

  .edges-layer {
    position: absolute;
    left: 0; top: 0;
    width: 1px; height: 1px;
    overflow: visible;
    pointer-events: none;
  }
  .edges-layer path { pointer-events: none; }

  .marquee {
    position: absolute;
    background: rgba(255,201,81,0.1);
    border: 1px solid rgba(255,201,81,0.5);
    border-radius: 2px;
    pointer-events: none;
    z-index: 6;
  }

  .gnote {
    /* ŚWIADOMIE bez ustawionej szerokości/wysokości na tym wrapperze — to
       <textarea> w środku (poniżej) niesie faktyczny rozmiar i ma natywny
       uchwyt `resize:both`. Gdyby ten div miał sztywne width/height (jak
       poprzednio) i textarea było `flex:1` w jego wnętrzu, przeciąganie
       uchwytu w pionie nie mogło przebić fixed-height rodzica — stąd nie dało
       się zrobić wyższego tekstu. Wrapper po prostu "oblepia" textarea. */
    position: absolute;
    display: inline-flex;
    flex-direction: column;
    background: rgba(255,255,255,0.03);
    border: 1px dashed rgba(255,255,255,0.15);
    border-radius: 6px;
    z-index: 1;
  }
  .gnote.selected { border-color: rgba(255,201,81,0.6); border-style: solid; }
  .gnote-handle {
    flex-shrink: 0;
    height: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.6rem;
    color: rgba(255,255,255,0.25);
    cursor: grab;
  }
  .gnote-handle:active { cursor: grabbing; }
  .gnote-text {
    display: block;
    box-sizing: border-box;
    background: transparent;
    border: none;
    outline: none;
    resize: both;
    padding: 4px 8px 8px;
    font-family: inherit;
    line-height: 1.35;
  }
  .gnote-text::placeholder { color: rgba(255,255,255,0.25); }

  .ng-add-text {
    width: 100%;
    margin-bottom: 12px;
    padding: 6px 0;
    background: rgba(255,255,255,0.05);
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 7px;
    color: rgba(255,255,255,0.6);
    font-size: 0.68rem;
    font-weight: 600;
    cursor: pointer;
    font-family: inherit;
  }
  .ng-add-text:hover { border-color: rgba(255,201,81,0.3); color: #ffc951; }

  .mnode {
    position: absolute;
    background: #222;
    border: 1px solid rgba(255,255,255,0.09);
    border-radius: 10px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.35);
    user-select: none;
    /* Zmiana wewnątrz jednego node'a (suwak, podgląd) nie wymusza przeliczenia
       layoutu pozostałych. Bez `paint` — porty wystają poza krawędź karty. */
    contain: layout style;
    /* z-index (nawet stałe 1, nie tylko "auto") tworzy WŁASNY kontekst
       stackowania dla tego node'a — dzięki temu kropka portu (.port,
       z-index:5) stackuje się tylko WEWNĄTRZ swojego node'a (ponad jego
       body/nagłówkiem), a nie ponad INNYMI node'ami, które akurat go
       przykrywają. Bez tego z-index:5 na porcie "przebijał" globalnie
       stackowanie wszystkich node'ów, bo .mnode samo w sobie (position
       bez z-index) nie miało własnego kontekstu. */
    z-index: 1;
  }
  .mnode.selected {
    border-color: rgba(255,201,81,0.6);
    box-shadow: 0 0 0 2px rgba(255,201,81,0.3), 0 4px 16px rgba(0,0,0,0.35);
  }

  .mnode-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    height: 30px;
    box-sizing: border-box;
    border-bottom: 1px solid rgba(255,255,255,0.07);
    cursor: grab;
    border-radius: 10px 10px 0 0;
  }
  .mnode-header:active { cursor: grabbing; }

  .mnode-title {
    font-size: 0.68rem;
    font-weight: 700;
    color: #f0f0f0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .node-info {
    position: relative;
    flex-shrink: 0;
    display: inline-flex;
  }
  .node-info-icon {
    width: 14px; height: 14px;
    border-radius: 50%;
    background: rgba(255,255,255,0.12);
    color: rgba(255,255,255,0.6);
    font-size: 0.6rem;
    font-style: italic;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .node-info-tip {
    display: none;
    position: absolute;
    right: 0;
    top: 18px;
    width: 180px;
    background: #1a1a1a;
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 0.65rem;
    line-height: 1.4;
    color: rgba(255,255,255,0.7);
    z-index: 50;
    box-shadow: 0 8px 24px rgba(0,0,0,0.5);
  }
  .node-info:hover .node-info-tip,
  .node-info:focus .node-info-tip { display: block; }

  .mnode-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 0.68rem;
    color: rgba(255,255,255,0.6);
  }

  .field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  /* Jednolity styl pola liczbowego przy suwaku — 1:1 z .param-value-input
     w PreNodesEditor.svelte (ten sam wzorzec co node "Wykrywanie pików"). */
  .param-value-input {
    width: 44px;
    flex-shrink: 0;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 4px;
    color: #e0e0e0;
    font-size: 0.66rem;
    font-family: inherit;
    padding: 2px 5px;
    text-align: left;
    transition: background 0.12s, border-color 0.12s;
    box-sizing: border-box;
  }
  .param-value-input:hover { background: rgba(255,255,255,0.05); border-color: rgba(255,255,255,0.12); }
  .param-value-input:focus { background: rgba(255,255,255,0.05); border-color: rgba(255,201,81,0.4); outline: none; }

  /* Jednolity styl suwaka — 1:1 z input[type="range"] w PreNodesEditor.svelte
     / BoardSidebar.svelte (tam ten sam komentarz: "same styling"). */
  input[type="range"] {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 16px;
    background: transparent;
    outline: none;
    border: none;
    padding: 0;
    margin: 0;
    cursor: pointer;
  }
  input[type="range"]::-webkit-slider-runnable-track {
    background: rgba(255,255,255,0.1);
    border-radius: 3px;
    height: 6px;
  }
  input[type="range"]::-moz-range-track {
    background: rgba(255,255,255,0.1);
    border-radius: 3px;
    height: 6px;
  }
  input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 16px; height: 16px;
    border-radius: 50%;
    background: #ffc951;
    border: 2px solid #1a1a1a;
    box-shadow: 0 1px 6px rgba(0,0,0,0.5);
    cursor: pointer;
    margin-top: -5px;
    transition: transform 0.1s, box-shadow 0.1s;
  }
  input[type="range"]::-webkit-slider-thumb:hover {
    transform: scale(1.15);
    box-shadow: 0 0 0 4px rgba(255,201,81,0.2);
  }
  input[type="range"]::-moz-range-thumb {
    width: 16px; height: 16px;
    border-radius: 50%;
    background: #ffc951;
    border: 2px solid #1a1a1a;
    cursor: pointer;
  }

  /* Jednolity styl dropdownów — 1:1 ze .ds-select w Sidebar.svelte (m/z). */
  .ds-select {
    width: 100%;
    appearance: none; -webkit-appearance: none; -moz-appearance: none;
    background: #1a1a1a
      url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%23ffc951' stroke-width='1.4' fill='none' stroke-linecap='round' stroke-linejoin='round'/></svg>")
      no-repeat right 8px center;
    background-size: 9px 6px;
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 6px;
    color: #e0e0e0;
    font-size: 0.72rem;
    padding: 4px 22px 4px 8px;
    font-family: inherit;
    cursor: pointer;
    outline: none;
    box-sizing: border-box;
    transition: border-color 0.15s, color 0.15s;
  }
  .ds-select:hover  { border-color: rgba(255,201,81,0.3); color: #ffc951; }
  /* Pole wpisywania liczby (m/z, tolerancja) — ten sam wygląd co .ds-select, ale bez strzałki dropdownu. */
  .num-input {
    width: 100%;
    background: #1a1a1a;
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 6px;
    color: #e0e0e0;
    font-size: 0.72rem;
    padding: 4px 8px;
    font-family: inherit;
    outline: none;
    box-sizing: border-box;
    transition: border-color 0.15s;
    -moz-appearance: textfield; appearance: textfield;
  }
  .num-input::-webkit-outer-spin-button,
  .num-input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .num-input:hover, .num-input:focus { border-color: rgba(255,201,81,0.3); }
  .ds-select option { background: #1a1a1a; color: #e0e0e0; }

  .mz-expand-toggle {
    align-self: flex-start;
    background: none;
    border: none;
    color: rgba(255,255,255,0.4);
    font-size: 0.62rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    padding: 0;
    cursor: pointer;
    font-family: inherit;
    transition: color 0.15s;
  }
  .mz-expand-toggle:hover { color: #ffc951; }

  .mz-details {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    background: rgba(255,255,255,0.03);
    border: 1px solid rgba(255,255,255,0.07);
    border-radius: 8px;
  }
  .mz-details-name-input {
    display: block;
    width: 100%;
    box-sizing: border-box;
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    color: #ffc951;
    text-transform: uppercase;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 2px 4px;
    margin: -2px -4px 0;
    font-family: inherit;
    outline: none;
    transition: border-color 0.15s, background 0.15s;
  }
  .mz-details-name-input:hover, .mz-details-name-input:focus {
    border-color: rgba(255,201,81,0.3);
    background: rgba(255,255,255,0.03);
  }

  .saved-meta-row { display: flex; gap: 6px; }
  .mode-tag {
    font-size: 0.58rem;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    padding: 2px 7px;
    border-radius: 5px;
    color: #ffc951;
    background: rgba(255,201,81,0.12);
  }
  .saved-sources { display: flex; flex-wrap: wrap; gap: 5px; }
  .source-tag {
    font-size: 0.58rem;
    color: rgba(255,255,255,0.45);
    background: rgba(255,255,255,0.04);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 5px;
    padding: 3px 6px;
  }

  .combine-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 120px;
    overflow-y: auto;
  }
  .combine-list-empty {
    font-size: 0.62rem;
    color: rgba(255,255,255,0.3);
    padding: 4px 2px;
  }
  .combine-list-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    background: rgba(255,255,255,0.04);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 6px;
    padding: 4px 6px;
  }
  .combine-list-label {
    flex: 1;
    min-width: 0;
    font-size: 0.62rem;
    color: rgba(255,255,255,0.7);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .combine-remove {
    flex-shrink: 0;
    background: none; border: none; color: rgba(255,255,255,0.3);
    cursor: pointer; font-size: 0.85rem; padding: 0 2px; line-height: 1;
    font-family: inherit; transition: color 0.15s;
  }
  .combine-remove:hover { color: #ff6b6b; }

  .seg-layer-item { cursor: default; transition: border-color 0.1s, opacity 0.15s; }
  .seg-layer-item.seg-layer-dragging { opacity: 0.45; }
  .seg-layer-item.seg-layer-dropzone { border-color: #ffc951; }
  .seg-layer-item.seg-layer-hidden { opacity: 0.45; }
  .seg-layer-item.seg-layer-hidden .seg-swatch { opacity: 0.3; }
  .seg-drag-handle {
    flex-shrink: 0;
    cursor: grab;
    color: rgba(255,255,255,0.3);
    font-size: 0.75rem;
    line-height: 1;
    touch-action: none;
    user-select: none;
  }
  .seg-drag-handle:hover { color: rgba(255,255,255,0.6); }
  .seg-visibility-toggle {
    flex-shrink: 0;
    background: none; border: none; cursor: pointer;
    font-size: 0.6rem; line-height: 1; padding: 0 2px;
    color: #ffc951;
    font-family: inherit;
  }
  .seg-visibility-toggle.seg-visibility-off { color: rgba(255,255,255,0.25); }

  .seg-checklist {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 160px;
    overflow-y: auto;
  }
  .seg-check-item {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.65rem;
    color: rgba(255,255,255,0.75);
    cursor: pointer;
  }
  .seg-swatch {
    width: 9px; height: 9px;
    border-radius: 2px;
    display: inline-block;
    flex-shrink: 0;
  }
  /* Jednolity styl checkboxów — 1:1 ze .cb-input w Sidebar.svelte (m/z),
     tylko mniejszy (13px), żeby zmieścił się w wąskiej karcie node'a. */
  .cb-input {
    appearance: none; width: 13px; height: 13px; flex-shrink: 0;
    border: 1.5px solid rgba(255,255,255,0.2); border-radius: 3px;
    background: #1a1a1a; cursor: pointer; position: relative;
    transition: border-color 0.15s, background 0.15s;
  }
  .cb-input:checked { background: #ffc951; border-color: #ffc951; }
  .cb-input:checked::after {
    content: ""; position: absolute;
    left: 50%; top: 50%;
    width: 3px; height: 6px;
    border-right: 1.5px solid #1a1a1a; border-bottom: 1.5px solid #1a1a1a;
    transform: translate(-50%, -62%) rotate(45deg);
  }
  .cb-input:hover { border-color: rgba(255,201,81,0.5); }
  .cb-label { font-size: 0.65rem; color: rgba(255,255,255,0.75); }

  .mz-name-input {
    width: 100%;
    background: rgba(255,255,255,0.05);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 5px;
    color: #e0e0e0;
    font-size: 0.65rem;
    font-family: inherit;
    padding: 4px 6px;
    box-sizing: border-box;
    outline: none;
  }
  .mz-name-input:focus { border-color: rgba(255,201,81,0.4); }
  .mz-list-output {
    resize: none;
    font-family: "SF Mono", Menlo, monospace;
    line-height: 1.4;
    cursor: text;
  }

  .run-btn {
    width: 100%;
    background: rgba(255,201,81,0.12);
    border: 1px solid rgba(255,201,81,0.4);
    border-radius: 6px;
    color: #ffc951;
    font-size: 0.68rem;
    font-weight: 700;
    padding: 6px 8px;
    cursor: pointer;
    font-family: inherit;
  }
  .run-btn:hover:not(:disabled) { background: rgba(255,201,81,0.2); }
  .run-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .save-btn {
    background: rgba(126,200,227,0.12);
    border-color: rgba(126,200,227,0.4);
    color: #7ec8e3;
  }
  .save-btn:hover:not(:disabled) { background: rgba(126,200,227,0.2); }

  .pls-stats {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 0.62rem;
    color: rgba(255,255,255,0.6);
    line-height: 1.35;
  }
  .pls-stats b { color: #ffc951; font-weight: 600; }
  .pls-stats .pls-bad, .pls-stats b.pls-bad { color: #ff8a65; }
  .top-table {
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: 130px;
    overflow-y: auto;
    font-size: 0.62rem;
    font-family: "JetBrains Mono", monospace;
    color: rgba(255,255,255,0.75);
    background: rgba(255,255,255,0.03);
    border-radius: 4px;
    padding: 3px 5px;
  }
  .top-row { display: grid; grid-template-columns: 22px 1fr 1fr 26px; gap: 4px; }
  .top-row > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lcms-groups { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 4px; min-height: 22px; align-items: center; }
  .lcms-group-btn {
    background: rgba(77,182,172,0.12); border: 1px solid rgba(77,182,172,0.4); border-radius: 10px;
    color: #8fd8cf; font-family: inherit; font-size: 0.62rem; padding: 1px 8px; cursor: pointer;
  }
  .lcms-off { opacity: 0.35; }

  .rank-table {
    display: flex;
    flex-direction: column;
    gap: 1px;
    overflow-y: auto;
    font-size: 0.6rem;
    font-family: "JetBrains Mono", monospace;
    color: rgba(255,255,255,0.75);
    background: rgba(255,255,255,0.03);
    border-radius: 4px;
    padding: 3px 5px;
  }
  .rank-row { display: grid; gap: 4px; white-space: nowrap; }
  .rank-row > span { overflow: hidden; text-overflow: ellipsis; }
  .rank-head { color: rgba(255,255,255,0.4); position: sticky; top: 0; background: #262626; }
  .rank-pick { cursor: pointer; }
  .rank-pick:hover { background: rgba(255,255,255,0.06); }
  .rank-sel { background: rgba(240,98,146,0.18); }
  .contrast-note { font-size: 0.6rem; line-height: 1.3; }

  .q-card {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 2px 8px;
    font-size: 0.62rem;
    color: rgba(255,255,255,0.6);
    background: rgba(255,255,255,0.03);
    border-radius: 4px;
    padding: 5px 7px;
  }
  .q-card b { color: rgba(255,255,255,0.9); font-family: "JetBrains Mono", monospace; font-weight: 500; text-align: right; }
  .q-hist { width: 100%; height: 44px; display: block; }
  .q-hist rect { fill: #f2994a; opacity: 0.8; }
  .top-rank { color: rgba(255,255,255,0.4); }
  .top-dir { color: #4db6ac; text-align: right; }

  .preview-result {
    font-size: 0.6rem;
    color: rgba(255,255,255,0.45);
    line-height: 1.3;
  }

  .node-status {
    font-size: 0.62rem;
    color: rgba(255,107,107,0.85);
    line-height: 1.4;
    padding: 2px 0;
  }

  .mz-preview {
    position: relative;
    height: 130px;
    border-radius: 8px;
    overflow: hidden;
    background: #1a1a1a;
  }
  .mz-preview :global(.card) { height: 100%; }
  .mz-preview-empty {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 8px;
    font-size: 0.62rem;
    line-height: 1.4;
    color: rgba(255,255,255,0.3);
  }
  .mz-zoom-btn {
    position: absolute;
    top: 4px; right: 4px;
    background: rgba(0,0,0,0.5);
    border: 1px solid rgba(255,255,255,0.15);
    border-radius: 6px;
    color: #f0f0f0;
    font-size: 0.7rem;
    line-height: 1;
    padding: 3px 5px;
    cursor: pointer;
    font-family: inherit;
    transition: border-color 0.15s, background 0.15s;
  }
  .mz-zoom-btn:hover { border-color: rgba(255,201,81,0.5); background: rgba(255,201,81,0.15); }

  .port {
    position: absolute;
    width: 12px; height: 12px;
    border-radius: 50%;
    border: 2px solid #1a1a1a;
    cursor: crosshair;
    z-index: 5;
  }

  .ctx-menu {
    position: absolute;
    background: #262626;
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 8px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.5);
    z-index: 100;
    overflow: hidden;
  }

  /* Stała, wąska szerokość — nie "na full width": bez opisów w treści (patrz
     .ctx-item-tip niżej) menu nie musi być szerokie, żeby zmieścić tekst. */
  .ctx-menu.palette {
    display: flex;
    flex-direction: column;
    width: 200px;
  }

  .ctx-conn-hint {
    flex-shrink: 0;
    padding: 6px 10px;
    font-size: 0.62rem;
    font-weight: 600;
    color: #ffc951;
    background: rgba(255,201,81,0.08);
    border-bottom: 1px solid rgba(255,255,255,0.08);
  }

  .ctx-filter {
    flex-shrink: 0;
    width: 100%;
    box-sizing: border-box;
    background: #1a1a1a;
    border: none;
    border-bottom: 1px solid rgba(255,255,255,0.08);
    color: #e0e0e0;
    font-size: 0.72rem;
    padding: 7px 10px;
    font-family: inherit;
    outline: none;
  }

  .ctx-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }

  .ctx-item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    width: 100%;
    box-sizing: border-box;
    background: transparent;
    border: none;
    text-align: left;
    padding: 7px 10px;
    cursor: pointer;
    font-family: inherit;
  }
  .ctx-domain {
    padding: 8px 10px 4px;
    margin-top: 6px;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #f0f0f0;
    background: rgba(255,255,255,0.05);
    border-top: 1px solid rgba(255,255,255,0.1);
  }
  .ctx-domain:first-child { margin-top: 0; border-top: none; }
  .ctx-cat {
    padding: 5px 10px 4px;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #ffc951;
    background: rgba(255,201,81,0.05);
  }
  .ctx-item:hover { background: rgba(255,255,255,0.06); }
  .ctx-item-label { font-size: 0.72rem; color: #e0e0e0; }
  .ctx-item-domain { font-size: 0.6rem; color: rgba(255,255,255,0.35); font-weight: 400; }
  .ctx-item.danger { color: #ff6b6b; font-size: 0.72rem; }

  .ctx-empty {
    padding: 10px;
    font-size: 0.68rem;
    color: rgba(255,255,255,0.35);
  }

  /* Opis typu węzła jako chmurka obok, dopiero po chwili najechania — patrz
     onCtxItemEnter/TIP_DELAY_MS. position:fixed, żeby nie ucinało jej
     przewijane/przycięte menu. */
  .ctx-item-tip {
    position: fixed;
    background: #1a1a1a;
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 0.65rem;
    line-height: 1.4;
    color: rgba(255,255,255,0.75);
    z-index: 200;
    box-shadow: 0 8px 24px rgba(0,0,0,0.5);
    pointer-events: none;
  }

  /* ── Prawy panel node'ów ──────────────────────────────────────────── */
  .ng-sidebar {
    width: 220px;
    flex-shrink: 0;
    overflow: hidden;
    margin-left: 8px;
    transition: width 0.25s cubic-bezier(0.4,0,0.2,1), margin-left 0.25s cubic-bezier(0.4,0,0.2,1);
  }
  .ng-sidebar.collapsed { width: 0; margin-left: 0; }

  .ng-sidebar-inner {
    width: 220px;
    height: 100%;
    box-sizing: border-box;
    background: #222;
    border: 1px solid rgba(255,255,255,0.09);
    border-radius: 10px;
    display: flex;
    flex-direction: column;
    padding: 12px 10px;
    overflow-y: auto;
  }

  .ng-graph-switcher {
    display: flex;
    gap: 6px;
    margin-bottom: 12px;
  }
  .ng-graph-select {
    flex: 1;
    min-width: 0;
    background: #1a1a1a;
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 7px;
    color: #e0e0e0;
    font-size: 0.7rem;
    padding: 5px 6px;
    font-family: inherit;
    outline: none;
  }
  .ng-graph-select:hover { border-color: rgba(255,201,81,0.3); color: #ffc951; }
  .ng-graph-select option { background: #1a1a1a; color: #e0e0e0; }
  .ng-graph-new {
    flex-shrink: 0;
    width: 26px;
    background: rgba(255,201,81,0.12);
    border: 1px solid rgba(255,201,81,0.3);
    border-radius: 7px;
    color: #ffc951;
    font-size: 0.85rem;
    font-weight: 700;
    cursor: pointer;
    font-family: inherit;
  }
  .ng-graph-new:hover { background: rgba(255,201,81,0.22); }

  .ng-sidebar-title {
    font-size: 0.66rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: rgba(255,255,255,0.38);
    margin-bottom: 8px;
    padding: 0 2px;
  }

  .ng-sidebar-list { display: flex; flex-direction: column; }

  .ng-sidebar-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 6px;
    cursor: grab;
    font-size: 0.68rem;
    color: rgba(255,255,255,0.75);
    border: 1px solid transparent;
    transition: background 0.15s, border-color 0.15s;
  }
  .ng-sidebar-item:hover { background: rgba(255,255,255,0.06); border-color: rgba(255,255,255,0.1); }
  .ng-sidebar-item:active,
  .ng-sidebar-item.dragging { cursor: grabbing; background: rgba(255,201,81,0.1); border-color: rgba(255,201,81,0.3); }

  .ng-item-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
  .ng-item-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .palette-drag-ghost {
    position: fixed;
    transform: translate(-50%, -50%);
    pointer-events: none;
    z-index: 1000;
    background: #262626;
    border: 1px solid rgba(255,201,81,0.4);
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 0.7rem;
    font-weight: 600;
    color: #ffc951;
    box-shadow: 0 8px 24px rgba(0,0,0,0.5);
    white-space: nowrap;
  }

  .ng-sidebar-toggle {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    transition: right 0.25s cubic-bezier(0.4,0,0.2,1);
    width: 18px;
    height: 44px;
    background: #262626;
    border: 1px solid rgba(255,255,255,0.1);
    border-right: none;
    border-radius: 8px 0 0 8px;
    color: rgba(255,255,255,0.4);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10;
    font-family: inherit;
  }
  .ng-sidebar-toggle:hover { color: #ffc951; border-color: rgba(255,201,81,0.3); }
  .ng-toggle-arrow { font-size: 0.85rem; line-height: 1; }
</style>
