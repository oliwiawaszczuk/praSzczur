"""Endpointy workspace'u LC-MS (pliki .mgf) — router dołączany do main.py.

Workspace LC-MS (`kind: "lcms"` w workspaces/registry.json) nie ma pikseli ani tkanek:
każdy plik .mgf = jedna próbka. Struktura na dysku:
    workspaces/<wid>/lcms/samples.json   — lista próbek (ścieżka pliku + podsumowanie)
    workspaces/<wid>/lcms/cache/<id>.npz — sparsowany MGF (src/msi/mgf.py: load_cached)

Etykiety/grupy/kolory/włączenie próbek trzyma front (wsGet/wsSet "lcms_samples") — tu
tylko dane. Cechy do PLS-DA liczone są ZAWSZE na całym "uniwersum" próbek (wszystkie
włączone), a zestaw zwraca tylko wybrane wiersze — dzięki temu zestawy grupy A i B mają
identyczne kolumny (warunek PLS-DA), niezależnie od tego, które próbki są w której grupie.
"""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Callable

import numpy as np
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from src.msi.lcms_features import feature_label, precursor_features, summed_spectra
from src.msi.mgf import load_cached, neutral_mass, scan_peaks
from src.msi.pls import quantize

_samples_cache: dict[str, dict[str, np.ndarray]] = {}  # "<wid>/<sid>" → sparsowany MGF
_features_cache: dict[str, dict] = {}                   # klucz parametrów → wynik cech


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def make_router(workspace_dir: Callable[[str], Path]) -> APIRouter:
    router = APIRouter(prefix="/workspaces/{wid}/lcms")

    def lcms_dir(wid: str) -> Path:
        return workspace_dir(wid) / "lcms"

    def read_samples(wid: str) -> dict:
        f = lcms_dir(wid) / "samples.json"
        try:
            if f.exists():
                return json.loads(f.read_text())
        except Exception:
            pass
        return {"samples": [], "skipped": []}

    def write_samples(wid: str, reg: dict) -> None:
        lcms_dir(wid).mkdir(parents=True, exist_ok=True)
        (lcms_dir(wid) / "samples.json").write_text(json.dumps(reg, indent=2))

    def get_sample(wid: str, sid: str) -> dict[str, np.ndarray]:
        key = f"{wid}/{sid}"
        if key in _samples_cache:
            return _samples_cache[key]
        meta = next((s for s in read_samples(wid)["samples"] if s["id"] == sid), None)
        if meta is None:
            raise HTTPException(404, f"Próbka '{sid}' nie istnieje")
        if not Path(meta["file"]).exists():
            raise HTTPException(
                404, f"Brak pliku {meta['file']} — przenieś go z powrotem albo wczytaj ponownie")
        d = load_cached(meta["file"], lcms_dir(wid) / "cache" / f"{sid}.npz")
        if len(_samples_cache) >= 64:
            _samples_cache.pop(next(iter(_samples_cache)))
        _samples_cache[key] = d
        return d

    def summarize(sid: str, path: Path, d: dict[str, np.ndarray]) -> dict:
        rt = d["rt"][np.isfinite(d["rt"])]
        pk = d["peak_mz"]
        zs, zc = np.unique(d["charge"], return_counts=True)

        def rng(a: np.ndarray) -> tuple[float, float]:
            return (float(a.min()), float(a.max())) if a.size else (0.0, 0.0)
        return {
            "id": sid, "name": path.stem, "file": str(path),
            "size_mb": round(path.stat().st_size / 1024**2, 2),
            "n_scans": int(len(d["scan"])),
            "rt_min": rng(rt)[0], "rt_max": rng(rt)[1],
            "prec_min": rng(d["prec_mz"])[0], "prec_max": rng(d["prec_mz"])[1],
            "frag_min": rng(pk)[0], "frag_max": rng(pk)[1],
            "charges": {str(int(z)): int(c) for z, c in zip(zs, zc)},
        }

    @router.get("/samples")
    def list_samples(wid: str) -> dict:
        return read_samples(wid)

    @router.post("/load")
    async def load_files(wid: str, body: dict) -> StreamingResponse:
        """Dodaje pliki .mgf (ścieżki plików albo folderów). Body: {paths: [...], replace}.
        Strumień SSE: progress {i, n, file} → done {samples, skipped}."""
        paths = [Path(p) for p in body.get("paths") or []]
        files: list[Path] = []
        for p in paths:
            if p.is_dir():
                files += sorted(f for f in p.iterdir() if f.suffix.lower() == ".mgf")
            elif p.suffix.lower() == ".mgf":
                files.append(p)
        reg = {"samples": [], "skipped": []} if body.get("replace") else read_samples(wid)
        reg.setdefault("skipped", [])

        async def generate():
            if not files:
                yield _sse("error", {"message": "Nie znaleziono plików .mgf"})
                return
            known = {s["file"]: s for s in reg["samples"]}
            used_ids = {s["id"] for s in reg["samples"]}
            skipped = []
            for i, f in enumerate(files):
                yield _sse("progress", {"i": i, "n": len(files), "file": f.name})
                if f.stat().st_size == 0:
                    skipped.append({"file": str(f), "reason": "pusty plik"})
                    continue
                prev = known.get(str(f))
                if prev:
                    sid = prev["id"]
                else:
                    base = re.sub(r"[^A-Za-z0-9_-]+", "_", f.stem)[:48] or "probka"
                    sid, k = base, 2
                    while sid in used_ids:
                        sid, k = f"{base}_{k}", k + 1
                    used_ids.add(sid)
                try:
                    cache_file = lcms_dir(wid) / "cache" / f"{sid}.npz"
                    d = await asyncio.to_thread(load_cached, f, cache_file)
                except Exception as e:
                    skipped.append({"file": str(f), "reason": f"błąd parsowania: {e}"})
                    continue
                if len(d["scan"]) == 0:
                    skipped.append({"file": str(f), "reason": "brak widm (BEGIN IONS)"})
                    continue
                _samples_cache[f"{wid}/{sid}"] = d
                meta = summarize(sid, f, d)
                if prev:
                    reg["samples"][reg["samples"].index(prev)] = meta
                else:
                    reg["samples"].append(meta)
            reg["skipped"] = skipped
            write_samples(wid, reg)
            _features_cache.clear()
            yield _sse("done", reg)

        return StreamingResponse(generate(), media_type="text/event-stream")

    @router.delete("/samples/{sid}")
    def remove_sample(wid: str, sid: str) -> dict:
        reg = read_samples(wid)
        reg["samples"] = [s for s in reg["samples"] if s["id"] != sid]
        write_samples(wid, reg)
        _samples_cache.pop(f"{wid}/{sid}", None)
        (lcms_dir(wid) / "cache" / f"{sid}.npz").unlink(missing_ok=True)
        _features_cache.clear()
        return reg

    def scan_mask(d: dict, f: dict) -> np.ndarray:
        """Filtr skanów wspólny dla tabeli, mapy RT × m/z i budowy cech."""
        m = np.ones(len(d["scan"]), dtype=bool)
        rt = np.nan_to_num(d["rt"], nan=0.0)
        if f.get("rt_min") is not None:
            m &= rt >= float(f["rt_min"])
        if f.get("rt_max") is not None:
            m &= rt <= float(f["rt_max"])
        if f.get("mz_min") is not None:
            m &= d["prec_mz"] >= float(f["mz_min"])
        if f.get("mz_max") is not None:
            m &= d["prec_mz"] <= float(f["mz_max"])
        if f.get("min_tic"):
            m &= d["tic"] >= float(f["min_tic"])
        charges = f.get("charges")
        if charges:
            m &= np.isin(d["charge"], [int(c) for c in charges])
        return m

    @router.post("/scans")
    def scans(wid: str, body: dict) -> dict:
        """Tabela skanów jednej próbki z filtrami/sortowaniem/stronicowaniem.
        Body: {sample, rt_min, rt_max, mz_min, mz_max, charges, min_tic, sort, desc, offset,
        limit}."""
        d = get_sample(wid, str(body.get("sample", "")))
        idx = np.flatnonzero(scan_mask(d, body))
        sort = body.get("sort", "rt")
        col = {"rt": d["rt"], "prec_mz": d["prec_mz"], "charge": d["charge"], "tic": d["tic"],
               "n_peaks": d["n_peaks"], "scan": d["scan"]}.get(sort, d["rt"])
        idx = idx[np.argsort(col[idx], kind="stable")]
        if body.get("desc"):
            idx = idx[::-1]
        off, lim = int(body.get("offset", 0)), int(body.get("limit", 200))
        page = idx[off:off + lim]
        mass = neutral_mass(d["prec_mz"][page], d["charge"][page])
        rows = [{
            "index": int(i), "scan": int(d["scan"][i]), "rt": float(d["rt"][i]),
            "prec_mz": float(d["prec_mz"][i]), "charge": int(d["charge"][i]), "mass": float(m),
            "tic": float(d["tic"][i]), "n_peaks": int(d["n_peaks"][i]),
        } for i, m in zip(page.tolist(), mass.tolist())]
        return {"total": int(len(idx)), "rows": rows}

    @router.get("/scan")
    def scan(wid: str, sample: str, index: int) -> dict:
        d = get_sample(wid, sample)
        if not 0 <= index < len(d["scan"]):
            raise HTTPException(404, "Nie ma takiego skanu")
        mz, it = scan_peaks(d, index)
        return {
            "index": index, "scan": int(d["scan"][index]), "rt": float(d["rt"][index]),
            "prec_mz": float(d["prec_mz"][index]), "charge": int(d["charge"][index]),
            "tic": float(d["tic"][index]),
            "mz": [round(float(x), 5) for x in mz], "intensity": [float(x) for x in it],
        }

    @router.post("/precursor_map")
    def precursor_map(wid: str, body: dict) -> dict:
        """Punkty RT × m/z prekursora dla wielu próbek (wykres "obrazu" LC-MS).
        Body: {samples: [id], + filtry jak /scans}."""
        out = []
        for sid in body.get("samples") or []:
            d = get_sample(wid, sid)
            idx = np.flatnonzero(scan_mask(d, body))
            out.append({
                "id": sid, "index": idx.tolist(),
                "rt": np.round(d["rt"][idx], 2).tolist(),
                "prec_mz": np.round(d["prec_mz"][idx], 4).tolist(),
                "charge": d["charge"][idx].tolist(),
                "tic": quantize(d["tic"][idx], 4) if idx.size else [],
            })
        return {"samples": out}

    @router.post("/summed")
    def summed(wid: str, body: dict) -> dict:
        """Widma sumaryczne (suma fragmentów) wybranych próbek na wspólnej osi.
        Body: {samples: [id], bin_size, mz_min, mz_max, + filtry skanów (rt_*, charges,
        min_tic)}."""
        ids = body.get("samples") or []
        if not ids:
            raise HTTPException(400, "Nie wybrano próbek")
        ds = [get_sample(wid, s) for s in ids]
        skan = {k: v for k, v in body.items() if k not in ("mz_min", "mz_max")}
        try:
            axis, mat = summed_spectra(
                ds, bin_size=float(body.get("bin_size", 0.1)),
                mz_min=body.get("mz_min"), mz_max=body.get("mz_max"),
                scan_masks=[scan_mask(d, skan) for d in ds],
            )
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"mz": [round(float(m), 5) for m in axis],
                "samples": [{"id": s, "intensity": quantize(r)} for s, r in zip(ids, mat)]}

    @router.post("/zestaw")
    def zestaw(wid: str, body: dict) -> dict:
        """Zestaw próbek (wejście PLS-DA) — węzeł lcms/set_samples.
        Body: {samples: [id] (wiersze), universe: [id] (na nich liczone cechy), feature:
        "summed"|"mz"|"mass", bin_size, mz_min, mz_max, ppm, rt_window, value, min_samples,
        rt_min, rt_max, charges, min_tic}."""
        ids = body.get("samples") or []
        universe = list(dict.fromkeys((body.get("universe") or []) + ids))
        if not ids:
            raise HTTPException(400, "Nie wybrano próbek")
        feature = body.get("feature", "mass")
        skan = {k: body.get(k) for k in ("rt_min", "rt_max", "charges", "min_tic")}
        params = {k: v for k, v in body.items() if k not in ("samples", "universe")}
        key = json.dumps({"wid": wid, "u": sorted(universe), **params}, sort_keys=True)
        try:
            if key not in _features_cache:
                ds = [get_sample(wid, s) for s in universe]
                masks = [scan_mask(d, skan) for d in ds]
                if feature == "summed":
                    axis, mat = summed_spectra(ds, bin_size=float(body.get("bin_size", 0.1)),
                                               mz_min=body.get("mz_min"), mz_max=body.get("mz_max"),
                                               scan_masks=masks)
                    res = {"mz": axis, "matrix": mat, "labels": None}
                elif feature in ("mz", "mass"):
                    f = precursor_features(ds, key=feature, ppm=float(body.get("ppm", 10)),
                                           rt_window=float(body.get("rt_window", 30)),
                                           value=str(body.get("value", "tic")),
                                           min_samples=int(body.get("min_samples", 2)),
                                           scan_masks=masks)
                    res = {"mz": f["mass"], "matrix": f["matrix"],
                           "labels": [feature_label(m, r, z, feature) for m, r, z
                                      in zip(f["mass"].tolist(), f["rt"].tolist(), f["charges"])]}
                else:
                    raise ValueError(f"nieznany rodzaj cech '{feature}'")
                if res["matrix"].shape[1] == 0:
                    raise ValueError("brak cech — poluzuj filtry albo zmniejsz \"min. próbek\"")
                if len(_features_cache) >= 8:
                    _features_cache.pop(next(iter(_features_cache)))
                _features_cache[key] = {**res, "universe": universe}
            res = _features_cache[key]
        except ValueError as e:
            raise HTTPException(400, str(e))
        row = {s: i for i, s in enumerate(res["universe"])}
        return {
            "mz": [round(float(m), 5) for m in res["mz"]],
            "labels": res["labels"],
            "samples": [{"id": s, "intensity": quantize(res["matrix"][row[s]])} for s in ids],
        }

    return router
