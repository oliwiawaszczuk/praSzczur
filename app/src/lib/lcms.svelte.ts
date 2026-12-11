// Store workspace'u LC-MS (pliki .mgf, patrz app/sidecar/lcms_api.py) — odpowiednik tkanek
// z obrazowania: jeden plik = jedna PRÓBKA. Dane (lista plików + podsumowanie) trzyma
// sidecar w workspaces/<wid>/lcms/samples.json; etykiety/grupy/kolory/włączenie to stan UI
// per workspace (wsGet/wsSet "lcms_samples"), więc przenosi się z eksportem workspace'u.

import { activeWorkspaceId, wsGet, wsSet } from "./workspace.svelte";

const BASE = "http://127.0.0.1:7432";

export interface LcmsSampleMeta {
  id: string;
  name: string;
  file: string;
  size_mb: number;
  n_scans: number;
  rt_min: number; rt_max: number;
  prec_min: number; prec_max: number;
  frag_min: number; frag_max: number;
  charges: Record<string, number>;
}

/** Ustawienia próbki edytowane w zakładce Próbki. */
export interface LcmsSampleUi {
  label: string;
  group: string;
  color: string;
  enabled: boolean;
}

export interface LcmsScanRow {
  index: number; scan: number; rt: number; prec_mz: number; charge: number;
  mass: number; tic: number; n_peaks: number;
}

export interface LcmsScanFilter {
  rt_min?: number | null; rt_max?: number | null;
  mz_min?: number | null; mz_max?: number | null;
  charges?: number[]; min_tic?: number | null;
}

export const LCMS_PALETTE = [
  "#5b9bd5", "#f2994a", "#7bc47f", "#e06666", "#b48ce0", "#4db6ac",
  "#f06292", "#c0ca33", "#a1887f", "#90a4ae", "#ffb74d", "#64b5f6",
];

let _samples = $state<LcmsSampleMeta[]>([]);
let _skipped = $state<{ file: string; reason: string }[]>([]);
let _loaded = $state(false);
let _ui = $state<Record<string, LcmsSampleUi>>({});

function url(path: string): string {
  return `${BASE}/workspaces/${activeWorkspaceId()}/lcms${path}`;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(url(path), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({ detail: r.statusText }));
    throw new Error(err.detail ?? r.statusText);
  }
  return r.json();
}

export function lcmsSamples(): LcmsSampleMeta[] { return _samples; }
export function lcmsSkipped(): { file: string; reason: string }[] { return _skipped; }
export function lcmsLoaded(): boolean { return _loaded; }

export function sampleUi(id: string): LcmsSampleUi {
  const idx = _samples.findIndex((s) => s.id === id);
  return _ui[id] ?? {
    label: _samples[idx]?.name ?? id, group: "",
    color: LCMS_PALETTE[Math.max(0, idx) % LCMS_PALETTE.length], enabled: true,
  };
}

export function setSampleUi(id: string, patch: Partial<LcmsSampleUi>): void {
  _ui = { ..._ui, [id]: { ...sampleUi(id), ...patch } };
  wsSet("lcms_samples", _ui);
}

export function sampleLabel(id: string): string { return sampleUi(id).label || id; }

/** Próbki włączone w zakładce Próbki — "uniwersum", na którym liczone są cechy PLS-DA. */
export function enabledSampleIds(): string[] {
  return _samples.filter((s) => sampleUi(s.id).enabled).map((s) => s.id);
}

/** Nazwy grup w kolejności pierwszego wystąpienia (bez pustej). */
export function sampleGroups(): string[] {
  const out: string[] = [];
  for (const s of _samples) {
    const g = sampleUi(s.id).group.trim();
    if (g && !out.includes(g)) out.push(g);
  }
  return out;
}

export async function loadLcmsSamples(): Promise<void> {
  _ui = wsGet<Record<string, LcmsSampleUi>>("lcms_samples", {});
  const r = await fetch(url("/samples"));
  const d = r.ok ? await r.json() : { samples: [], skipped: [] };
  _samples = d.samples ?? [];
  _skipped = d.skipped ?? [];
  _loaded = true;
}

/** Dodaje pliki/foldery .mgf (parsowanie w sidecarze, postęp przez SSE). */
export async function addMgfPaths(
  paths: string[], replace: boolean, onProgress?: (i: number, n: number, file: string) => void,
): Promise<void> {
  const r = await fetch(url("/load"), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths, replace }),
  });
  if (!r.ok || !r.body) throw new Error(`Błąd wczytywania (${r.status})`);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";
    for (const part of parts) {
      const ev = part.match(/^event: (.+)$/m)?.[1];
      const raw = part.match(/^data: (.+)$/m)?.[1];
      if (!raw) continue;
      const data = JSON.parse(raw);
      if (ev === "progress") onProgress?.(data.i, data.n, data.file);
      else if (ev === "error") throw new Error(data.message);
      else if (ev === "done") { _samples = data.samples ?? []; _skipped = data.skipped ?? []; }
    }
  }
}

export async function removeLcmsSample(id: string): Promise<void> {
  const r = await fetch(url(`/samples/${encodeURIComponent(id)}`), { method: "DELETE" });
  if (!r.ok) throw new Error("Błąd usuwania próbki");
  const d = await r.json();
  _samples = d.samples ?? [];
}

export function fetchLcmsScans(
  sample: string, filter: LcmsScanFilter, sort: string, desc: boolean, offset: number, limit: number,
): Promise<{ total: number; rows: LcmsScanRow[] }> {
  return postJson("/scans", { sample, ...filter, sort, desc, offset, limit });
}

export async function fetchLcmsScan(sample: string, index: number): Promise<LcmsScanRow & { mz: number[]; intensity: number[] }> {
  const r = await fetch(url(`/scan?sample=${encodeURIComponent(sample)}&index=${index}`));
  if (!r.ok) throw new Error("Błąd pobierania skanu");
  return r.json();
}

export interface PrecursorMapSample {
  id: string; index: number[]; rt: number[]; prec_mz: number[]; charge: number[]; tic: number[];
}

export function fetchPrecursorMap(samples: string[], filter: LcmsScanFilter): Promise<{ samples: PrecursorMapSample[] }> {
  return postJson("/precursor_map", { samples, ...filter });
}

export function fetchSummedSpectra(
  samples: string[], params: { bin_size: number; mz_min?: number | null; mz_max?: number | null } & LcmsScanFilter,
): Promise<{ mz: number[]; samples: { id: string; intensity: number[] }[] }> {
  return postJson("/summed", { samples, ...params });
}

export type LcmsFeatureKind = "summed" | "mz" | "mass";

export function fetchLcmsZestaw(
  samples: string[], universe: string[], params: Record<string, number | string | number[] | null>,
): Promise<{ mz: number[]; labels: string[] | null; samples: { id: string; intensity: number[] }[] }> {
  return postJson("/zestaw", { samples, universe, ...params });
}
