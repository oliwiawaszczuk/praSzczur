# Workspace LC-MS (pliki .mgf)

Drugi typ workspace'u obok obrazowania (imzML). Workspace ma pole `kind` w
`workspaces/registry.json`: `"imzml"` (domyślne — także dla starych wpisów bez pola) albo
`"lcms"`. Typ wybiera się przy tworzeniu (Ustawienia → Workspace → + Nowy); import wykrywa go
po obecności `lcms/samples.json`.

## Dane

- MGF = widma **MS/MS** (DDA), centroidy. Każdy blok `BEGIN IONS … END IONS` ma `PEPMASS`
  (m/z prekursora, opcjonalnie intensywność), `CHARGE`, `RTINSECONDS`, `SCANS`, `TITLE`.
- **Brak MS1** — nie ma chromatogramów (XIC) ani intensywności prekursora. Wszystkie wartości
  ilościowe są półilościowe: TIC widma MS/MS, liczba widm albo obecność 0/1.
- Jeden plik = jedna próbka (odpowiednik tkanki z obrazowania).

## Na dysku

```
workspaces/<wid>/lcms/samples.json     # lista próbek: id, plik, podsumowanie (RT, prekursory, ładunki)
workspaces/<wid>/lcms/cache/<id>.npz   # sparsowany MGF (format CSR), unieważniany po rozmiarze/mtime pliku
```

Etykiety/grupy/kolory/włączenie próbek → `wsGet/wsSet("lcms_samples")` (stan UI per workspace).
Stan zakładek: `lcms_skany`, `lcms_widma`.

## Kod

| Warstwa | Plik |
|---|---|
| Parser MGF + cache | `src/msi/mgf.py` (`parse_mgf`, `load_cached`, `neutral_mass`) |
| Cechy próbka × cecha | `src/msi/lcms_features.py` (`summed_spectra`, `precursor_features`) |
| Endpointy `/workspaces/{wid}/lcms/*` | `app/sidecar/lcms_api.py` (router dołączany w `main.py`) |
| Store frontu | `app/src/lib/lcms.svelte.ts` |
| Zakładki | `LcmsProbki.svelte`, `LcmsSkany.svelte`, `LcmsWidma.svelte` |
| Node Graph | `nodegraph.lcms.ts` (domena `lcms`, węzeł `lcms/set_samples`) |
| Testy | `tests/test_mgf.py` |

`lcms_api.py` jest osobnym plikiem obok `main.py` — w bundlu Tauri musi być w `resources`
(`tauri.conf.json`) i w `hiddenimports` PyInstallera (`sidecar.spec`).

## Zakładki w workspace LC-MS

Próbki · Skany · Widma · Node Graph · Tablica · Notatki · Dokumentacja · Ustawienia.
Zakładki obrazowania (Dane, Zestaw danych, m/z, preWidma) są ukryte i **niezamontowane**
(`+page.svelte`, `{#if lcms}`), więc nie odpytują sidecara o dane imzML. Paleta Node Grapha
pokazuje tylko domeny z `DOMAINS_BY_KIND.lcms` (`lcms`, `widmo`, `analiza`).

## Cechy do PLS-DA

| Rodzaj (`feature`) | Cecha | Oś zestawu |
|---|---|---|
| `mass` | prekursory dopasowane po masie neutralnej M = (m/z − H⁺)·z (ppm) i RT (okno) | masa cechy, rosnąco; `featureLabels` |
| `mz` | to samo po m/z prekursora (różne ładunki = różne cechy) | m/z cechy; `featureLabels` |
| `summed` | suma fragmentów próbki zbinnowana (`bin_size`) | regularna oś m/z (jak widmo) |

Klastrowanie (`_anchor_clusters`): po posortowaniu nowa grupa zaczyna się, gdy wartość odejdzie od
PIERWSZEGO elementu grupy o więcej niż tolerancja — bez "dryfu" łańcucha. Najpierw masa (ppm),
potem w obrębie grupy masowej RT (okno). `min_samples` odrzuca cechy obecne w zbyt małej liczbie
próbek.

**Uniwersum:** `/lcms/zestaw` liczy cechy zawsze na wszystkich *włączonych* próbkach
(`universe`) i zwraca tylko wiersze wybrane w węźle. Dwa węzły "Zestaw z próbek LC-MS"
(grupa A i B) mają więc identyczne kolumny → `sameGrid` w PLS-DA przechodzi. Zmiana
włączenia próbek unieważnia cache węzłów (sygnatura zawiera uniwersum).

**featureLabels:** `ZestawValue.featureLabels` (opis cechy "M 1638.9223 @ 9.79 min (z=2+,3+)")
płynie przez Preprocessing zestawu (tylko normalizacja — bez przycinania zakresu, SG i SNIP,
bo oś cech nie jest widmem), Średnie widmo i PLS-DA (`WidmoValue.featureLabels`) do Top m/z,
które pokazuje opis zamiast samego m/z i pomija "min. odstęp" (ta sama masa w innym RT to
osobna cecha).
