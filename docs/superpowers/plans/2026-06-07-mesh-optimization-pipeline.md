# Mesh Optimization Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert oversized vendor visual meshes to compact binary glTF so robots render fully in the 3D viewer instead of dropping links over the 5 MiB cap.

**Architecture:** An offline `trimesh` script converts visual `.dae`/`.stl` → `.glb` (lossless ~37%, with adaptive decimation only when still over 2 MiB) into a gitignored cache; FastAPI serves the cache at `/meshes-opt`; `Viewer3D` rewrites visual mesh URLs to `.glb` and loads them via `GLTFLoader`, falling back to the original loader (which feeds the existing warning banner) on error.

**Tech Stack:** Python 3 + trimesh (backend venv), FastAPI, React + three.js (`GLTFLoader`), pytest, vitest.

**Spec:** `docs/superpowers/specs/2026-06-07-mesh-optimization-pipeline-design.md`

---

## Conventions used by every task

- **Repo root:** `/home/bot/rds_ws/src/robot-description-setup-assistant` — run commands from here unless noted.
- **Python:** `PY=web/backend/.venv/bin/python` (has trimesh 4.12.2, fast_simplification, pytest). Define once per shell.
- **Frontend commands** run from `web/frontend/` (npx vitest / tsc / npm run build).
- The conversion script + its tests assert against REAL installed meshes under `/home/bot/rds_ws/install/share` (symlinks to `deps/`). No fixtures.

## File Structure

- Create: `scripts/optimize_meshes.py` — trimesh conversion (pure helpers + `convert_one` + `main`).
- Create: `scripts/test_optimize_meshes.py` — pytest for the script.
- Modify: `web/backend/rdsa_web/app.py` — add `/meshes-opt/{pkg}/{rel}` route + `mesh_opt_base` field in the urdf response.
- Modify: `web/backend/tests/test_api.py` — update the urdf-shape test (new key) + add mesh-opt route tests.
- Modify: `web/frontend/src/meshUrl.ts` — add `optimizedMeshUrl` helper.
- Modify: `web/frontend/src/__tests__/meshUrl.test.ts` — tests for `optimizedMeshUrl`.
- Modify: `web/frontend/src/api.ts` — add `mesh_opt_base?` to `UrdfResponse`.
- Modify: `web/frontend/src/Viewer3D.tsx` — `GLTFLoader` integration + `meshOptBase` prop.
- Modify: `web/frontend/src/App.tsx`, `web/frontend/src/Builder.tsx` — pass `meshOptBase`.
- Modify: `.gitignore` — ignore the cache dir.
- Modify: `run.sh` — hint when the cache is empty.

---

### Task 1: Conversion script — constants + pure helpers

**Files:**
- Create: `scripts/optimize_meshes.py`
- Create: `scripts/test_optimize_meshes.py`

- [ ] **Step 1: Write the failing test**

Create `scripts/test_optimize_meshes.py`:

```python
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `PY=web/backend/.venv/bin/python; $PY -m pytest scripts/test_optimize_meshes.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'optimize_meshes'`.

- [ ] **Step 3: Write minimal implementation**

Create `scripts/optimize_meshes.py`:

```python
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `$PY -m pytest scripts/test_optimize_meshes.py -v`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/optimize_meshes.py scripts/test_optimize_meshes.py
git commit -m "feat(meshopt): conversion script skeleton + pure helpers"
```

---

### Task 2: `convert_one` — glb conversion + adaptive decimation

**Files:**
- Modify: `scripts/optimize_meshes.py` (append)
- Modify: `scripts/test_optimize_meshes.py` (append)

- [ ] **Step 1: Write the failing test**

Append to `scripts/test_optimize_meshes.py`:

```python
SHARE = o.DEFAULT_SHARE
FANUC = "fanuc_robot_descriptions/meshes/lr_mate_200id_4s/visual"


def _src(rel: str):
    return SHARE / rel


def test_convert_small_no_decimation(tmp_path):
    src = _src(f"{FANUC}/link_6.dae")  # ~0.15 MiB -> small glb, under target
    out = tmp_path / "link_6.glb"
    res = o.convert_one(src, out, o.TARGET_BYTES)
    assert out.is_file()
    data = out.read_bytes()
    assert data[:4] == b"glTF"  # valid binary glTF
    assert len(data) < src.stat().st_size  # smaller than source
    assert res["decimated"] is False


def test_convert_large_decimates(tmp_path):
    src = _src(f"{FANUC}/link_1.dae")  # ~8.9 MiB -> glb ~3.3 MiB, over 2 MiB target
    out = tmp_path / "link_1.glb"
    res = o.convert_one(src, out, o.TARGET_BYTES)
    assert out.is_file()
    assert out.read_bytes()[:4] == b"glTF"
    assert res["decimated"] is True
    assert out.stat().st_size <= o.TARGET_BYTES * 1.25  # near/under target
```

- [ ] **Step 2: Run test to verify it fails**

Run: `$PY -m pytest scripts/test_optimize_meshes.py -k convert -v`
Expected: FAIL — `AttributeError: ... 'convert_one'`.

- [ ] **Step 3: Write minimal implementation**

Append to `scripts/optimize_meshes.py`:

```python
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `$PY -m pytest scripts/test_optimize_meshes.py -k convert -v`
Expected: PASS (2 tests; the large one takes ~1–2 s).

- [ ] **Step 5: Commit**

```bash
git add scripts/optimize_meshes.py scripts/test_optimize_meshes.py
git commit -m "feat(meshopt): convert_one with binary glb + adaptive decimation"
```

---

### Task 3: `iter_visual_meshes` + `main` (scan, guards, summary)

**Files:**
- Modify: `scripts/optimize_meshes.py` (append)
- Modify: `scripts/test_optimize_meshes.py` (append)

- [ ] **Step 1: Write the failing test**

Append to `scripts/test_optimize_meshes.py`:

```python
import shutil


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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `$PY -m pytest scripts/test_optimize_meshes.py -k main -v`
Expected: FAIL — `AttributeError: ... 'main'`.

- [ ] **Step 3: Write minimal implementation**

Append to `scripts/optimize_meshes.py`:

```python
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `$PY -m pytest scripts/test_optimize_meshes.py -v`
Expected: PASS (all tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/optimize_meshes.py scripts/test_optimize_meshes.py
git commit -m "feat(meshopt): scan + main with size guard and summary"
```

---

### Task 4: Backend `/meshes-opt` route + `mesh_opt_base` field

**Files:**
- Modify: `web/backend/rdsa_web/app.py`
- Modify: `web/backend/tests/test_api.py`

- [ ] **Step 1: Write the failing tests**

In `web/backend/tests/test_api.py`, update the existing `test_urdf_endpoint_shape` so the key set includes the new field:

```python
def test_urdf_endpoint_shape():
    resp = _client().get("/api/robots/ur3/urdf")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {
        "urdf_xml",
        "mesh_base",
        "mesh_opt_base",
        "missing_packages",
        "error",
    }
    assert body["mesh_base"] == "/meshes"
    assert body["mesh_opt_base"] == "/meshes-opt"
    assert isinstance(body["urdf_xml"], str)
    assert isinstance(body["missing_packages"], list)
```

Then append two route tests at the end of `web/backend/tests/test_api.py`:

```python
def test_mesh_opt_serves_cached_glb(tmp_path, monkeypatch):
    cache = tmp_path / "mesh_cache"
    rel = cache / "pkg" / "meshes" / "r" / "visual"
    rel.mkdir(parents=True)
    (rel / "link_1.glb").write_bytes(b"glTF\x02\x00\x00\x00rest")
    monkeypatch.setenv("RDSA_MESH_CACHE", str(cache))
    client = _client()
    resp = client.get("/meshes-opt/pkg/meshes/r/visual/link_1.glb")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "model/gltf-binary"
    assert resp.content[:4] == b"glTF"


def test_mesh_opt_404_for_missing(tmp_path, monkeypatch):
    monkeypatch.setenv("RDSA_MESH_CACHE", str(tmp_path / "mesh_cache"))
    resp = _client().get("/meshes-opt/pkg/nope.glb")
    assert resp.status_code == 404


def test_mesh_opt_blocks_traversal(tmp_path, monkeypatch):
    monkeypatch.setenv("RDSA_MESH_CACHE", str(tmp_path / "mesh_cache"))
    resp = _client().get("/meshes-opt/pkg/..%2f..%2fetc%2fpasswd")
    assert resp.status_code == 404
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `web/backend/.venv/bin/python -m pytest web/backend/tests/test_api.py -k "urdf_endpoint_shape or mesh_opt" -v`
Expected: FAIL — shape test fails on missing `mesh_opt_base`; the three mesh-opt tests 404/route-missing.

- [ ] **Step 3: Write minimal implementation**

In `web/backend/rdsa_web/app.py`, add the field to the urdf response. Replace:

```python
        return {
            "urdf_xml": data.get("urdf_xml", ""),
            "mesh_base": "/meshes",
            "missing_packages": data.get("missing_packages", []),
            "error": data.get("error", ""),
        }
```

with:

```python
        return {
            "urdf_xml": data.get("urdf_xml", ""),
            "mesh_base": "/meshes",
            "mesh_opt_base": "/meshes-opt",
            "missing_packages": data.get("missing_packages", []),
            "error": data.get("error", ""),
        }
```

Then add the route. Insert immediately after the existing `mesh` route (after its closing `)` / before `@app.get("/api/robots/{robot_id}/image")`):

```python
    mesh_cache = Path(
        os.environ.get(
            "RDSA_MESH_CACHE",
            str(Path(__file__).resolve().parent.parent / "mesh_cache"),
        )
    )

    @app.get("/meshes-opt/{pkg}/{rel:path}")
    def mesh_opt(pkg: str, rel: str) -> Response:
        # Optimized .glb assets from the build-time cache (trusted local files).
        base = mesh_cache.resolve()
        candidate = (base / pkg / rel).resolve()
        if (
            base not in candidate.parents and candidate != base
        ) or not candidate.is_file():
            raise HTTPException(status_code=404, detail="optimized mesh not found")
        return Response(
            content=candidate.read_bytes(),
            media_type="model/gltf-binary",
            headers={"Cache-Control": "public, max-age=86400"},
        )
```

(`os` and `Path` are already imported in `app.py`; `Response`/`HTTPException` too.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `web/backend/.venv/bin/python -m pytest web/backend/tests/test_api.py -v`
Expected: PASS (whole file, including the updated shape test).

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(meshopt): serve optimized glb at /meshes-opt + advertise mesh_opt_base"
```

---

### Task 5: Frontend `optimizedMeshUrl` helper + api type

**Files:**
- Modify: `web/frontend/src/meshUrl.ts`
- Modify: `web/frontend/src/__tests__/meshUrl.test.ts`
- Modify: `web/frontend/src/api.ts`

- [ ] **Step 1: Write the failing test**

Append to `web/frontend/src/__tests__/meshUrl.test.ts`:

```javascript
import { optimizedMeshUrl } from "../meshUrl";

describe("optimizedMeshUrl", () => {
  it("maps a visual .dae under meshBase to the optimized .glb URL", () => {
    expect(
      optimizedMeshUrl(
        "/meshes",
        "/meshes-opt",
        "/meshes/abb_robot_descriptions/meshes/irb/visual/link_1.dae",
      ),
    ).toBe("/meshes-opt/abb_robot_descriptions/meshes/irb/visual/link_1.glb");
  });

  it("maps a visual .stl too", () => {
    expect(
      optimizedMeshUrl("/meshes", "/meshes-opt", "/meshes/p/meshes/r/visual/l.stl"),
    ).toBe("/meshes-opt/p/meshes/r/visual/l.glb");
  });

  it("returns null for collision meshes", () => {
    expect(
      optimizedMeshUrl("/meshes", "/meshes-opt", "/meshes/p/meshes/r/collision/l.stl"),
    ).toBeNull();
  });

  it("returns null for URLs outside meshBase or non-mesh extensions", () => {
    expect(optimizedMeshUrl("/meshes", "/meshes-opt", "/other/x/visual/l.dae")).toBeNull();
    expect(
      optimizedMeshUrl("/meshes", "/meshes-opt", "/meshes/p/visual/readme.txt"),
    ).toBeNull();
  });

  it("handles trailing slashes on the bases", () => {
    expect(
      optimizedMeshUrl("/meshes/", "/meshes-opt/", "/meshes/p/visual/l.dae"),
    ).toBe("/meshes-opt/p/visual/l.glb");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `web/frontend/`): `npx vitest run src/__tests__/meshUrl.test.ts`
Expected: FAIL — `optimizedMeshUrl` is not exported.

- [ ] **Step 3: Write minimal implementation**

Append to `web/frontend/src/meshUrl.ts`:

```typescript
/**
 * Map a resolved visual mesh URL (`<meshBase>/PKG/.../visual/x.dae|stl`) to its
 * optimized binary-glTF URL (`<optBase>/PKG/.../visual/x.glb`). Returns null when
 * there is no optimized variant: URL outside meshBase, not a .dae/.stl, or not a
 * visual mesh (collision meshes are left as-is).
 */
export function optimizedMeshUrl(
  meshBase: string,
  optBase: string,
  url: string,
): string | null {
  const mb = meshBase.replace(/\/$/, "");
  const ob = optBase.replace(/\/$/, "");
  const prefix = `${mb}/`;
  if (!url.startsWith(prefix)) return null;
  if (!url.includes("/visual/")) return null;
  if (!/\.(dae|stl)$/i.test(url)) return null;
  const rest = url.slice(prefix.length).replace(/\.(dae|stl)$/i, ".glb");
  return `${ob}/${rest}`;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `web/frontend/`): `npx vitest run src/__tests__/meshUrl.test.ts`
Expected: PASS.

- [ ] **Step 5: Add the api type field**

In `web/frontend/src/api.ts`, change the `UrdfResponse` interface:

```typescript
export interface UrdfResponse {
  urdf_xml: string;
  mesh_base: string;
  mesh_opt_base?: string;
  missing_packages: string[];
  error?: string;
}
```

- [ ] **Step 6: Commit**

```bash
git add web/frontend/src/meshUrl.ts web/frontend/src/__tests__/meshUrl.test.ts web/frontend/src/api.ts
git commit -m "feat(meshopt): optimizedMeshUrl helper + mesh_opt_base api field"
```

---

### Task 6: Viewer3D GLTFLoader integration + thread `meshOptBase`

**Files:**
- Modify: `web/frontend/src/Viewer3D.tsx`
- Modify: `web/frontend/src/App.tsx`
- Modify: `web/frontend/src/Builder.tsx`

- [ ] **Step 1: Add imports to Viewer3D**

In `web/frontend/src/Viewer3D.tsx`, add after the existing `meshError` import:

```typescript
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { optimizedMeshUrl } from "./meshUrl";
```

(`resolvePackageUrl` and `meshNameFromUrl` imports already exist; add `optimizedMeshUrl` to the existing `./meshUrl` import line instead of duplicating if preferred.)

- [ ] **Step 2: Add the prop**

In the `Viewer3DProps` interface add `meshOptBase?: string;` after `meshBase: string;`, and in the destructured params add `meshOptBase = "/meshes-opt",` after `meshBase,`:

```typescript
interface Viewer3DProps {
  urdfXml: string; // the arm
  meshBase: string;
  meshOptBase?: string;
  liveJoints?: Record<string, number> | null;
  armAttach?: Attach;
  endEffector?: AssemblyPart | null;
  base?: AssemblyPart | null;
}
```

```typescript
export function Viewer3D({
  urdfXml,
  meshBase,
  meshOptBase = "/meshes-opt",
  liveJoints,
  armAttach,
  endEffector,
  base,
}: Viewer3DProps) {
```

Add `meshOptBase` to the effect dependency array (the array that currently ends with `base?.urdfXml,`):

```typescript
  }, [
    urdfXml,
    meshBase,
    meshOptBase,
    collisionEnabled,
    endEffector?.urdfXml,
    base?.urdfXml,
  ]);
```

- [ ] **Step 3: Replace the loadMeshCb wrapper body to prefer optimized glb**

In `web/frontend/src/Viewer3D.tsx`, replace the current wrapper:

```typescript
      const def = l.loadMeshCb;
      l.loadMeshCb = (
        path: string,
        manager: THREE.LoadingManager,
        done: (mesh: THREE.Object3D, err?: Error) => void,
      ) => {
        pending += 1;
        def.call(l, path, manager, (mesh: THREE.Object3D, err?: Error) => {
          if (err) {
            console.warn(`Viewer3D: mesh failed to load: ${path}`, err);
            failed.push(path);
          }
          done(mesh, err);
          pending -= 1;
          maybeReveal();
        });
      };
```

with:

```typescript
      const def = l.loadMeshCb;
      l.loadMeshCb = (
        path: string,
        manager: THREE.LoadingManager,
        done: (mesh: THREE.Object3D, err?: Error) => void,
      ) => {
        pending += 1;
        // Load the original mesh via urdf-loader's default loader; record any
        // failure for the warning banner.
        const loadOriginal = () => {
          def.call(l, path, manager, (mesh: THREE.Object3D, err?: Error) => {
            if (err) {
              console.warn(`Viewer3D: mesh failed to load: ${path}`, err);
              failed.push(path);
            }
            done(mesh, err);
            pending -= 1;
            maybeReveal();
          });
        };
        // Prefer the optimized .glb when one exists for this visual mesh.
        const opt = optimizedMeshUrl(meshBase, meshOptBase, path);
        if (opt) {
          new GLTFLoader(manager).load(
            opt,
            (gltf) => {
              done(gltf.scene);
              pending -= 1;
              maybeReveal();
            },
            undefined,
            () => loadOriginal(), // optimized missing/failed -> original (+banner)
          );
        } else {
          loadOriginal();
        }
      };
```

- [ ] **Step 4: Thread the prop from both call sites**

In `web/frontend/src/App.tsx`, the `<Viewer3D>` call — add the prop after `meshBase`:

```tsx
            <Viewer3D
              urdfXml={urdf.urdf_xml}
              meshBase={urdf.mesh_base}
              meshOptBase={urdf.mesh_opt_base}
              liveJoints={live ? liveJoints : null}
            />
```

In `web/frontend/src/Builder.tsx`, the `renderAssembly` `<Viewer3D>` call — add the prop after `meshBase`:

```tsx
    <Viewer3D
      urdfXml={armUrdf!.urdf_xml}
      meshBase={armUrdf!.mesh_base}
      meshOptBase={armUrdf!.mesh_opt_base}
      armAttach={arm?.attach}
```

- [ ] **Step 5: Typecheck, test, build**

Run (from `web/frontend/`):
```bash
npx tsc --noEmit
npx vitest run
npm run build
```
Expected: tsc clean (`GLTFLoader` types resolve), all vitest tests pass, build succeeds.

- [ ] **Step 6: Commit**

```bash
git add web/frontend/src/Viewer3D.tsx web/frontend/src/App.tsx web/frontend/src/Builder.tsx
git commit -m "feat(meshopt): load optimized glb via GLTFLoader with original fallback"
```

---

### Task 7: gitignore the cache + run.sh hint

**Files:**
- Modify: `.gitignore`
- Modify: `run.sh`

- [ ] **Step 1: Ignore the cache dir**

Append under the "Web UI build artifacts" block in `.gitignore`:

```
web/backend/mesh_cache/
```

- [ ] **Step 2: Add a hint to run.sh**

In `run.sh`, immediately after the frontend-dist block (the lines ending with `echo "[run] frontend dist present — skipping build (BUILD_FRONTEND=1 to force)"` then `fi`), insert:

```bash
# Optimized mesh cache (built by scripts/optimize_meshes.py). Not auto-run: the
# conversion is heavy (~15-20 min once). Hint if it is missing/empty.
MESH_CACHE="${RDSA_MESH_CACHE:-$HERE/web/backend/mesh_cache}"
if [ -z "$(ls -A "$MESH_CACHE" 2>/dev/null)" ]; then
  echo "[run] note: optimized mesh cache empty ($MESH_CACHE)."
  echo "[run]   large meshes will be skipped in the viewer. To build it:"
  echo "[run]   web/backend/.venv/bin/python scripts/optimize_meshes.py"
fi
export RDSA_MESH_CACHE="$MESH_CACHE"
```

- [ ] **Step 3: Verify run.sh is still valid bash**

Run: `bash -n run.sh`
Expected: no output (syntax OK).

- [ ] **Step 4: Commit**

```bash
git add .gitignore run.sh
git commit -m "chore(meshopt): gitignore mesh cache + run.sh hint"
```

---

### Task 8: Build the cache + end-to-end verification

**Files:** none (run + verify only).

- [ ] **Step 1: Convert one robot's meshes for a fast check**

Run:
```bash
PY=web/backend/.venv/bin/python
$PY scripts/optimize_meshes.py --share-dir /home/bot/rds_ws/install/share/fanuc_robot_descriptions/.. --max-input-mb 80 2>/dev/null | tail -2
```
Simpler targeted convert of just the test robot (faster):
```bash
$PY - <<'PYEOF'
import sys; sys.path.insert(0, "scripts")
import optimize_meshes as o
from pathlib import Path
share = o.DEFAULT_SHARE
for n in ["link_1","link_2","link_3","link_4","link_5","link_6","base_link"]:
    src = share / f"fanuc_robot_descriptions/meshes/lr_mate_200id_4s/visual/{n}.dae"
    out = o.cache_path(share, o.DEFAULT_CACHE, src)
    print(n, o.convert_one(src, out, o.TARGET_BYTES))
PYEOF
```
Expected: each prints `{'decimated': ..., 'bytes': ...}`; link_1/2/4 decimated True, all bytes ≤ ~2.5 MiB.

- [ ] **Step 2: Launch the app**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant
./run.sh > /tmp/rdsa.log 2>&1 &
sleep 28
tail -4 /tmp/rdsa.log
```
Expected: uvicorn running; catalog loaded.

- [ ] **Step 3: Verify the optimized mesh serves**

Run:
```bash
curl -si "http://127.0.0.1:8000/meshes-opt/fanuc_robot_descriptions/meshes/lr_mate_200id_4s/visual/link_1.glb" | head -n 2
```
Expected: `HTTP/1.1 200 OK` and `content-type: model/gltf-binary`.

- [ ] **Step 4: Verify full render + no banner in the browser**

Using the Playwright MCP tools: navigate to `http://127.0.0.1:8000/`, set `sessionStorage['rdsa-skip-intro']='1'`, reload, click "Browse robots", search "lr mate 200id 4s", click "FANUC Lr Mate 200id 4s", wait ~10 s for the model to reveal.
- Run `document.querySelector('.viewer-mesh-warning')` — expected: `null` (no skipped meshes now).
- Take a screenshot `mesh-optimized-render.png` showing the complete arm.
- Check `browser_console_messages` (level error) — expected: no 413 errors for this robot's visual meshes.

- [ ] **Step 5: Stop the app**

Run:
```bash
pkill -9 -f "uvicorn rdsa_web"; pkill -9 -f "robot_catalog_server"; pkill -9 -f "ros2 run"
sleep 2; ps aux | grep -E "uvicorn|robot_catalog_server" | grep -v grep | wc -l
```
Expected: `0`.

- [ ] **Step 6: (Optional) Build the full cache**

Once the targeted check passes, build all vendors (one-time, ~15–20 min):
```bash
web/backend/.venv/bin/python scripts/optimize_meshes.py
```
Expected: summary line `converted: N (decimated: M), skipped-cached: ..., too-big: K, failed: ...`. Record the counts. No commit (cache is gitignored).

---

## Self-Review

**Spec coverage:**
- Conversion script (glb + adaptive decimation, idempotent, guards, scan install/share) → Tasks 1-3. ✓
- Reads from configurable share dir; cache mirrors pkg/rel with .glb → Task 1 `cache_path` + Task 3 `--share-dir/--cache-dir`. ✓
- Backend `/meshes-opt` route (containment guard, model/gltf-binary, no cap) + `mesh_opt_base` → Task 4. ✓
- Frontend `optimizedMeshUrl` (visual .dae/.stl only) + api field → Task 5. ✓
- Viewer3D GLTFLoader load + original fallback feeding banner + thread prop → Task 6. ✓
- gitignore cache + run.sh hint → Task 7. ✓
- Build step + integration verify (link_1.glb 200, full render, banner gone) → Task 8. ✓
- Out of scope (Draco, collision meshes, auto-run, >80 MiB) → not implemented, by design. ✓

**Placeholder scan:** No TBD/TODO; every code step shows full code; commands have expected output. ✓

**Type/name consistency:** `cache_path`, `is_visual_mesh`, `decimation_percent`, `needs_update`, `convert_one`, `_decimate_to_target`, `iter_visual_meshes`, `main` consistent across tasks. `convert_one` returns `{"decimated","bytes"}` — used in Task 2 test and Task 3 `main`/Task 8. `optimizedMeshUrl(meshBase, optBase, url)` signature consistent between Task 5 (def + tests) and Task 6 (call). `mesh_opt_base` consistent across backend (Task 4), api type (Task 5), call sites (Task 6). Cache env `RDSA_MESH_CACHE` consistent across script (Task 1), backend (Task 4), run.sh (Task 7). ✓
