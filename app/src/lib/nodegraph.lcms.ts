// Domena "LC-MS" Node Grapha — źródło zestawów próbek z plików .mgf (workspace LC-MS,
// patrz lcms.svelte.ts i app/sidecar/lcms_api.py). Jedyny węzeł, "Zestaw z próbek LC-MS",
// daje zwykły port "zestaw", więc dalej działa cała domena "Analiza grup"
// (Preprocessing zestawu → PLS-DA → Top m/z) bez zmian w samym PLS.
//
// Cechy liczone są w sidecarze ZAWSZE na wszystkich włączonych próbkach (uniwersum), a
// węzeł dostaje tylko swoje wiersze — dwa węzły (grupa A i B) mają więc identyczne kolumny.
// Ten sam wzorzec co analiza/set_tissues: ręczne "Przetwórz" → cache na węźle → evaluate
// tylko czyta cache (błąd, gdy `inputSignature` jest nieaktualny).

import { registerNodeTypes, type NodeTypeDef, type EvalOutcome } from "./nodegraph";

export const LCMS_FEATURE_LIST = ["mass", "mz", "summed"] as const;
export const LCMS_VALUE_LIST = ["tic", "count", "presence"] as const;
export const LCMS_PARAM_LABELS: Record<string, string> = {
  mass: "masa neutralna × RT",
  mz: "m/z prekursora × RT",
  summed: "widmo sumaryczne (fragmenty)",
  tic: "TIC MS/MS (suma)",
  count: "liczba widm",
  presence: "obecność 0/1",
};

/** Parametry wysyłane do /lcms/zestaw — tylko te, które mają sens dla wybranego rodzaju cech. */
export function lcmsZestawParams(params: Record<string, number | string>): Record<string, number | string> {
  const feature = String(params.feature ?? "mass");
  if (feature === "summed") return { feature, bin_size: Number(params.bin_size ?? 0.1) };
  return {
    feature, ppm: Number(params.ppm ?? 10), rt_window: Number(params.rt_window ?? 30),
    value: String(params.value ?? "tic"), min_samples: Math.round(Number(params.min_samples ?? 2)),
  };
}

/** Wynik zależy od wierszy, uniwersum (cechy liczone na wszystkich włączonych) i parametrów. */
export function lcmsSetSignature(ids: string[], universe: string[], params: Record<string, number | string>): string {
  return `${ids.join(",")}|${[...universe].sort().join(",")}|${JSON.stringify(lcmsZestawParams(params))}`;
}

const LCMS_NODE_TYPES: NodeTypeDef[] = [
  {
    id: "lcms/set_samples",
    label: "Zestaw z próbek LC-MS",
    detail: "pliki .mgf → cechy",
    description: "Buduje zestaw próbek z plików .mgf (zakładka Próbki): jedna próbka = jeden wektor cech. Rodzaje cech: \"masa neutralna × RT\" — prekursory dopasowane między próbkami po masie M = (m/z − H⁺)·z (tolerancja ppm) i czasie retencji (okno RT), więc różne ładunki jednego peptydu dają jedną cechę; \"m/z prekursora × RT\" — to samo bez przeliczania na masę; \"widmo sumaryczne\" — suma wszystkich widm fragmentacyjnych próbki na wspólnej osi m/z (działa jak widmo z obrazowania). Pliki MGF nie mają MS1, więc wartość cechy jest półilościowa: TIC widm MS/MS, liczba widm albo obecność 0/1. Cechy liczone są zawsze na WSZYSTKICH włączonych próbkach, więc dwa takie węzły (grupa A i B) mają identyczne kolumny i można je podać prosto do PLS-DA. Przy cechach prekursorowych w \"Preprocessing zestawu\" działa tylko normalizacja (wygładzanie/linia bazowa nie mają sensu). Liczone na backendzie — przeliczane ręcznie przyciskiem \"Przetwórz\".",
    domain: "lcms", stage: "dane",
    inputs: [],
    outputs: [{ id: "out", label: "zestaw", kind: "zestaw" }],
    params: [
      { key: "feature", label: "Cechy", default: "mass", options: [...LCMS_FEATURE_LIST] },
      { key: "value", label: "Wartość cechy", default: "tic", options: [...LCMS_VALUE_LIST] },
      { key: "ppm", label: "tolerancja prekursora [ppm]", min: 1, max: 50, step: 1, default: 10 },
      { key: "rt_window", label: "okno RT [s]", min: 5, max: 300, step: 5, default: 30 },
      { key: "min_samples", label: "min. próbek z cechą", min: 1, max: 20, step: 1, default: 2 },
      { key: "bin_size", label: "bin widma sumarycznego [Da]", min: 0.01, max: 2, step: 0.01, default: 0.1 },
    ],
    evaluate(node, _inputs, ctx): EvalOutcome {
      const ids = node.lcmsSampleIds ?? [];
      if (ids.length === 0) return { ok: false, error: "zaznacz przynajmniej jedną próbkę" };
      const cache = node.zestawCache;
      if (!cache) return { ok: false, error: "kliknij \"Przetwórz\", żeby policzyć cechy próbek" };
      if (cache.inputSignature !== lcmsSetSignature(ids, ctx.lcmsUniverse ?? [], node.params)) {
        return { ok: false, error: "próbki lub parametry zmieniły się od ostatniego przetworzenia — kliknij \"Przetwórz\" ponownie" };
      }
      return {
        ok: true,
        value: {
          kind: "zestaw", label: `Próbki LC-MS (${cache.samples.length})`, mz: cache.mz,
          samples: cache.samples.map((s) => ({ ...s, label: ctx.lcmsLabels?.[s.tissueId] || s.label })),
          featureLabels: cache.featureLabels,
        },
      };
    },
  },
];

registerNodeTypes(LCMS_NODE_TYPES);
