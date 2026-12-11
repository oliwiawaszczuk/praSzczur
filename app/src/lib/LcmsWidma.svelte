<script lang="ts">
  // Zakładka "Widma" w workspace LC-MS — widma sumaryczne (suma wszystkich widm MS/MS
  // próbki, zbinnowana na wspólnej osi m/z) wybranych próbek nałożone na siebie, kolory
  // z zakładki Próbki. Stan wyboru/parametrów per workspace przez wsGet/wsSet.
  import { wsGet, wsSet } from "$lib/workspace.svelte";
  import { lcmsSamples, sampleUi, sampleLabel, sampleGroups, fetchSummedSpectra } from "$lib/lcms.svelte";
  import { requestGraphInsert } from "$lib/graphInsert.svelte";
  import { saveSpectrum } from "$lib/spectraLibrary.svelte";
  import SpectrumTracesPlot, { type SpectrumTrace } from "$lib/SpectrumTracesPlot.svelte";
  import type { WidmoNormalizeMode } from "$lib/nodegraph.widmo";

  let { visible = false }: { visible?: boolean } = $props();

  const saved = wsGet("lcms_widma", { picked: [] as string[], binSize: 0.1, norm: "none" as WidmoNormalizeMode, byGroup: false });
  let picked = $state<string[]>(saved.picked);
  let binSize = $state(saved.binSize);
  let norm = $state<WidmoNormalizeMode>(saved.norm);
  let byGroup = $state(saved.byGroup);
  $effect(() => { wsSet("lcms_widma", { picked, binSize, norm, byGroup }); });

  let traces = $state<SpectrumTrace[]>([]);
  let loading = $state(false);
  let errorMsg = $state("");

  function toggle(id: string) {
    picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
  }

  async function compute() {
    const ids = picked.filter((id) => lcmsSamples().some((s) => s.id === id));
    if (!ids.length) { traces = []; return; }
    loading = true; errorMsg = "";
    try {
      const res = await fetchSummedSpectra(ids, { bin_size: binSize });
      if (byGroup) {
        // Średnia widm próbek w grupie (próbki bez grupy osobno).
        const groups = new Map<string, { color: string; rows: number[][] }>();
        for (const s of res.samples) {
          const ui = sampleUi(s.id);
          const g = ui.group.trim() || sampleLabel(s.id);
          if (!groups.has(g)) groups.set(g, { color: ui.color, rows: [] });
          groups.get(g)!.rows.push(s.intensity);
        }
        traces = [...groups].map(([g, { color, rows }]) => ({
          label: `${g} (${rows.length})`, color, mz: res.mz,
          intensity: res.mz.map((_, i) => rows.reduce((a, r) => a + r[i], 0) / rows.length),
        }));
      } else {
        traces = res.samples.map((s) => ({ label: sampleLabel(s.id), color: sampleUi(s.id).color, mz: res.mz, intensity: s.intensity }));
      }
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  $effect(() => { if (visible) { picked; binSize; byGroup; compute(); } });

  // Jak "→ Node Graph" w Widma.svelte: zapis do "Zapisanych widm", potem duszek węzła w grafie.
  async function sendToGraph(t: SpectrumTrace) {
    try {
      const meta = await saveSpectrum({
        name: `Widmo sumaryczne ${t.label}`, tissueId: "lcms", tissueLabel: t.label, mode: "sum",
        sources: [{ note: `suma widm MS/MS, bin ${binSize} Da` }], mz: t.mz, intensity: t.intensity,
      });
      requestGraphInsert({ kind: "widmo", savedSpectrumId: meta.id, label: meta.name }, "nodegraph");
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e);
    }
  }
</script>

<div class="lw-root">
  <aside class="lw-side">
    <div class="lw-sec-title">Próbki</div>
    <div class="lw-quick">
      <button class="btn-link" onclick={() => (picked = lcmsSamples().filter((s) => sampleUi(s.id).enabled).map((s) => s.id))}>włączone</button>
      {#each sampleGroups() as g}
        <button class="btn-link" onclick={() => (picked = lcmsSamples().filter((s) => sampleUi(s.id).group === g).map((s) => s.id))}>{g}</button>
      {/each}
      <button class="btn-link" onclick={() => (picked = [])}>nic</button>
    </div>
    <div class="lw-list">
      {#each lcmsSamples() as s (s.id)}
        <label class="lw-check">
          <input type="checkbox" class="cb-input cb-input-sm" checked={picked.includes(s.id)} onchange={() => toggle(s.id)} />
          <span class="lw-dot" style="background:{sampleUi(s.id).color}"></span>
          <span class="lw-name">{sampleLabel(s.id)}</span>
          {#if sampleUi(s.id).group}<span class="lw-group">{sampleUi(s.id).group}</span>{/if}
        </label>
      {/each}
    </div>
    <div class="lw-sec-title">Parametry</div>
    <label class="lw-field">bin [Da]
      <input type="number" min="0.005" max="5" step="0.01" value={binSize}
             onchange={(e) => { const v = parseFloat((e.target as HTMLInputElement).value); if (v > 0) binSize = v; }} />
    </label>
    <label class="lw-field">normalizacja
      <select bind:value={norm}>
        <option value="none">brak</option><option value="tic">TIC = 1</option><option value="max">max = 1</option>
      </select>
    </label>
    <label class="lw-check"><input type="checkbox" class="cb-input cb-input-sm" bind:checked={byGroup} /> średnia per grupa</label>
    {#if traces.length}
      <div class="lw-sec-title">Wyślij do Node Graph</div>
      <div class="lw-send">
        {#each traces as t (t.label)}<button class="btn-link" onclick={() => sendToGraph(t)}>{t.label}</button>{/each}
      </div>
    {/if}
  </aside>
  <section class="lw-main">
    {#if errorMsg}<div class="lw-error">⚠ {errorMsg}</div>{/if}
    {#if loading}<div class="lw-info">liczenie…</div>{/if}
    {#if traces.length}
      <div class="lw-plot"><SpectrumTracesPlot {traces} normMode={norm} /></div>
    {:else}
      <div class="lw-empty">Zaznacz próbki po lewej — widmo sumaryczne to suma wszystkich widm MS/MS próbki (fragmenty), zbinnowana na wspólnej osi m/z.</div>
    {/if}
  </section>
</div>

<style>
  .lw-root { display: flex; gap: 12px; height: 100%; padding: 12px; box-sizing: border-box; overflow: hidden; }
  .lw-side { width: 230px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; font-size: 0.7rem; }
  .lw-sec-title { font-size: 0.62rem; text-transform: uppercase; letter-spacing: 0.06em; color: rgba(255,255,255,0.4); margin-top: 4px; }
  .lw-quick, .lw-send { display: flex; flex-wrap: wrap; gap: 2px; }
  .lw-list { display: flex; flex-direction: column; gap: 3px; max-height: 45vh; overflow-y: auto; }
  .lw-check { display: flex; align-items: center; gap: 6px; color: #ddd; cursor: pointer; }
  .lw-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
  .lw-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lw-group { font-size: 0.6rem; color: rgba(255,255,255,0.4); }
  .lw-field { display: flex; justify-content: space-between; align-items: center; gap: 6px; color: rgba(255,255,255,0.6); }
  .lw-field input, .lw-field select {
    width: 100px; background: #1a1a1a; border: 1px solid rgba(255,255,255,0.1); border-radius: 5px; color: #eee;
    font-family: inherit; font-size: 0.7rem; padding: 3px 6px;
  }
  .btn-link { background: none; border: none; color: rgba(255,201,81,0.8); font-family: inherit; font-size: 0.66rem; cursor: pointer; padding: 0 4px; text-align: left; }
  .lw-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .lw-plot { flex: 1; min-height: 0; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; overflow: hidden; }
  .lw-error { font-size: 0.7rem; color: #ff8080; }
  .lw-info { font-size: 0.7rem; color: #9ecbff; }
  .lw-empty { margin: auto; max-width: 440px; text-align: center; font-size: 0.72rem; color: rgba(255,255,255,0.4); line-height: 1.5; }
</style>
