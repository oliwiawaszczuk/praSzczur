<script lang="ts">
  // Zakładka "Skany" workspace'u LC-MS — przeglądanie widm MS/MS: mapa RT × m/z
  // prekursora (zastępczy "obraz" LC-MS, punkty = widma MS/MS wybranych próbek),
  // tabela skanów aktywnej próbki z filtrami/sortowaniem i widmo fragmentacyjne
  // klikniętego skanu. Stan (filtry, wybór próbek, sortowanie) per workspace przez wsGet/wsSet.
  import Plotly from "plotly.js-dist-min";
  import { wsGet, wsSet } from "$lib/workspace.svelte";
  import {
    lcmsSamples, sampleUi, sampleLabel, fetchLcmsScans, fetchLcmsScan, fetchPrecursorMap,
    type LcmsScanFilter, type LcmsScanRow, type PrecursorMapSample,
  } from "$lib/lcms.svelte";
  import SpectrumTracesPlot from "$lib/SpectrumTracesPlot.svelte";

  let { visible = false }: { visible?: boolean } = $props();

  interface SkanyState {
    active: string;
    mapSamples: string[];
    filter: LcmsScanFilter;
    sort: string;
    desc: boolean;
  }
  const saved = wsGet<SkanyState>("lcms_skany", { active: "", mapSamples: [], filter: {}, sort: "rt", desc: false, });
  let active = $state(saved.active);
  let mapSamples = $state<string[]>(saved.mapSamples);
  let filter = $state<LcmsScanFilter>({ ...saved.filter });
  let sort = $state(saved.sort);
  let desc = $state(saved.desc);
  $effect(() => { wsSet("lcms_skany", { active, mapSamples, filter: $state.snapshot(filter), sort, desc }); });

  const PAGE = 200;
  let rows = $state<LcmsScanRow[]>([]);
  let total = $state(0);
  let offset = $state(0);
  let errorMsg = $state("");
  let selected = $state<{ sample: string; index: number } | null>(null);
  let spectrum = $state<(LcmsScanRow & { mz: number[]; intensity: number[] }) | null>(null);
  let mapDiv = $state<HTMLDivElement | null>(null);

  // Pierwsza włączona próbka jako domyślna aktywna, gdy zapisanej już nie ma.
  $effect(() => {
    const ids = lcmsSamples().map((s) => s.id);
    if (ids.length && !ids.includes(active)) active = ids.find((id) => sampleUi(id).enabled) ?? ids[0];
    const keep = mapSamples.filter((id) => ids.includes(id));
    if (keep.length !== mapSamples.length) mapSamples = keep;
  });

  let filterKey = $derived(JSON.stringify(filter));

  async function loadRows() {
    if (!active) { rows = []; total = 0; return; }
    try {
      const r = await fetchLcmsScans(active, filter, sort, desc, offset, PAGE);
      rows = r.rows; total = r.total; errorMsg = "";
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e);
    }
  }

  $effect(() => { active; filterKey; sort; desc; offset = 0; });
  $effect(() => { if (visible) { active; filterKey; sort; desc; offset; loadRows(); } });

  async function selectScan(sample: string, index: number) {
    selected = { sample, index };
    try { spectrum = await fetchLcmsScan(sample, index); }
    catch (e) { errorMsg = e instanceof Error ? e.message : String(e); }
  }

  function toggleSort(col: string) {
    if (sort === col) desc = !desc; else { sort = col; desc = col === "tic"; }
  }

  function num(v: string): number | null {
    const x = parseFloat(v.replace(",", "."));
    return Number.isFinite(x) ? x : null;
  }
  function setF(key: keyof LcmsScanFilter, v: number | null | number[]) { filter = { ...filter, [key]: v }; }
  function toggleCharge(z: number) {
    const cur = new Set(filter.charges ?? []);
    if (cur.has(z)) cur.delete(z); else cur.add(z);
    setF("charges", [...cur].sort());
  }
  function toggleMapSample(id: string) {
    mapSamples = mapSamples.includes(id) ? mapSamples.filter((x) => x !== id) : [...mapSamples, id];
  }

  // Mapa RT × m/z: próbka aktywna + dodatkowo zaznaczone; rozmiar punktu ~ log TIC.
  // Zwykły "scatter" (SVG), NIE "scattergl" — webview Tauri (WebKit/macOS) nie ma
  // WebGL (ten sam problem co w SpectrumPlot.svelte). SVG jest wolniejszy, więc liczba
  // punktów jest ograniczona (MAP_MAX_POINTS, zostają najsilniejsze widma), a pobieranie
  // danych jest oddzielone od rysowania — klik w skan tylko przerysowuje znacznik.
  const MAP_MAX_POINTS = 25000;
  let mapData = $state<PrecursorMapSample[]>([]);
  let mapTruncated = $state(false);

  $effect(() => {
    if (!visible) return;
    const ids = [...new Set([active, ...mapSamples].filter(Boolean))];
    filterKey;
    fetchPrecursorMap(ids, filter).then((res) => {
      const total = res.samples.reduce((a, s) => a + s.index.length, 0);
      mapTruncated = total > MAP_MAX_POINTS;
      mapData = mapTruncated ? res.samples.map((s) => topByTic(s, Math.floor(MAP_MAX_POINTS * s.index.length / total))) : res.samples;
    }).catch((e) => { errorMsg = e instanceof Error ? e.message : String(e); });
  });

  function topByTic(s: PrecursorMapSample, n: number): PrecursorMapSample {
    const order = s.tic.map((_, i) => i).sort((a, b) => s.tic[b] - s.tic[a]).slice(0, n);
    const pick = <T,>(arr: T[]) => order.map((i) => arr[i]);
    return { id: s.id, index: pick(s.index), rt: pick(s.rt), prec_mz: pick(s.prec_mz), charge: pick(s.charge), tic: pick(s.tic) };
  }

  $effect(() => {
    if (!mapDiv) return;
    const div = mapDiv;
    const traces: Plotly.Data[] = mapData.map((s) => {
      let lo = Infinity, hi = -Infinity;
      const logs = s.tic.map((t) => Math.log10(Math.max(t, 1)));
      for (const l of logs) { if (l < lo) lo = l; if (l > hi) hi = l; }
      return {
        type: "scatter", mode: "markers", name: sampleLabel(s.id),
        x: s.rt.map((r) => r / 60), y: s.prec_mz,
        customdata: s.index.map((i, k) => [s.id, i, s.charge[k], s.tic[k]]),
        marker: {
          color: sampleUi(s.id).color, opacity: 0.7,
          size: logs.map((l) => 3 + 5 * (hi > lo ? (l - lo) / (hi - lo) : 0.5)),
        },
        hovertemplate: "%{x:.2f} min · m/z %{y:.4f}<br>z=%{customdata[2]} · TIC %{customdata[3]:.2e}<extra>%{fullData.name}</extra>",
      } as Plotly.Data;
    });
    if (spectrum) {
      traces.push({
        type: "scatter", mode: "markers", name: "wybrany", showlegend: false, hoverinfo: "skip",
        x: [spectrum.rt / 60], y: [spectrum.prec_mz],
        marker: { color: "rgba(0,0,0,0)", size: 16, line: { color: "#ffc951", width: 2 } },
      } as Plotly.Data);
    }
    const layout: Partial<Plotly.Layout> = {
      paper_bgcolor: "#1a1a1a", plot_bgcolor: "#1a1a1a",
      font: { color: "#ccc", family: "JetBrains Mono, monospace", size: 10 },
      margin: { t: 10, r: 10, b: 38, l: 56 },
      xaxis: { title: { text: "RT [min]", standoff: 4 }, color: "#888", gridcolor: "#2a2a2a" },
      yaxis: { title: { text: "m/z prekursora", standoff: 4 }, color: "#888", gridcolor: "#2a2a2a" },
      legend: { bgcolor: "rgba(30,30,30,0.9)", bordercolor: "#333", borderwidth: 1, font: { size: 10 } },
      showlegend: mapData.length > 1,
      uirevision: "lcms-map",
      hovermode: "closest",
    };
    Plotly.react(div, traces, layout, { responsive: true, displaylogo: false }).then(() => {
      (div as any).removeAllListeners?.("plotly_click");
      (div as any).on("plotly_click", (ev: any) => {
        const cd = ev.points?.[0]?.customdata;
        if (cd) selectScan(cd[0], cd[1]);
      });
    });
  });

  $effect(() => {
    if (!mapDiv) return;
    const div = mapDiv;
    const ro = new ResizeObserver(() => Plotly.Plots.resize(div));
    ro.observe(div);
    return () => ro.disconnect();
  });

  const COLS: { key: string; label: string }[] = [
    { key: "scan", label: "Skan" }, { key: "rt", label: "RT [min]" }, { key: "prec_mz", label: "m/z" },
    { key: "charge", label: "z" }, { key: "mass", label: "M [Da]" }, { key: "tic", label: "TIC" },
    { key: "n_peaks", label: "Piki" },
  ];
</script>

<div class="ls-root">
  <aside class="ls-side">
    <div class="ls-sec">
      <div class="ls-sec-title">Próbka (tabela)</div>
      <select class="ls-select" bind:value={active}>
        {#each lcmsSamples() as s (s.id)}<option value={s.id}>{sampleLabel(s.id)}</option>{/each}
      </select>
    </div>
    <div class="ls-sec">
      <div class="ls-sec-title">Dodatkowo na mapie</div>
      <div class="ls-list">
        {#each lcmsSamples().filter((s) => s.id !== active) as s (s.id)}
          <label class="ls-check">
            <input type="checkbox" class="cb-input cb-input-sm" checked={mapSamples.includes(s.id)} onchange={() => toggleMapSample(s.id)} />
            <span class="ls-dot" style="background:{sampleUi(s.id).color}"></span>{sampleLabel(s.id)}
          </label>
        {/each}
      </div>
    </div>
    <div class="ls-sec">
      <div class="ls-sec-title">Filtry</div>
      <div class="ls-range"><span>RT [s]</span>
        <input value={filter.rt_min ?? ""} placeholder="od" onchange={(e) => setF("rt_min", num((e.target as HTMLInputElement).value))} />
        <input value={filter.rt_max ?? ""} placeholder="do" onchange={(e) => setF("rt_max", num((e.target as HTMLInputElement).value))} />
      </div>
      <div class="ls-range"><span>m/z prek.</span>
        <input value={filter.mz_min ?? ""} placeholder="od" onchange={(e) => setF("mz_min", num((e.target as HTMLInputElement).value))} />
        <input value={filter.mz_max ?? ""} placeholder="do" onchange={(e) => setF("mz_max", num((e.target as HTMLInputElement).value))} />
      </div>
      <div class="ls-range"><span>min. TIC</span>
        <input value={filter.min_tic ?? ""} placeholder="np. 1e6" onchange={(e) => setF("min_tic", num((e.target as HTMLInputElement).value))} />
      </div>
      <div class="ls-charges">
        <span>z</span>
        {#each [1, 2, 3, 4, 5] as z}
          <button class="ls-z" class:on={(filter.charges ?? []).includes(z)} onclick={() => toggleCharge(z)}>{z}+</button>
        {/each}
      </div>
      <button class="btn-link" onclick={() => (filter = {})}>wyczyść filtry</button>
    </div>
  </aside>

  <section class="ls-main">
    {#if errorMsg}<div class="ls-error">⚠ {errorMsg}</div>{/if}
    {#if mapTruncated}<div class="ls-note">mapa pokazuje {MAP_MAX_POINTS.toLocaleString("pl-PL")} najsilniejszych widm (TIC) — zawęź filtry albo liczbę próbek, żeby zobaczyć wszystkie</div>{/if}
    <div class="ls-map" bind:this={mapDiv}></div>
    <div class="ls-bottom">
      <div class="ls-table-box">
        <div class="ls-table-head">
          <span>{total.toLocaleString("pl-PL")} skanów</span>
          <div class="ls-pager">
            <button class="btn-link" disabled={offset === 0} onclick={() => (offset = Math.max(0, offset - PAGE))}>‹</button>
            <span>{total ? offset + 1 : 0}–{Math.min(offset + PAGE, total)}</span>
            <button class="btn-link" disabled={offset + PAGE >= total} onclick={() => (offset += PAGE)}>›</button>
          </div>
        </div>
        <div class="ls-table-wrap">
          <table class="ls-table">
            <thead><tr>
              {#each COLS as c (c.key)}
                <th class="num" onclick={() => toggleSort(c.key)}>{c.label}{sort === c.key ? (desc ? " ↓" : " ↑") : ""}</th>
              {/each}
            </tr></thead>
            <tbody>
              {#each rows as r (r.index)}
                <tr class:sel={selected?.sample === active && selected?.index === r.index} onclick={() => selectScan(active, r.index)}>
                  <td class="num">{r.scan}</td>
                  <td class="num">{(r.rt / 60).toFixed(2)}</td>
                  <td class="num">{r.prec_mz.toFixed(4)}</td>
                  <td class="num">{r.charge || "?"}</td>
                  <td class="num">{r.mass.toFixed(4)}</td>
                  <td class="num">{r.tic.toExponential(2)}</td>
                  <td class="num">{r.n_peaks}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
      <div class="ls-spec">
        {#if spectrum}
          <div class="ls-spec-head">
            <b>{sampleLabel(selected?.sample ?? "")}</b> · skan {spectrum.scan} · RT {(spectrum.rt / 60).toFixed(2)} min ·
            prekursor {spectrum.prec_mz.toFixed(4)} (z={spectrum.charge || "?"}) · {spectrum.mz.length} pików
          </div>
          <div class="ls-spec-plot">
            <SpectrumTracesPlot traces={[{ mz: spectrum.mz, intensity: spectrum.intensity, label: `skan ${spectrum.scan}`, color: sampleUi(selected?.sample ?? "").color, sticks: true }]} />
          </div>
        {:else}
          <div class="ls-spec-empty">Kliknij skan w tabeli albo punkt na mapie, żeby zobaczyć widmo MS/MS.</div>
        {/if}
      </div>
    </div>
  </section>
</div>

<style>
  .ls-root { display: flex; gap: 12px; height: 100%; padding: 12px; box-sizing: border-box; overflow: hidden; }
  .ls-side { width: 220px; flex-shrink: 0; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; font-size: 0.7rem; }
  .ls-sec { display: flex; flex-direction: column; gap: 6px; }
  .ls-sec-title { font-size: 0.62rem; text-transform: uppercase; letter-spacing: 0.06em; color: rgba(255,255,255,0.4); }
  .ls-select, .ls-range input {
    background: #1a1a1a; border: 1px solid rgba(255,255,255,0.1); border-radius: 5px; color: #eee;
    font-family: inherit; font-size: 0.7rem; padding: 4px 6px;
  }
  .ls-list { display: flex; flex-direction: column; gap: 3px; max-height: 200px; overflow-y: auto; }
  .ls-check { display: flex; align-items: center; gap: 6px; color: #ddd; cursor: pointer; }
  .ls-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
  .ls-range { display: grid; grid-template-columns: 62px 1fr 1fr; gap: 4px; align-items: center; color: rgba(255,255,255,0.55); }
  .ls-range input { min-width: 0; }
  .ls-charges { display: flex; gap: 4px; align-items: center; color: rgba(255,255,255,0.55); }
  .ls-z { background: #1a1a1a; border: 1px solid rgba(255,255,255,0.12); border-radius: 4px; color: #bbb; font-family: inherit; font-size: 0.66rem; padding: 2px 6px; cursor: pointer; }
  .ls-z.on { border-color: rgba(255,201,81,0.6); color: #ffc951; }
  .btn-link { background: none; border: none; color: rgba(255,201,81,0.8); font-family: inherit; font-size: 0.66rem; cursor: pointer; padding: 0 4px; align-self: flex-start; }
  .btn-link:disabled { opacity: 0.3; cursor: default; }
  .ls-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .ls-error { font-size: 0.7rem; color: #ff8080; }
  .ls-note { font-size: 0.64rem; color: rgba(255,255,255,0.45); }
  .ls-map { flex: 1 1 45%; min-height: 200px; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; overflow: hidden; }
  .ls-bottom { flex: 1 1 55%; min-height: 0; display: flex; gap: 10px; }
  .ls-table-box { width: 520px; flex-shrink: 0; display: flex; flex-direction: column; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; overflow: hidden; }
  .ls-table-head { display: flex; justify-content: space-between; align-items: center; padding: 5px 8px; font-size: 0.66rem; color: rgba(255,255,255,0.5); background: #222; }
  .ls-pager { display: flex; align-items: center; gap: 4px; }
  .ls-table-wrap { flex: 1; overflow: auto; }
  .ls-table { width: 100%; border-collapse: collapse; font-size: 0.68rem; }
  .ls-table th { position: sticky; top: 0; background: #262626; color: rgba(255,255,255,0.5); font-weight: 600; padding: 5px 8px; cursor: pointer; user-select: none; white-space: nowrap; }
  .ls-table td { padding: 3px 8px; color: #ddd; border-bottom: 1px solid rgba(255,255,255,0.04); }
  .ls-table tr { cursor: pointer; }
  .ls-table tr:hover td { background: rgba(255,255,255,0.04); }
  .ls-table tr.sel td { background: rgba(255,201,81,0.12); }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .ls-spec { flex: 1; min-width: 0; display: flex; flex-direction: column; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; overflow: hidden; }
  .ls-spec-head { font-size: 0.66rem; color: rgba(255,255,255,0.6); padding: 5px 8px; background: #222; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ls-spec-plot { flex: 1; min-height: 0; }
  .ls-spec-empty { margin: auto; font-size: 0.72rem; color: rgba(255,255,255,0.35); padding: 20px; text-align: center; }
</style>
