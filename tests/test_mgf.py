import numpy as np
import pytest

from src.msi.lcms_features import feature_label, precursor_features, summed_spectra
from src.msi.mgf import PROTON, load_cached, neutral_mass, parse_mgf, scan_peaks

MGF = """BEGIN IONS
TITLE=a.raw
SCANS=5
RTINSECONDS=100.0
CHARGE=2+
PEPMASS=500.25
100.0 10
200.0 30
END IONS
BEGIN IONS
TITLE=a.raw
SCANS=7
RTINSECONDS=110.0
CHARGE=1+
PEPMASS=999.4930 1234.5
150.0 5
END IONS
"""


def _write(tmp_path, name, text):
    p = tmp_path / name
    p.write_text(text)
    return p


def _sample(prec, rt, z, tic):
    """Syntetyczna próbka: jeden pik fragmentu na widmo o intensywności = tic."""
    n = len(prec)
    return {
        "prec_mz": np.asarray(prec, float), "rt": np.asarray(rt, float),
        "charge": np.asarray(z, np.int64), "tic": np.asarray(tic, float),
        "peak_mz": np.full(n, 200.0, np.float32), "peak_int": np.asarray(tic, np.float32),
        "n_peaks": np.ones(n, np.int64), "offsets": np.arange(n + 1),
    }


def test_parse_headers_and_peaks(tmp_path):
    d = parse_mgf(_write(tmp_path, "a.mgf", MGF))
    assert d["scan"].tolist() == [5, 7]
    assert d["charge"].tolist() == [2, 1]
    assert d["prec_int"].tolist() == [0.0, 1234.5]
    assert d["tic"].tolist() == [40.0, 5.0]
    mz, it = scan_peaks(d, 0)
    assert mz.tolist() == [100.0, 200.0] and it.tolist() == [10.0, 30.0]


def test_empty_file(tmp_path):
    d = parse_mgf(_write(tmp_path, "e.mgf", ""))
    assert len(d["scan"]) == 0 and d["offsets"].tolist() == [0]


def test_cache_roundtrip(tmp_path):
    src = _write(tmp_path, "a.mgf", MGF)
    a = load_cached(src, tmp_path / "c" / "a.npz")
    b = load_cached(src, tmp_path / "c" / "a.npz")
    assert np.array_equal(a["peak_mz"], b["peak_mz"]) and np.array_equal(a["tic"], b["tic"])


def test_neutral_mass():
    m = neutral_mass(np.array([500.0, 1000.0]), np.array([2, 0]))
    assert m == pytest.approx([2 * (500 - PROTON), 1000 - PROTON])


def test_summed_spectra_common_axis():
    axis, mat = summed_spectra([_sample([500], [10], [2], [3.0]), _sample([600], [10], [2], [7.0])],
                               bin_size=1.0, mz_min=190, mz_max=210)
    assert mat.shape == (2, len(axis))
    k = int(np.argmin(np.abs(axis - 200.5)))
    assert mat[:, k].tolist() == [3.0, 7.0]


def test_precursor_features_align_within_ppm_and_rt():
    a = _sample([500.000, 500.001, 700.0], [100, 105, 300], [2, 2, 2], [1, 2, 4])
    b = _sample([500.0025, 500.0, 700.0], [102, 400, 300], [2, 2, 2], [8, 16, 32])
    f = precursor_features([a, b], key="mz", ppm=10, rt_window=30)
    # 500@~100 (wspólny), 500@400 (tylko b), 700@300 (wspólny)
    assert f["matrix"].shape == (2, 3)
    m = f["matrix"]
    assert m[:, 0].tolist() == [3.0, 8.0] or m[:, 1].tolist() == [3.0, 8.0]
    assert m[:, 2].tolist() == [4.0, 32.0]
    shared = precursor_features([a, b], key="mz", ppm=10, rt_window=30, min_samples=2)
    assert shared["matrix"].shape == (2, 2)


def test_precursor_features_neutral_mass_merges_charges():
    pep = 1000.0
    a = _sample([pep / 2 + PROTON], [100], [2], [1])
    b = _sample([pep / 3 + PROTON], [101], [3], [1])
    by_mz = precursor_features([a, b], key="mz", value="presence")
    by_mass = precursor_features([a, b], key="mass", value="presence")
    assert by_mz["matrix"].shape[1] == 2
    assert by_mass["matrix"].shape[1] == 1 and by_mass["charges"][0] == [2, 3]
    lab = feature_label(by_mass["mass"][0], by_mass["rt"][0], by_mass["charges"][0], "mass")
    assert "z=2+,3+" in lab
