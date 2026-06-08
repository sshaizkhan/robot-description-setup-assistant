# Mesh Optimization Pipeline — Design

Date: 2026-06-07
Branch: feat/cpp-backend-bridge

## Problem

The vendor robot-description submodules ship visual meshes as uncompressed
COLLADA (`.dae`, XML ascii) — wildly bloated. Across vendors there are ~3,880
visual `.dae` files; hundreds exceed 10 MiB and one FANUC link is **115 MiB**.
The mesh-serving size cap is 5 MiB (`kMeshSizeCap` in
`robot_catalog_core/include/robot_catalog_core/mesh.hpp`, mirrored as
`MESH_SIZE_CAP` in `web/backend/rdsa_web/catalog_client.py`), so oversized links
return HTTP 413 and never render. Example: FANUC `lr_mate_200id_4s` is missing
link_1 (8.9 MiB), link_2 (7.6 MiB), link_4 (6.1 MiB).

A companion change (already shipped, commit `68254c5`) surfaces a warning banner
listing skipped meshes. This spec covers the **render fix**: an offline mesh
optimization pipeline that converts oversized visual meshes into compact binary
glTF (`.glb`) so robots render fully.

## Verified facts (experiments run 2026-06-07)

- **Binary conversion alone is a big win.** `trimesh` `.dae → .glb` yields ~37%
  of the original size with no quality loss (link_1 9.0 MiB → 3.3 MiB in 0.3 s;
  base_link 3.5 MiB → 1.3 MiB). This alone brings most meshes under cap.
- **Decimation is available and works.** `trimesh.Trimesh.simplify_quadric_decimation(percent=<0..1>)`
  works (`fast_simplification` backend installed; `open3d` absent). ratio 0.5 on
  link_1 → 23k faces → 0.4 MiB glb. Used only for meshes still over target after
  binary conversion.
- **Tooling:** `trimesh` 4.12.2 is installed in the backend venv. No external CLI
  converters (gltfpack/assimp/blender/draco) are installed — not needed.
- **Frontend loaders:** `three` ships `GLTFLoader`, `ColladaLoader`, `STLLoader`.
  `urdf-loader` 0.12 only handles `.dae` and `.stl` natively — so `.glb` must be
  loaded by wiring `GLTFLoader` manually in `loadMeshCb`. Plain glb (no Draco)
  decodes with `GLTFLoader` alone — no decoder libs required.
- **Mesh types:** visual meshes are almost all `.dae`; KUKA also has 57 visual
  `.stl`, one of which (kr16_r2010_2 link_3.stl, 6.3 MiB) exceeds the cap. So the
  pipeline must cover visual `.stl` too. Collision meshes (`.stl`, loaded only
  when the user enables collision view) are small and left untouched.

## Decisions (agreed)

1. **Compression:** binary `.glb` conversion (lossless) + **adaptive** quadric
   decimation only for meshes still over a size target. Pure-Python (`trimesh`),
   local, no extra dependencies. No Draco/meshopt.
2. **Storage:** optimized assets live in a **gitignored build-time cache**,
   produced by a conversion script run once after clone / submodule update (like
   building the frontend `dist`). Keeps the repo lean.
3. **Frontend:** `Viewer3D` rewrites a visual mesh URL (`.dae`/`.stl` under
   `/visual/`) to its optimized `.glb` URL and loads it via `GLTFLoader`, with a
   fallback to the original loader (which feeds the existing warning banner) on
   error.

## Architecture

Three units, each independently testable.

### 1. Conversion script — `scripts/optimize_meshes.py`

Standalone Python 3 (`trimesh` + stdlib). Pure function of the installed mesh
trees. Idempotent and re-runnable.

Inputs: scans `install/share/<pkg>/meshes/**/visual/*.{dae,stl}` for every
installed package (the merged install symlinks back to `deps/`, so this covers
all served packages including `ur_description` and `robotiq`). Source root is
configurable via `--share-dir` (default `/home/bot/rds_ws/install/share`).

Per mesh:
1. Skip if an up-to-date `.glb` already exists in the cache (output mtime ≥
   source mtime) — makes re-runs cheap.
2. Load with `trimesh.load(path, force='scene')`; export `glb = scene.export(file_type='glb')`.
3. If `len(glb) > TARGET_BYTES` (default 2 MiB): concatenate the scene geometry
   into a single mesh, estimate `percent = clamp(TARGET_BYTES / len(glb), 0.05, 0.95)`,
   `simplify_quadric_decimation(percent=percent)`, re-export. One retry with a
   tighter ratio if still over. (Decimation merges submesh materials — accepted
   only for the minority of oversized meshes.)
4. Write to `CACHE/<pkg>/<rel>.glb` where `<rel>` mirrors the package-relative
   mesh path with the extension swapped to `.glb`.

Guards: wrap each file in try/except; on failure (e.g. an input so large it
risks OOM on this low-RAM machine) log a warning and skip — the frontend's
existing banner/fallback handles a missing `.glb`. A `--max-input-mb` guard
(default 80) skips pathological inputs up-front and logs them. Prints a summary:
converted / skipped-cached / decimated / failed counts.

Output cache dir: `web/backend/mesh_cache/` (configurable via env
`RDSA_MESH_CACHE`), gitignored.

### 2. Backend serving

The optimized cache is served by FastAPI (Python side — the cache is trusted
local content, so it bypasses the C++ bytes-over-ROS path and its 5 MiB cap).

- Add a route `GET /meshes-opt/{pkg}/{rel:path}` in `web/backend/rdsa_web/app.py`
  that returns the file from `<cache>/<pkg>/<rel>` with a path-containment guard
  (reject `..` escapes), `media_type="model/gltf-binary"`, and a long-lived
  `Cache-Control` header (mirrors the existing mesh route). 404 if absent.
  Mounted before the SPA catch-all at `/`.
- The `/api/robots/{id}/urdf` response gains a `mesh_opt_base: "/meshes-opt"`
  field alongside the existing `mesh_base: "/meshes"`.

No size cap on this route (optimized assets are small and local).

### 3. Frontend

- **`web/frontend/src/meshUrl.ts`** (extend): add a pure helper
  `optimizedMeshUrl(meshBase, optBase, url)` → if `url` starts with `meshBase`,
  ends in `.dae` or `.stl`, and contains `/visual/`, return the `optBase` URL
  with the extension replaced by `.glb`; otherwise return `null` (no optimized
  variant — use the original loader).
- **`web/frontend/src/api.ts`**: add `mesh_opt_base?: string` to the urdf
  response type.
- **`web/frontend/src/Viewer3D.tsx`**: thread `meshOptBase` through. In the
  `loadMeshCb` wrapper:
  - Compute `opt = optimizedMeshUrl(meshBase, meshOptBase, path)`.
  - If `opt`: load with `new GLTFLoader(manager)`; on success `done(gltf.scene)`;
    on error fall back to the original via the default loader (`def`) and, if
    that also errors, record the failure for the banner.
  - If not `opt`: use the default loader (`def`) as today.
  - Preserve the existing pending-count / reveal-on-complete logic and the
    `failed[]` collection that drives the warning banner.

The banner (commit `68254c5`) stays: it now only fires for meshes that have no
optimized variant *and* exceed the original cap, or whose optimized load failed.

## Data flow

```
install/share/<pkg>/meshes/**/visual/*.dae|stl
        │  scripts/optimize_meshes.py (trimesh: glb + adaptive decimate)
        ▼
web/backend/mesh_cache/<pkg>/<rel>.glb   (gitignored)
        │  FastAPI GET /meshes-opt/<pkg>/<rel>
        ▼
Viewer3D loadMeshCb: package://… → /meshes/…(.dae) → /meshes-opt/…(.glb)
        │  GLTFLoader  (fallback: original .dae via ColladaLoader → banner)
        ▼
three.js scene — full robot renders
```

## Build / deploy

Per CLAUDE.md (low-RAM, one thing at a time). One-time after clone or submodule
mesh changes:

```bash
web/backend/.venv/bin/python scripts/optimize_meshes.py
```

~0.3 s/mesh single-threaded over ~3,900 visual meshes ≈ 15–20 min one-time;
re-runs are near-instant (mtime skip). `run.sh` prints a hint if the cache dir is
empty (does not auto-run — the conversion is heavy and explicit).

`.gitignore`: add `web/backend/mesh_cache/`.

## Testing

- **Conversion script (pytest, `scripts/test_optimize_meshes.py`):**
  - Pure helpers: cache path mapping (`<share>/pkg/meshes/a/visual/x.dae` →
    `<cache>/pkg/meshes/a/visual/x.glb`), and the decimation-ratio clamp.
  - One real conversion: convert a known small `.dae` into a `tmp` cache, assert
    the `.glb` exists, is non-empty, parses as glTF (magic bytes `glTF`), and is
    smaller than the source.
  - Idempotency: second run skips (no rewrite; mtime unchanged).
- **Frontend (vitest):** `optimizedMeshUrl` — visual `.dae`/`.stl` mapped to
  `/meshes-opt/...glb`; collision paths and non-mesh URLs return `null`; trailing
  slash on bases handled.
- **Integration (manual, documented):** run conversion for one robot, launch the
  app, load FANUC `lr_mate_200id_4s`, confirm: `/meshes-opt/.../link_1.glb`
  returns 200, all 6 links render, warning banner gone.

## Out of scope / deferred

- Draco/meshopt compression (current binary+decimation is sufficient; the
  frontend decoder is present if needed later).
- Collision-mesh optimization (collision meshes are small; loaded only on
  demand).
- Auto-running conversion from `run.sh` or CI (manual, documented step).
- Converting the few pathological inputs (>80 MiB) that the guard skips — they
  fall back to the banner until handled individually.

## Risks

- **OOM on giant inputs.** The 115 MiB FANUC `.dae` may spike RAM in `trimesh`
  on this low-RAM machine. Mitigated by the `--max-input-mb` skip guard + per-file
  try/except; skipped meshes degrade to the banner, not a crash.
- **Decimation material loss.** Merging submeshes before decimation can flatten
  per-part colors on the minority of oversized meshes. Accepted trade-off for
  rendering at all; non-oversized meshes keep full materials (scene export).
- **Stale cache after submodule mesh update.** mtime check handles changed files;
  a removed source mesh leaves an orphan `.glb` (harmless). A `--clean` flag can
  be added if needed (deferred).
