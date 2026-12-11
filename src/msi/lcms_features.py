"""Macierze cech próbka × cecha z danych LC-MS/MS (MGF) — wejście dla PLS-DA.

Bez MS1 nie ma prawdziwej intensywności prekursora, więc wartości są półilościowe:
TIC widma MS/MS (suma intensywności fragmentów), liczba widm albo obecność 0/1.

Trzy rodzaje cech:
    summed_spectra      — suma wszystkich widm fragmentacyjnych próbki na wspólnej siatce m/z
                          (oś regularna, jak widma z obrazowania → działa SG/SNIP z "Analizy grup")
    precursor_features  — key="mz":   prekursory dopasowane między próbkami po m/z (ppm) + RT
                          key="mass": to samo po masie neutralnej M = (m/z − H⁺)·z, więc różne
                                      stany naładowania jednego peptydu dają jedną cechę
"""

from __future__ import annotations

import numpy as np

from src.msi.mgf import neutral_mass

VALUE_MODES = ("tic", "count", "presence")


def summed_spectra(
    samples: list[dict[str, np.ndarray]],
    bin_size: float = 0.05,
    mz_min: float | None = None,
    mz_max: float | None = None,
    scan_masks: list[np.ndarray | None] | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Zwraca (oś m/z = środki binów, macierz n_samples × n_bins) — suma pików fragmentów."""
    if bin_size <= 0:
        raise ValueError("bin_size musi być > 0")
    if not samples:
        raise ValueError("brak próbek")
    nonempty = [s["peak_mz"] for s in samples if s["peak_mz"].size]
    if not nonempty and (mz_min is None or mz_max is None):
        raise ValueError("próbki nie mają pików")
    lo = mz_min if mz_min is not None else min(float(p.min()) for p in nonempty)
    hi = mz_max if mz_max is not None else max(float(p.max()) for p in nonempty)
    if hi <= lo:
        raise ValueError("pusty zakres m/z")
    n_bins = int(np.floor((hi - lo) / bin_size)) + 1
    if n_bins > 400_000:
        raise ValueError(f"za dużo binów ({n_bins}) — zwiększ bin size albo zawęź zakres m/z")
    out = np.zeros((len(samples), n_bins), dtype=np.float64)
    for i, s in enumerate(samples):
        mz, it = s["peak_mz"], s["peak_int"]
        mask = scan_masks[i] if scan_masks else None
        if mask is not None:
            per_peak = np.repeat(mask, s["n_peaks"])
            mz, it = mz[per_peak], it[per_peak]
        idx = np.floor((mz - lo) / bin_size).astype(np.int64)
        ok = (idx >= 0) & (idx < n_bins)
        np.add.at(out[i], idx[ok], it[ok])
    axis = lo + (np.arange(n_bins) + 0.5) * bin_size
    return axis, out


def _anchor_clusters(values: np.ndarray, tol: np.ndarray) -> np.ndarray:
    """Etykiety klastrów dla POSORTOWANYCH `values`: nowy klaster, gdy wartość odchodzi od
    pierwszego elementu bieżącego klastra o więcej niż jego tolerancja (bez "dryfu" łańcucha)."""
    labels = np.empty(len(values), dtype=np.int64)
    cur, anchor, anchor_tol = -1, -np.inf, 0.0
    for i, v in enumerate(values):
        if v - anchor > anchor_tol:
            cur += 1
            anchor, anchor_tol = v, tol[i]
        labels[i] = cur
    return labels


def precursor_features(
    samples: list[dict[str, np.ndarray]],
    key: str = "mz",
    ppm: float = 10.0,
    rt_window: float = 30.0,
    value: str = "tic",
    min_samples: int = 1,
    scan_masks: list[np.ndarray | None] | None = None,
) -> dict:
    """Dopasowuje prekursory między próbkami: klastrowanie po m/z (albo masie neutralnej) z
    tolerancją `ppm`, potem w każdym klastrze masowym po RT (okno `rt_window` sekund).

    Zwraca {mass, rt, charges, n_samples, matrix (n_samples × n_features)}; cechy obecne w
    mniej niż `min_samples` próbkach są odrzucane.
    """
    if key not in ("mz", "mass"):
        raise ValueError(f"nieznany klucz '{key}'")
    if value not in VALUE_MODES:
        raise ValueError(f"nieznana wartość '{value}'")
    if not samples:
        raise ValueError("brak próbek")

    m_l, rt_l, z_l, v_l, s_l = [], [], [], [], []
    for i, s in enumerate(samples):
        mask = scan_masks[i] if scan_masks else None
        sel = np.ones(len(s["prec_mz"]), dtype=bool) if mask is None else mask.copy()
        sel &= s["prec_mz"] > 0
        m = s["prec_mz"][sel] if key == "mz" else neutral_mass(s["prec_mz"][sel], s["charge"][sel])
        m_l.append(m)
        rt_l.append(np.nan_to_num(s["rt"][sel], nan=0.0))
        z_l.append(s["charge"][sel])
        v_l.append(s["tic"][sel])
        s_l.append(np.full(int(sel.sum()), i, dtype=np.int64))
    m, rt, z, v, si = (np.concatenate(a) for a in (m_l, rt_l, z_l, v_l, s_l))
    if m.size == 0:
        raise ValueError("brak widm z prekursorem")

    order = np.argsort(m, kind="stable")
    m, rt, z, v, si = m[order], rt[order], z[order], v[order], si[order]
    mass_lab = _anchor_clusters(m, m * ppm * 1e-6)

    # W obrębie klastra masowego sortujemy po RT i klastrujemy oknem RT —
    # łączny klucz (mass_lab, rt) daje jedno przejście po wszystkich widmach.
    order = np.lexsort((rt, mass_lab))
    m, rt, z, v, si, mass_lab = m[order], rt[order], z[order], v[order], si[order], mass_lab[order]
    # Przesunięcie RT o duży krok per klaster masowy — klastry różnych mas nigdy się nie łączą.
    span = float(rt.max() - rt.min()) + 10.0 * rt_window + 1.0
    feat = _anchor_clusters(rt + mass_lab * span, np.full(len(rt), rt_window))
    n_feat = int(feat[-1]) + 1
    n_s = len(samples)

    mat = np.zeros((n_s, n_feat), dtype=np.float64)
    if value == "tic":
        np.add.at(mat, (si, feat), v)
    else:
        np.add.at(mat, (si, feat), 1.0)
        if value == "presence":
            mat = (mat > 0).astype(np.float64)

    cnt = np.bincount(feat, minlength=n_feat).astype(float)
    mass = np.bincount(feat, weights=m, minlength=n_feat) / cnt
    rt_mean = np.bincount(feat, weights=rt, minlength=n_feat) / cnt
    n_present = (mat > 0).sum(axis=0)
    keep = n_present >= max(1, int(min_samples))

    charges: list[list[int]] = [[] for _ in range(n_feat)]
    for f_, z_ in zip(feat.tolist(), z.tolist()):
        if z_ not in charges[f_]:
            charges[f_].append(z_)
    idx = np.flatnonzero(keep)
    # Kolejność wynikowa: rosnąco po masie (czytelne Top m/z i oś wykresu beta).
    idx = idx[np.argsort(mass[idx], kind="stable")]
    return {
        "mass": mass[idx],
        "rt": rt_mean[idx],
        "charges": [sorted(charges[k]) for k in idx.tolist()],
        "n_samples": n_present[idx],
        "matrix": mat[:, idx],
    }


def feature_label(mass: float, rt: float, charges: list[int], key: str) -> str:
    zs = ",".join(f"{c}+" for c in charges if c) or "?"
    unit = "m/z" if key == "mz" else "M"
    return f"{unit} {mass:.4f} @ {rt / 60:.2f} min (z={zs})"
