"""Parser plików MGF (Mascot Generic Format) — widma MS/MS z LC-MS (DDA).

Jeden plik .mgf = jedna próbka (jeden pomiar .raw). Każdy blok BEGIN IONS … END IONS to
jedno widmo fragmentacyjne z nagłówkami (PEPMASS, CHARGE, RTINSECONDS, SCANS, TITLE) i listą
centroidów "m/z intensywność". W plikach NIE ma MS1 — intensywność prekursora (drugie pole
PEPMASS) zwykle nie występuje, więc ilościowo dostępny jest tylko TIC widma MS/MS.

Format w pamięci/cache (CSR — jak macierz rzadka):
    peak_mz, peak_int  — wszystkie piki wszystkich widm, sklejone (float32)
    offsets            — widmo i ma piki peak_*[offsets[i]:offsets[i+1]] (len = n + 1)
    scan, rt, prec_mz, prec_int, charge, tic, n_peaks — tabela skanów (len = n)
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

PROTON = 1.007276466812

CACHE_VERSION = 1


def _parse_charge(s: str) -> int:
    """'2+' → 2, '3-' → -3, '2+ and 3+' → 2 (pierwszy), brak/niepoprawny → 0."""
    s = s.strip().split(" ")[0].split(",")[0]
    if not s:
        return 0
    sign = -1 if s.endswith("-") else 1
    try:
        return sign * int(s.rstrip("+-"))
    except ValueError:
        return 0


def parse_mgf(path: str | Path) -> dict[str, np.ndarray]:
    """Czyta cały plik MGF do słownika tablic (format CSR, patrz docstring modułu)."""
    scans: list[int] = []
    rts: list[float] = []
    prec_mz: list[float] = []
    prec_int: list[float] = []
    charges: list[int] = []
    offsets: list[int] = [0]
    mz_all: list[float] = []
    int_all: list[float] = []

    in_ions = False
    hdr: dict[str, str] = {}
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line or line[0] in "#;!/":
                continue
            if line == "BEGIN IONS":
                in_ions = True
                hdr = {}
                continue
            if line == "END IONS":
                if in_ions:
                    pm = hdr.get("PEPMASS", "0").split()
                    try:
                        scan = int(hdr.get("SCANS", "").split("-")[0])
                    except ValueError:
                        scan = len(scans) + 1
                    scans.append(scan)
                    rts.append(float(hdr.get("RTINSECONDS", "nan") or "nan"))
                    prec_mz.append(float(pm[0]) if pm else 0.0)
                    prec_int.append(float(pm[1]) if len(pm) > 1 else 0.0)
                    charges.append(_parse_charge(hdr.get("CHARGE", "")))
                    offsets.append(len(mz_all))
                in_ions = False
                continue
            if not in_ions:
                continue
            c = line[0]
            if c.isdigit() or c == "." or c == "-":
                parts = line.split()
                if len(parts) >= 2:
                    mz_all.append(float(parts[0]))
                    int_all.append(float(parts[1]))
            elif "=" in line:
                k, v = line.split("=", 1)
                hdr[k.strip().upper()] = v.strip()

    peak_int = np.asarray(int_all, dtype=np.float32)
    off = np.asarray(offsets, dtype=np.int64)
    n_peaks = np.diff(off)
    tic = np.add.reduceat(peak_int.astype(np.float64), off[:-1]) if peak_int.size else np.zeros(0)
    tic = np.where(n_peaks > 0, tic, 0.0) if tic.size else np.zeros(len(scans))
    return {
        "peak_mz": np.asarray(mz_all, dtype=np.float32),
        "peak_int": peak_int,
        "offsets": off,
        "scan": np.asarray(scans, dtype=np.int64),
        "rt": np.asarray(rts, dtype=np.float64),
        "prec_mz": np.asarray(prec_mz, dtype=np.float64),
        "prec_int": np.asarray(prec_int, dtype=np.float64),
        "charge": np.asarray(charges, dtype=np.int64),
        "tic": np.asarray(tic, dtype=np.float64),
        "n_peaks": n_peaks.astype(np.int64),
    }


def neutral_mass(prec_mz: np.ndarray, charge: np.ndarray) -> np.ndarray:
    """M = (m/z − H⁺)·|z|. Dla nieznanego ładunku (0) zakładamy z = 1."""
    z = np.where(charge == 0, 1, np.abs(charge))
    return (np.asarray(prec_mz, dtype=float) - PROTON) * z


def load_cached(mgf_path: str | Path, cache_file: str | Path) -> dict[str, np.ndarray]:
    """Parsuje MGF raz i trzyma wynik w .npz; ponowny odczyt pomija parsowanie, chyba że
    plik źródłowy zmienił się (rozmiar/mtime) albo zmieniła się wersja formatu cache."""
    mgf_path, cache_file = Path(mgf_path), Path(cache_file)
    st = mgf_path.stat()
    stamp = np.asarray([CACHE_VERSION, st.st_size, int(st.st_mtime)], dtype=np.int64)
    if cache_file.exists():
        try:
            z = np.load(cache_file, allow_pickle=False)
            if np.array_equal(z["stamp"], stamp):
                return {k: z[k] for k in z.files if k != "stamp"}
        except Exception:
            pass
    d = parse_mgf(mgf_path)
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    np.savez(cache_file, stamp=stamp, **d)
    return d


def scan_peaks(d: dict[str, np.ndarray], i: int) -> tuple[np.ndarray, np.ndarray]:
    a, b = int(d["offsets"][i]), int(d["offsets"][i + 1])
    return d["peak_mz"][a:b], d["peak_int"][a:b]
