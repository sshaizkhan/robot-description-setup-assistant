# P1 — 3D Viewer (static) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render a selected robot's URDF in the browser. The backend resolves a robot's xacro into URDF XML and serves its meshes; the frontend loads that URDF with three.js + urdf-loader, with orbit controls, a visual/collision toggle, and joint sliders that pose the robot via client-side FK.

**Architecture:** Two new backend modules — `urdf.py` (runs the `xacro` CLI on a robot's `urdf_package`/`urdf_path` + `xacro_args`) and `meshes.py` (resolves `package://` references to files under the package share dir, with a path-traversal guard). Two endpoints expose them. The frontend adds a `Viewer3D` component that fetches the URDF, maps `package://PKG/rel` → `/meshes/PKG/rel`, and renders. Static posing only — no ROS runtime (that is P3).

**Tech Stack:** Python `subprocess` + `shlex` + `xacro` CLI + `ament_index_python` (backend); `three` + `urdf-loader` (frontend); existing FastAPI / React / pytest / Vitest stack from P0.

---

## Reference facts (verified against the installed workspace)

- `xacro <share>/<urdf_path> <args...>` prints URDF XML to stdout.
- For `ur3` (`urdf_package=ur_description`, `urdf_path=urdf/ur.urdf.xacro`, `xacro_args="name:=ur3_robot ur_type:=ur3"`) the URDF contains visual `package://ur_description/meshes/ur3/visual/base.dae` and collision `.../collision/base.stl` references.
- Meshes live under `get_package_share_directory("ur_description")/meshes/...`.
- Visual meshes are `.dae` (COLLADA), collision meshes are `.stl`. `urdf-loader` resolves both via three.js `ColladaLoader` / `STLLoader`.
- `xacro_args` is a space-separated `key:=value` string. Tokenize with `shlex.split` so quoted values with spaces survive (parity with the C++ quote-aware tokenizer).

## Security note (must implement)

`GET /meshes/{pkg}/{path}` serves files from disk by package + relative path. A crafted `path` like `../../../../etc/passwd` must NOT escape the package share directory. The resolver resolves the final real path and rejects anything not contained within the resolved package share dir. This guard is covered by an explicit test in Task 2.

## File structure (created/modified in this phase)

```
web/backend/rdsa_web/
  urdf.py            # NEW: resolve_urdf(robot) -> URDF XML via xacro
  meshes.py          # NEW: resolve_mesh_path(pkg, rel) -> Path | None (traversal-guarded)
  app.py             # MODIFY: add /api/robots/{id}/urdf and /meshes/{pkg}/{path}
web/backend/tests/
  test_urdf.py       # NEW
  test_meshes.py     # NEW
  test_api.py        # MODIFY: assert urdf + mesh endpoints
web/frontend/
  package.json       # MODIFY: add three, urdf-loader, @types/three
  src/
    api.ts           # MODIFY: add UrdfResponse + fetchUrdf
    meshUrl.ts       # NEW: resolvePackageUrl(meshBase, packagePath) (pure, tested)
    Viewer3D.tsx     # NEW: three.js + urdf-loader render (imperative; not unit-tested)
    App.tsx          # MODIFY: select a robot -> show Viewer3D
  src/__tests__/
    meshUrl.test.ts  # NEW
    api.test.ts      # NEW (fetchUrdf)
```

Note on testing scope: the three.js WebGL render path cannot run in jsdom. Pure, behavior-bearing logic (`resolvePackageUrl`, `fetchUrdf`) is unit-tested; `Viewer3D.tsx` is kept thin and imperative and is verified by the manual smoke step in Task 8.

---

## Task 1: Backend — URDF resolution via xacro

**Files:**
- Create: `web/backend/rdsa_web/urdf.py`
- Create: `web/backend/tests/test_urdf.py`

- [ ] **Step 1: Write the failing tests**

`web/backend/tests/test_urdf.py`:

```python
import shutil

import pytest

from rdsa_web import urdf
from rdsa_web.models import RobotConfig


def test_xacro_args_are_tokenized_with_shlex():
    # Quoted value with spaces must remain a single token.
    tokens = urdf.tokenize_xacro_args('name:=ur3 desc:="a b c"')
    assert tokens == ["name:=ur3", "desc:=a b c"]


def test_resolve_raises_for_unknown_package():
    robot = RobotConfig(
        id="x", display_name="X", urdf_package="definitely_missing_pkg",
        urdf_path="urdf/x.xacro",
    )
    with pytest.raises(urdf.UrdfError):
        urdf.resolve_urdf(robot)


@pytest.mark.skipif(shutil.which("xacro") is None, reason="xacro CLI not on PATH")
def test_resolve_ur3_produces_robot_xml(robots_yaml_path):
    from rdsa_web.catalog import RobotCatalog

    try:
        from ament_index_python.packages import get_package_share_directory
        get_package_share_directory("ur_description")
    except Exception:
        pytest.skip("ur_description not installed")

    ur3 = RobotCatalog.from_file(robots_yaml_path).get_robot_by_id("ur3")
    xml = urdf.resolve_urdf(ur3)
    assert "<robot" in xml
    assert "package://ur_description/" in xml
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_urdf.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'rdsa_web.urdf'`

- [ ] **Step 3: Write the module**

`web/backend/rdsa_web/urdf.py`:

```python
"""Resolve a robot's xacro into URDF XML via the xacro CLI."""
from __future__ import annotations

import shlex
import subprocess
from pathlib import Path

from ament_index_python.packages import (
    PackageNotFoundError,
    get_package_share_directory,
)

from .models import RobotConfig


class UrdfError(Exception):
    """Raised when a robot's URDF cannot be produced."""


def tokenize_xacro_args(args: str) -> list[str]:
    """Split a 'key:=value' arg string, preserving quoted values with spaces."""
    return shlex.split(args)


def resolve_urdf(robot: RobotConfig) -> str:
    try:
        share = Path(get_package_share_directory(robot.urdf_package))
    except PackageNotFoundError as exc:
        raise UrdfError(f"package not found: {robot.urdf_package}") from exc

    xacro_file = share / robot.urdf_path
    if not xacro_file.is_file():
        raise UrdfError(f"xacro file not found: {xacro_file}")

    cmd = ["xacro", str(xacro_file), *tokenize_xacro_args(robot.xacro_args)]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise UrdfError(f"xacro failed: {proc.stderr.strip()}")
    return proc.stdout
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_urdf.py -v`
Expected: 3 passed (the ur3 test runs if `xacro` + `ur_description` are present; otherwise it is skipped — both outcomes are acceptable here).

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/urdf.py web/backend/tests/test_urdf.py
git commit -m "feat(web): resolve robot URDF via xacro CLI"
```

---

## Task 2: Backend — mesh path resolver with traversal guard

**Files:**
- Create: `web/backend/rdsa_web/meshes.py`
- Create: `web/backend/tests/test_meshes.py`

- [ ] **Step 1: Write the failing tests**

`web/backend/tests/test_meshes.py`:

```python
import rdsa_web.meshes as meshes


def _fake_pkg(tmp_path, monkeypatch):
    """Create a fake package share dir with one mesh file."""
    share = tmp_path / "share" / "fake_pkg"
    (share / "meshes").mkdir(parents=True)
    mesh = share / "meshes" / "link.stl"
    mesh.write_text("solid\nendsolid\n")
    secret = tmp_path / "secret.txt"
    secret.write_text("top secret")

    def fake_share(name):
        if name == "fake_pkg":
            return str(share)
        from ament_index_python.packages import PackageNotFoundError
        raise PackageNotFoundError(name)

    monkeypatch.setattr(meshes, "get_package_share_directory", fake_share)
    return share, mesh, secret


def test_resolves_valid_mesh(tmp_path, monkeypatch):
    _share, mesh, _secret = _fake_pkg(tmp_path, monkeypatch)
    result = meshes.resolve_mesh_path("fake_pkg", "meshes/link.stl")
    assert result == mesh.resolve()


def test_unknown_package_returns_none(tmp_path, monkeypatch):
    _fake_pkg(tmp_path, monkeypatch)
    assert meshes.resolve_mesh_path("nope_pkg", "meshes/link.stl") is None


def test_missing_file_returns_none(tmp_path, monkeypatch):
    _fake_pkg(tmp_path, monkeypatch)
    assert meshes.resolve_mesh_path("fake_pkg", "meshes/absent.stl") is None


def test_path_traversal_is_rejected(tmp_path, monkeypatch):
    _share, _mesh, _secret = _fake_pkg(tmp_path, monkeypatch)
    # Attempt to escape the package share dir to read secret.txt.
    assert meshes.resolve_mesh_path("fake_pkg", "../../secret.txt") is None
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_meshes.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'rdsa_web.meshes'`

- [ ] **Step 3: Write the module**

`web/backend/rdsa_web/meshes.py`:

```python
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_meshes.py -v`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/meshes.py web/backend/tests/test_meshes.py
git commit -m "feat(web): add traversal-guarded mesh path resolver"
```

---

## Task 3: Backend — URDF + mesh endpoints

**Files:**
- Modify: `web/backend/rdsa_web/app.py`
- Modify: `web/backend/tests/test_api.py`

- [ ] **Step 1: Write the failing API tests**

Append to `web/backend/tests/test_api.py`:

```python
def test_urdf_endpoint_shape():
    resp = _client().get("/api/robots/ur3/urdf")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {"urdf_xml", "mesh_base", "missing_packages"}
    assert body["mesh_base"] == "/meshes"
    assert isinstance(body["urdf_xml"], str)
    assert isinstance(body["missing_packages"], list)


def test_urdf_endpoint_404_for_unknown_robot():
    resp = _client().get("/api/robots/nope/urdf")
    assert resp.status_code == 404


def test_mesh_endpoint_404_for_unknown_package():
    resp = _client().get("/meshes/definitely_missing_pkg/meshes/x.stl")
    assert resp.status_code == 404
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_api.py -k "urdf or mesh" -v`
Expected: FAIL — endpoints return 404 for all paths / routes do not exist (the shape test fails).

- [ ] **Step 3: Add the imports and endpoints to `app.py`**

In `web/backend/rdsa_web/app.py`, add these imports after the existing `from .validation import get_missing_packages` line:

```python
from fastapi.responses import FileResponse

from .meshes import resolve_mesh_path
from .urdf import UrdfError, resolve_urdf
```

Then, inside `create_app`, add these two routes immediately before `return app`:

```python
    @app.get("/api/robots/{robot_id}/urdf")
    def robot_urdf(robot_id: str) -> dict:
        found = catalog.get_robot_by_id(robot_id)
        if found is None:
            raise HTTPException(status_code=404, detail=f"unknown robot: {robot_id}")
        missing = get_missing_packages(found)
        try:
            xml = resolve_urdf(found)
        except UrdfError:
            xml = ""
        return {
            "urdf_xml": xml,
            "mesh_base": "/meshes",
            "missing_packages": missing,
        }

    @app.get("/meshes/{pkg}/{rel:path}")
    def mesh(pkg: str, rel: str) -> FileResponse:
        path = resolve_mesh_path(pkg, rel)
        if path is None:
            raise HTTPException(status_code=404, detail="mesh not found")
        return FileResponse(path)
```

- [ ] **Step 4: Run the full backend suite**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/ -v`
Expected: all tests pass (the ur3 urdf shape test passes regardless of whether `xacro`/`ur_description` are present, because the endpoint returns an empty `urdf_xml` string when resolution fails).

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(web): add URDF and mesh-serving endpoints"
```

---

## Task 4: Frontend — add three.js + urdf-loader dependencies

**Files:**
- Modify: `web/frontend/package.json`

- [ ] **Step 1: Add the dependencies**

In `web/frontend/package.json`, add to `"dependencies"`:

```json
    "three": "^0.169.0",
    "urdf-loader": "^0.12.1"
```

and add to `"devDependencies"`:

```json
    "@types/three": "^0.169.0"
```

- [ ] **Step 2: Install**

Run: `cd web/frontend && npm install`
Expected: installs `three`, `urdf-loader`, `@types/three` with no errors.

- [ ] **Step 3: Verify the existing tests still pass**

Run: `cd web/frontend && npm test`
Expected: the existing `App` test still passes.

- [ ] **Step 4: Commit**

```bash
git add web/frontend/package.json web/frontend/package-lock.json
git commit -m "feat(web): add three.js and urdf-loader deps"
```

---

## Task 5: Frontend — package URL resolver (pure, tested)

**Files:**
- Create: `web/frontend/src/meshUrl.ts`
- Create: `web/frontend/src/__tests__/meshUrl.test.ts`

- [ ] **Step 1: Write the failing test**

`web/frontend/src/__tests__/meshUrl.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { resolvePackageUrl } from "../meshUrl";

describe("resolvePackageUrl", () => {
  it("maps a package:// URL to the mesh base route", () => {
    expect(
      resolvePackageUrl("/meshes", "package://ur_description/meshes/ur3/base.dae"),
    ).toBe("/meshes/ur_description/meshes/ur3/base.dae");
  });

  it("passes through non-package URLs unchanged", () => {
    expect(resolvePackageUrl("/meshes", "file:///abs/x.stl")).toBe(
      "file:///abs/x.stl",
    );
  });

  it("handles a trailing slash on the mesh base", () => {
    expect(
      resolvePackageUrl("/meshes/", "package://pkg/a/b.stl"),
    ).toBe("/meshes/pkg/a/b.stl");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- meshUrl`
Expected: FAIL — cannot find module `../meshUrl`.

- [ ] **Step 3: Write the resolver**

`web/frontend/src/meshUrl.ts`:

```typescript
const PACKAGE_PREFIX = "package://";

/**
 * Convert a `package://PKG/rel/path` URL into a backend mesh URL
 * (`<meshBase>/PKG/rel/path`). Non-package URLs are returned unchanged.
 */
export function resolvePackageUrl(meshBase: string, url: string): string {
  if (!url.startsWith(PACKAGE_PREFIX)) return url;
  const base = meshBase.replace(/\/$/, "");
  const rest = url.slice(PACKAGE_PREFIX.length);
  return `${base}/${rest}`;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- meshUrl`
Expected: 3 passed.

- [ ] **Step 5: Commit**

```bash
git add web/frontend/src/meshUrl.ts web/frontend/src/__tests__/meshUrl.test.ts
git commit -m "feat(web): add package:// to mesh-URL resolver"
```

---

## Task 6: Frontend — fetchUrdf API client

**Files:**
- Modify: `web/frontend/src/api.ts`
- Create: `web/frontend/src/__tests__/api.test.ts`

- [ ] **Step 1: Write the failing test**

`web/frontend/src/__tests__/api.test.ts`:

```typescript
import { describe, expect, it, vi } from "vitest";
import { fetchUrdf } from "../api";

describe("fetchUrdf", () => {
  it("returns the parsed URDF response", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        urdf_xml: "<robot/>",
        mesh_base: "/meshes",
        missing_packages: [],
      }),
    });
    const result = await fetchUrdf("ur3", fakeFetch as unknown as typeof fetch);
    expect(fakeFetch).toHaveBeenCalledWith("/api/robots/ur3/urdf");
    expect(result.urdf_xml).toBe("<robot/>");
    expect(result.mesh_base).toBe("/meshes");
  });

  it("throws on a non-ok response", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    await expect(
      fetchUrdf("nope", fakeFetch as unknown as typeof fetch),
    ).rejects.toThrow("404");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- api`
Expected: FAIL — `fetchUrdf` is not exported.

- [ ] **Step 3: Extend `api.ts`**

Append to `web/frontend/src/api.ts`:

```typescript
export interface UrdfResponse {
  urdf_xml: string;
  mesh_base: string;
  missing_packages: string[];
}

export async function fetchUrdf(
  robotId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UrdfResponse> {
  const resp = await fetchImpl(`/api/robots/${robotId}/urdf`);
  if (!resp.ok)
    throw new Error(`fetch /api/robots/${robotId}/urdf failed: ${resp.status}`);
  return (await resp.json()) as UrdfResponse;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- api`
Expected: 2 passed.

- [ ] **Step 5: Commit**

```bash
git add web/frontend/src/api.ts web/frontend/src/__tests__/api.test.ts
git commit -m "feat(web): add fetchUrdf API client"
```

---

## Task 7: Frontend — Viewer3D component

**Files:**
- Create: `web/frontend/src/Viewer3D.tsx`

This component is imperative three.js glue and is verified manually in Task 8 (WebGL does not run in jsdom). No unit test is added for it.

- [ ] **Step 1: Write the component**

`web/frontend/src/Viewer3D.tsx`:

```tsx
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import URDFLoader, { type URDFRobot } from "urdf-loader";
import { resolvePackageUrl } from "./meshUrl";

interface Viewer3DProps {
  urdfXml: string;
  meshBase: string;
}

export function Viewer3D({ urdfXml, meshBase }: Viewer3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const robotRef = useRef<URDFRobot | null>(null);
  const [joints, setJoints] = useState<string[]>([]);
  const [showCollision, setShowCollision] = useState(false);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !urdfXml) return;

    const width = mount.clientWidth || 600;
    const height = mount.clientHeight || 400;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1e1e1e);
    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const dir = new THREE.DirectionalLight(0xffffff, 1.0);
    dir.position.set(1, 1, 1);
    scene.add(dir);

    const camera = new THREE.PerspectiveCamera(50, width / height, 0.01, 100);
    camera.position.set(1, 1, 1);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);

    const loader = new URDFLoader();
    loader.packages = (pkg: string) =>
      resolvePackageUrl(meshBase, `package://${pkg}`);
    loader.parseCollision = true;

    const robot = loader.parse(urdfXml);
    // URDF is Z-up; rotate so Z points up in three.js (Y-up) view.
    robot.rotation.x = -Math.PI / 2;
    scene.add(robot);
    robotRef.current = robot;
    setJoints(
      Object.entries(robot.joints)
        .filter(([, j]) => j.jointType !== "fixed")
        .map(([name]) => name),
    );

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(raf);
      controls.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      robotRef.current = null;
    };
  }, [urdfXml, meshBase]);

  useEffect(() => {
    const robot = robotRef.current;
    if (!robot) return;
    robot.traverse((child) => {
      const c = child as THREE.Object3D & { isURDFCollider?: boolean; isURDFVisual?: boolean };
      if (c.isURDFCollider) c.visible = showCollision;
      if (c.isURDFVisual) c.visible = !showCollision;
    });
  }, [showCollision, joints]);

  const setJoint = (name: string, value: number) => {
    robotRef.current?.setJointValue(name, value);
  };

  return (
    <div>
      <div
        ref={mountRef}
        style={{ width: "100%", height: 400, border: "1px solid #444" }}
      />
      <label>
        <input
          type="checkbox"
          checked={showCollision}
          onChange={(e) => setShowCollision(e.target.checked)}
        />
        Show collision
      </label>
      <div>
        {joints.map((name) => (
          <div key={name}>
            <label>
              {name}
              <input
                type="range"
                min={-Math.PI}
                max={Math.PI}
                step={0.01}
                defaultValue={0}
                onChange={(e) => setJoint(name, Number(e.target.value))}
              />
            </label>
          </div>
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Type-check the component**

Run: `cd web/frontend && npx tsc -b`
Expected: no type errors. If `urdf-loader` ships no bundled types for the `URDFRobot` import, see the fallback in the note below, then re-run.

Fallback if `urdf-loader` types are missing: create `web/frontend/src/urdf-loader.d.ts` with:
```typescript
declare module "urdf-loader" {
  const URDFLoader: any;
  export default URDFLoader;
  export type URDFRobot = any;
}
```
and re-run `npx tsc -b` until clean. Commit this file with Task 7 if created.

- [ ] **Step 3: Commit**

```bash
git add web/frontend/src/Viewer3D.tsx
# include the .d.ts fallback only if you created it:
git add web/frontend/src/urdf-loader.d.ts 2>/dev/null || true
git commit -m "feat(web): add three.js URDF Viewer3D component"
```

---

## Task 8: Frontend — wire selection to the viewer

**Files:**
- Modify: `web/frontend/src/App.tsx`
- Modify: `web/frontend/src/__tests__/App.test.tsx`

- [ ] **Step 1: Update the App test for the selection interaction**

Replace the body of `web/frontend/src/__tests__/App.test.tsx` with:

```tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fetchRobots, fetchUrdf } from "../api";
import { App } from "../App";

vi.mock("../api", () => ({
  fetchRobots: vi.fn(),
  fetchUrdf: vi.fn(),
}));

// Viewer3D pulls in three.js/WebGL which jsdom cannot run; stub it.
vi.mock("../Viewer3D", () => ({
  Viewer3D: ({ urdfXml }: { urdfXml: string }) => (
    <div data-testid="viewer">{urdfXml.length} chars</div>
  ),
}));

describe("App", () => {
  it("renders the robot list from the API", async () => {
    vi.mocked(fetchRobots).mockResolvedValue([
      { id: "ur3", display_name: "UR3", category: "universal_robots" },
      { id: "ur5", display_name: "UR5", category: "universal_robots" },
    ]);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("UR3")).toBeInTheDocument();
    });
    expect(screen.getByText("2 robots")).toBeInTheDocument();
  });

  it("loads the viewer when a robot is selected", async () => {
    vi.mocked(fetchRobots).mockResolvedValue([
      { id: "ur3", display_name: "UR3", category: "universal_robots" },
    ]);
    vi.mocked(fetchUrdf).mockResolvedValue({
      urdf_xml: "<robot/>",
      mesh_base: "/meshes",
      missing_packages: [],
    });

    render(<App />);
    await waitFor(() => expect(screen.getByText("UR3")).toBeInTheDocument());

    fireEvent.click(screen.getByText("UR3"));

    await waitFor(() => {
      expect(screen.getByTestId("viewer")).toBeInTheDocument();
    });
    expect(fetchUrdf).toHaveBeenCalledWith("ur3");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- App`
Expected: FAIL — clicking a robot does nothing; no `viewer` testid appears.

- [ ] **Step 3: Update `App.tsx`**

Replace `web/frontend/src/App.tsx` with:

```tsx
import { useEffect, useState } from "react";
import { fetchRobots, fetchUrdf, type RobotConfig, type UrdfResponse } from "./api";
import { Viewer3D } from "./Viewer3D";

export function App() {
  const [robots, setRobots] = useState<RobotConfig[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [urdf, setUrdf] = useState<UrdfResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    fetchRobots()
      .then(setRobots)
      .catch((e) => setError(String(e)));
  }, []);

  const onSelect = (id: string) => {
    setSelected(id);
    setUrdf(null);
    fetchUrdf(id)
      .then(setUrdf)
      .catch((e) => setError(String(e)));
  };

  if (error) return <p role="alert">{error}</p>;

  return (
    <main>
      <h1>Robot Catalog</h1>
      <p>{robots.length} robots</p>
      <ul>
        {robots.map((r) => (
          <li key={r.id}>
            <button onClick={() => onSelect(r.id)}>{r.display_name}</button>
          </li>
        ))}
      </ul>
      {selected && urdf && (
        <Viewer3D urdfXml={urdf.urdf_xml} meshBase={urdf.mesh_base} />
      )}
    </main>
  );
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd web/frontend && npm test`
Expected: both `App` tests pass, plus `meshUrl` and `api` tests.

- [ ] **Step 5: Build to confirm the toolchain is wired**

Run: `cd web/frontend && npm run build`
Expected: build succeeds, emits `dist/`.

- [ ] **Step 6: Manual smoke (not committed)**

Terminal A (backend):
```bash
cd web/backend && . .venv/bin/activate && \
RDSA_ROBOTS_YAML="$(cd ../.. && pwd)/robot_description_setup_assistant/config/robots.yaml" \
uvicorn rdsa_web.app:app --port 8000
```
Terminal B (frontend dev server, proxies /api and /meshes to :8000):
```bash
cd web/frontend && npm run dev
```
Open the printed localhost URL, click **UR3**, confirm the robot renders and joint sliders move it. Note: the Vite dev proxy in `vite.config.ts` currently proxies only `/api`; for the manual smoke also proxy `/meshes`. Add to the `proxy` block: `"/meshes": "http://127.0.0.1:8000"`. Commit that proxy addition in Step 7.

- [ ] **Step 7: Commit**

```bash
git add web/frontend/src/App.tsx web/frontend/src/__tests__/App.test.tsx web/frontend/vite.config.ts
git commit -m "feat(web): wire robot selection to the 3D viewer"
```

---

## Definition of done (P1)

- `cd web/backend && . .venv/bin/activate && pytest tests/ -v` — all green (ur3 urdf integration test passes or is skipped if `xacro`/`ur_description` absent).
- `cd web/frontend && npm test` — all green (`meshUrl`, `api`, `App`).
- `cd web/frontend && npm run build` — succeeds.
- Manual smoke: selecting a robot renders its URDF in the browser with working orbit + joint sliders + collision toggle.
- Path-traversal guard on `/meshes` is covered by a passing test.

## Notes for the executor

- `urdf-loader` npm package is the gkjohnson loader (`import URDFLoader from "urdf-loader"`). If the published version differs from `^0.12.1`, install the current version and adjust the import only if the API changed.
- The URDF is Z-up; the component rotates the robot `-90°` about X so it stands upright in three.js's Y-up scene.
- `OrbitControls` is imported from `three/examples/jsm/controls/OrbitControls.js` — this path is correct for `three` ESM builds.
- Keep `Viewer3D.tsx` thin: any logic worth testing (URL mapping, fetch) lives in `meshUrl.ts` / `api.ts`, which ARE tested.
- This phase does NOT add rosbridge or live data — that is P3.
