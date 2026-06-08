import os
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import optimize_meshes as o


def test_cache_path_maps_share_to_cache_with_glb():
    src = Path("/share/abb_robot_descriptions/meshes/irb/visual/link_1.dae")
    out = o.cache_path(Path("/share"), Path("/cache"), src)
    assert out == Path("/cache/abb_robot_descriptions/meshes/irb/visual/link_1.glb")


def test_is_visual_mesh():
    assert o.is_visual_mesh(Path("/x/meshes/r/visual/link_1.dae"))
    assert o.is_visual_mesh(Path("/x/meshes/r/visual/link_1.stl"))
    assert not o.is_visual_mesh(Path("/x/meshes/r/collision/link_1.stl"))
    assert not o.is_visual_mesh(Path("/x/meshes/r/visual/readme.txt"))


def test_decimation_percent_clamps():
    assert o.decimation_percent(10_000_000, 2_000_000) == 0.2
    assert o.decimation_percent(2_100_000, 2_000_000) == 0.95  # clamp high
    assert o.decimation_percent(100_000_000, 2_000_000) == 0.05  # clamp low
    assert o.decimation_percent(0, 2_000_000) == 0.95  # zero-bytes guard


def test_needs_update(tmp_path):
    src = tmp_path / "a.dae"
    src.write_text("x")
    out = tmp_path / "a.glb"
    assert o.needs_update(src, out)  # missing output
    out.write_bytes(b"glTF")
    os.utime(out, (src.stat().st_mtime + 10, src.stat().st_mtime + 10))
    assert not o.needs_update(src, out)  # output newer


SHARE = o.DEFAULT_SHARE
FANUC = "fanuc_robot_descriptions/meshes/lr_mate_200id_4s/visual"

_FANUC_PRESENT = (o.DEFAULT_SHARE / f"{FANUC}/link_6.dae").exists()
needs_fanuc = pytest.mark.skipif(
    not _FANUC_PRESENT, reason="Fanuc meshes not installed"
)


def _src(rel: str):
    return SHARE / rel


@needs_fanuc
def test_convert_small_no_decimation(tmp_path):
    src = _src(f"{FANUC}/link_6.dae")  # ~0.15 MiB -> small glb, under target
    out = tmp_path / "link_6.glb"
    res = o.convert_one(src, out, o.TARGET_BYTES)
    assert out.is_file()
    data = out.read_bytes()
    assert data[:4] == b"glTF"  # valid binary glTF
    assert len(data) < src.stat().st_size  # smaller than source
    assert res["decimated"] is False


@needs_fanuc
def test_convert_large_decimates(tmp_path):
    src = _src(f"{FANUC}/link_1.dae")  # ~8.9 MiB -> glb ~3.3 MiB, over 2 MiB target
    out = tmp_path / "link_1.glb"
    res = o.convert_one(src, out, o.TARGET_BYTES)
    assert out.is_file()
    assert out.read_bytes()[:4] == b"glTF"
    assert res["decimated"] is True
    assert out.stat().st_size <= o.TARGET_BYTES * 1.25  # near/under target
    assert out.stat().st_size < src.stat().st_size  # decimation actually shrank it


@needs_fanuc
def test_main_converts_a_tmp_share(tmp_path):
    # Build a tiny fake share tree with one small visual mesh, plus a collision
    # mesh that must be ignored.
    share = tmp_path / "share"
    pkgvis = share / "pkg" / "meshes" / "r" / "visual"
    pkgcol = share / "pkg" / "meshes" / "r" / "collision"
    pkgvis.mkdir(parents=True)
    pkgcol.mkdir(parents=True)
    shutil.copy(o.DEFAULT_SHARE / f"{FANUC}/link_6.dae", pkgvis / "link_6.dae")
    shutil.copy(o.DEFAULT_SHARE / f"{FANUC}/link_6.dae", pkgcol / "link_6.dae")
    cache = tmp_path / "cache"

    rc = o.main(["--share-dir", str(share), "--cache-dir", str(cache)])
    assert rc == 0
    assert (cache / "pkg" / "meshes" / "r" / "visual" / "link_6.glb").is_file()
    # collision mesh was NOT converted
    assert not (cache / "pkg" / "meshes" / "r" / "collision" / "link_6.glb").exists()

    # Idempotent: second run skips (cache file mtime unchanged).
    mtime = (cache / "pkg" / "meshes" / "r" / "visual" / "link_6.glb").stat().st_mtime
    rc2 = o.main(["--share-dir", str(share), "--cache-dir", str(cache)])
    assert rc2 == 0
    assert (
        cache / "pkg" / "meshes" / "r" / "visual" / "link_6.glb"
    ).stat().st_mtime == mtime
