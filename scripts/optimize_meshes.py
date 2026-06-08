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
