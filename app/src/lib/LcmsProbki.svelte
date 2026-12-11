<script lang="ts">
  // Zakładka "Próbki" workspace'u LC-MS — odpowiednik zakładki Dane z obrazowania:
  // wczytanie folderu/plików .mgf (jeden plik = jedna próbka) i tabela próbek z
  // edytowalną etykietą/grupą/kolorem/włączeniem (stan przez lcms.svelte.ts → wsSet).
  import { open as openDialog } from "@tauri-apps/plugin-dialog";
  import {
    lcmsSamples, lcmsSkipped, sampleUi, setSampleUi, sampleGroups, addMgfPaths, removeLcmsSample,
  } from "$lib/lcms.svelte";

  let busy = $state(false);
  let progress = $state("");
  let errorMsg = $state("");
  let groupFilter = $state("");

  let totalScans = $derived(lcmsSamples().reduce((a, s) => a + (sampleUi(s.id).enabled ? s.n_scans : 0), 0));
  let nEnabled = $derived(lcmsSamples().filter((s) => sampleUi(s.id).enabled).length);
  let visibleSamples = $derived(
    groupFilter ? lcmsSamples().filter((s) => sampleUi(s.id).group.trim() === groupFilter) : lcmsSamples(),
  );

  async function load(paths: string[], replace: boolean) {
    busy = true; errorMsg = ""; progress = "";
    try {
      await addMgfPaths(paths, replace, (i, n, file) => { progress = `${i + 1}/${n} · ${file}`; });
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false; progress = "";
    }
  }

  async function pickFolder() {
    const dir = await openDialog({ directory: true, multiple: false });
    if (dir) await load([dir as string], lcmsSamples().length === 0);
  }

  async function pickFiles() {
    const files = await openDialog({ multiple: true, filters: [{ name: "MGF", extensions: ["mgf", "MGF"] }] });
    if (files) await load(Array.isArray(files) ? files : [files], false);
  }

  async function reloadAll() {
    const files = lcmsSamples().map((s) => s.file);
    if (files.length) await load(files, false);
  }

  function setAllEnabled(v: boolean) {
    for (const s of visibleSamples) setSampleUi(s.id, { enabled: v });
  }

  function fmtMin(sec: number): string { return (sec / 60).toFixed(1); }
</script>

<div class="lp-root">
  <header class="lp-head">
    <div class="lp-title">
      <span class="lp-h">Próbki LC-MS</span>
      <span class="lp-sub">{lcmsSamples().length} plików · {nEnabled} włączonych · {totalScans.toLocaleString("pl-PL")} widm MS/MS</span>
    </div>
    <div class="lp-actions">
      <button class="btn-primary" onclick={pickFolder} disabled={busy}>Wczytaj folder .mgf</button>
      <button class="btn-secondary" onclick={pickFiles} disabled={busy}>+ Dodaj pliki</button>
      <button class="btn-secondary" onclick={reloadAll} disabled={busy || lcmsSamples().length === 0}
              title="Ponownie czyta pliki, które zmieniły się na dysku">⟳ Odśwież</button>
    </div>
  </header>

  {#if busy}<div class="lp-info">Wczytywanie… {progress}</div>{/if}
  {#if errorMsg}<div class="lp-error">⚠ {errorMsg}</div>{/if}
  {#if lcmsSkipped().length}
    <div class="lp-warn">
      Pominięte pliki:
      {#each lcmsSkipped() as s}<span class="lp-chip" title={s.file}>{s.file.split("/").pop()} — {s.reason}</span>{/each}
    </div>
  {/if}

  {#if lcmsSamples().length === 0 && !busy}
    <div class="lp-empty">
      <div class="lp-empty-title">Brak próbek</div>
      <div class="lp-empty-sub">Wczytaj folder z plikami .mgf — każdy plik to jedna próbka (jeden pomiar LC-MS/MS).
        Potem nadaj próbkom grupy (np. „kontrola”, „badana”) — Node Graph buduje z nich zestawy do PLS-DA.</div>
    </div>
  {:else}
    <div class="lp-toolbar">
      <label class="lp-filter">Grupa
        <select bind:value={groupFilter}>
          <option value="">wszystkie</option>
          {#each sampleGroups() as g}<option value={g}>{g}</option>{/each}
        </select>
      </label>
      <button class="btn-link" onclick={() => setAllEnabled(true)}>włącz wszystkie</button>
      <button class="btn-link" onclick={() => setAllEnabled(false)}>wyłącz wszystkie</button>
    </div>
    <datalist id="lcms-groups">
      {#each sampleGroups() as g}<option value={g}></option>{/each}
    </datalist>
    <div class="lp-table-wrap">
      <table class="lp-table">
        <thead>
          <tr>
            <th></th><th>Kolor</th><th>Etykieta</th><th>Grupa</th><th>Plik</th>
            <th class="num">Widm</th><th class="num">RT [min]</th><th class="num">Prekursor m/z</th>
            <th class="num">Ładunki</th><th class="num">MB</th><th></th>
          </tr>
        </thead>
        <tbody>
          {#each visibleSamples as s (s.id)}
            {@const ui = sampleUi(s.id)}
            <tr class:off={!ui.enabled}>
              <td><input type="checkbox" class="cb-input" checked={ui.enabled}
                         onchange={(e) => setSampleUi(s.id, { enabled: (e.target as HTMLInputElement).checked })} /></td>
              <td><input type="color" class="lp-color" value={ui.color}
                         onchange={(e) => setSampleUi(s.id, { color: (e.target as HTMLInputElement).value })} /></td>
              <td><input class="lp-input" type="text" value={ui.label}
                         onchange={(e) => setSampleUi(s.id, { label: (e.target as HTMLInputElement).value })} /></td>
              <td><input class="lp-input lp-group" type="text" list="lcms-groups" value={ui.group} placeholder="—"
                         onchange={(e) => setSampleUi(s.id, { group: (e.target as HTMLInputElement).value.trim() })} /></td>
              <td class="lp-file" title={s.file}>{s.file.split("/").pop()}</td>
              <td class="num">{s.n_scans.toLocaleString("pl-PL")}</td>
              <td class="num">{fmtMin(s.rt_min)}–{fmtMin(s.rt_max)}</td>
              <td class="num">{s.prec_min.toFixed(1)}–{s.prec_max.toFixed(1)}</td>
              <td class="num lp-charges">
                {Object.entries(s.charges).sort((a, b) => Number(a[0]) - Number(b[0])).map(([z, c]) => `${z === "0" ? "?" : z}+:${c}`).join(" ")}
              </td>
              <td class="num">{s.size_mb.toFixed(1)}</td>
              <td><button class="icon-btn del" title="Usuń z workspace'u (plik zostaje na dysku)"
                          onclick={() => removeLcmsSample(s.id)}>×</button></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<style>
  .lp-root { display: flex; flex-direction: column; gap: 10px; padding: 14px; height: 100%; box-sizing: border-box; overflow: hidden; }
  .lp-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .lp-title { display: flex; flex-direction: column; gap: 2px; }
  .lp-h { font-size: 0.95rem; font-weight: 700; color: #f0f0f0; }
  .lp-sub { font-size: 0.68rem; color: rgba(255,255,255,0.45); }
  .lp-actions { display: flex; gap: 6px; }
  .btn-primary, .btn-secondary {
    border-radius: 6px; font-family: inherit; font-size: 0.7rem; font-weight: 700; padding: 6px 12px; cursor: pointer;
  }
  .btn-primary { background: rgba(255,201,81,0.12); border: 1px solid rgba(255,201,81,0.4); color: #ffc951; }
  .btn-secondary { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.14); color: #ddd; }
  .btn-primary:disabled, .btn-secondary:disabled { opacity: 0.4; cursor: not-allowed; }
  .btn-link { background: none; border: none; color: rgba(255,201,81,0.8); font-family: inherit; font-size: 0.66rem; cursor: pointer; padding: 0 4px; }
  .lp-info { font-size: 0.7rem; color: #9ecbff; }
  .lp-error { font-size: 0.7rem; color: #ff8080; }
  .lp-warn { font-size: 0.66rem; color: #f2c46d; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .lp-chip { background: rgba(242,196,109,0.1); border: 1px solid rgba(242,196,109,0.3); border-radius: 10px; padding: 1px 8px; }
  .lp-empty { margin: auto; text-align: center; max-width: 460px; display: flex; flex-direction: column; gap: 8px; }
  .lp-empty-title { font-size: 0.95rem; font-weight: 700; color: #ddd; }
  .lp-empty-sub { font-size: 0.72rem; color: rgba(255,255,255,0.45); line-height: 1.5; }
  .lp-toolbar { display: flex; align-items: center; gap: 10px; font-size: 0.68rem; color: rgba(255,255,255,0.6); }
  .lp-filter { display: flex; align-items: center; gap: 6px; }
  .lp-filter select, .lp-input {
    background: #1a1a1a; border: 1px solid rgba(255,255,255,0.1); border-radius: 5px; color: #eee;
    font-family: inherit; font-size: 0.7rem; padding: 3px 6px;
  }
  .lp-input { width: 100%; min-width: 80px; }
  .lp-group { min-width: 90px; }
  .lp-table-wrap { flex: 1; overflow: auto; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; }
  .lp-table { width: 100%; border-collapse: collapse; font-size: 0.7rem; }
  .lp-table th {
    position: sticky; top: 0; background: #262626; color: rgba(255,255,255,0.5); font-weight: 600;
    text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(255,255,255,0.08); white-space: nowrap;
  }
  .lp-table td { padding: 4px 8px; border-bottom: 1px solid rgba(255,255,255,0.04); color: #ddd; white-space: nowrap; }
  .lp-table tr.off td { opacity: 0.4; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .lp-file { max-width: 220px; overflow: hidden; text-overflow: ellipsis; color: rgba(255,255,255,0.55); }
  .lp-charges { font-size: 0.62rem; color: rgba(255,255,255,0.5); }
  .lp-color { width: 26px; height: 20px; border: none; background: none; padding: 0; cursor: pointer; }
  .icon-btn { background: none; border: none; color: rgba(255,255,255,0.4); cursor: pointer; font-size: 0.9rem; }
  .icon-btn.del:hover { color: #ff6b6b; }
</style>
