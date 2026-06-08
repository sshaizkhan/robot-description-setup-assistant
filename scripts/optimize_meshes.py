#!/usr/bin/env python3
"""Convert oversized vendor visual meshes (.dae/.stl) to compact binary glTF.

Scans installed package mesh trees for visual meshes, converts each to .glb
(lossless), and decimates only those still over a size target. Output mirrors
the package-relative path into a gitignored cache. Re-runnable (mtime skip).
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import trimesh

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SHARE = Path("/home/bot/rds_ws/install/share")
DEFAULT_CACHE = Path(
    os.environ.get("RDSA_MESH_CACHE", str(REPO_ROOT / "web" / "backend" / "mesh_cache"))
)
TARGET_BYTES = 2 * 1024 * 1024  # decimate meshes whose .glb exceeds this
MESH_EXTS = {".dae", ".stl"}


def cache_path(share_dir: Path, cache_dir: Path, src: Path) -> Path:
    rel = src.relative_to(share_dir)
    return (cache_dir / rel).with_suffix(".glb")


def is_visual_mesh(path: Path) -> bool:
    return path.suffix.lower() in MESH_EXTS and "visual" in path.parts


def decimation_percent(glb_bytes: int, target_bytes: int) -> float:
    """Fraction of faces to keep so the .glb approaches target, clamped 0.05..0.95."""
    if glb_bytes <= 0:
        return 0.95
    ratio = target_bytes / glb_bytes
    return max(0.05, min(0.95, round(ratio, 4)))


def needs_update(src: Path, out: Path) -> bool:
    return (not out.is_file()) or out.stat().st_mtime < src.stat().st_mtime


def _decimate_to_target(src: Path, target_bytes: int, first_glb: bytes) -> bytes:
    """Merge to a single mesh and quadric-decimate toward target. Two passes max."""
    mesh = trimesh.load(src, force="mesh")
    pct = decimation_percent(len(first_glb), target_bytes)
    out = mesh.simplify_quadric_decimation(percent=pct).export(file_type="glb")
    if len(out) > target_bytes and len(out) > 0:
        pct2 = max(0.05, round(pct * target_bytes / len(out), 4))
        out = mesh.simplify_quadric_decimation(percent=pct2).export(file_type="glb")
    return out


def convert_one(src: Path, out: Path, target_bytes: int) -> dict:
    """Convert src mesh to a .glb at out. Returns {'decimated': bool, 'bytes': int}."""
    scene = trimesh.load(src, force="scene")
    glb = scene.export(file_type="glb")
    decimated = False
    if len(glb) > target_bytes:
        glb = _decimate_to_target(src, target_bytes, glb)
        decimated = True
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(glb)
    return {"decimated": decimated, "bytes": len(glb)}


def iter_visual_meshes(share_dir: Path):
    for p in sorted(share_dir.rglob("*")):
        if p.is_file() and is_visual_mesh(p):
            yield p


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--share-dir", default=str(DEFAULT_SHARE))
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE))
    ap.add_argument("--target-mb", type=float, default=TARGET_BYTES / 1024 / 1024)
    ap.add_argument("--max-input-mb", type=float, default=80.0,
                    help="skip source meshes larger than this (avoid OOM)")
    args = ap.parse_args(argv)

    share = Path(args.share_dir)
    cache = Path(args.cache_dir)
    target = int(args.target_mb * 1024 * 1024)
    max_input = int(args.max_input_mb * 1024 * 1024)

    converted = skipped = decimated = failed = too_big = 0
    for src in iter_visual_meshes(share):
        out = cache_path(share, cache, src)
        if not needs_update(src, out):
            skipped += 1
            continue
        if src.stat().st_size > max_input:
            too_big += 1
            print(f"SKIP (too large: {src.stat().st_size // 1024 // 1024} MiB) {src}",
                  file=sys.stderr)
            continue
        try:
            res = convert_one(src, out, target)
            converted += 1
            decimated += 1 if res["decimated"] else 0
        except Exception as exc:  # noqa: BLE001 - degrade gracefully, keep going
            failed += 1
            print(f"FAIL {src}: {exc}", file=sys.stderr)

    print(
        f"converted: {converted} (decimated: {decimated}), "
        f"skipped-cached: {skipped}, too-big: {too_big}, failed: {failed}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
