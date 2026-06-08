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
