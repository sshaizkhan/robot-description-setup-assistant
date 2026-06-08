import sys
from pathlib import Path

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


def test_needs_update(tmp_path):
    src = tmp_path / "a.dae"
    src.write_text("x")
    out = tmp_path / "a.glb"
    assert o.needs_update(src, out)  # missing output
    out.write_bytes(b"glTF")
    import os
    os.utime(out, (src.stat().st_mtime + 10, src.stat().st_mtime + 10))
    assert not o.needs_update(src, out)  # output newer
