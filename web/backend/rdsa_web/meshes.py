"""Resolve package://-style mesh references to files on disk, safely."""
from __future__ import annotations

from pathlib import Path

from ament_index_python.packages import (
    PackageNotFoundError,
    get_package_share_directory,
)


def _is_within(target: Path, base: Path) -> bool:
    try:
        target.relative_to(base)
        return True
    except ValueError:
        return False


def resolve_mesh_path(pkg: str, rel: str) -> Path | None:
    """Return the absolute file path for `pkg`/`rel`, or None if invalid.

    Rejects paths that escape the package share directory (traversal guard).
    """
    try:
        share = Path(get_package_share_directory(pkg)).resolve()
    except PackageNotFoundError:
        return None

    target = (share / rel).resolve()
    if not _is_within(target, share):
        return None
    if not target.is_file():
        return None
    return target
