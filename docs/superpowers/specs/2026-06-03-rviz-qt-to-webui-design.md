# Design: Replace RViz + Qt with a Web UI (browse + 3D visualization)

Date: 2026-06-03
Status: Approved design, pending spec review
Author: Shahwaz Khan

## Goal

Replace the Qt Widgets desktop app and its embedded RViz 3D panel with a
browser-based web application. The web UI handles all 2D UI (catalog browse,
filtering, robot selection, specifications) and 3D visualization (URDF render).
RViz, `rviz_common`/`rviz_rendering`, and Qt are removed entirely.

Scope of the tool **now**: browse the robot catalog, filter/select a robot,
visualize its URDF in 3D. Generating an output package (description package,
config, launch files) is **deferred** — the output artifact is TBD and will be
its own future phase once decided.

## Decisions (locked)

| Axis | Decision |
| --- | --- |
| Backend | **Hybrid**: a FastAPI (Python) server owns all app/catalog/config logic and serves the frontend. rosbridge is used only for optional live 3D. The C++ `RobotConfigManager` is retired. |
| Frontend | **React + TypeScript** (Vite). |
| Packaging | **Local server + browser**. `ros2 launch` starts uvicorn; user opens `localhost`. No desktop shell. |
| 3D library | **three.js + `gkjohnson/urdf-loaders`**. |
| 3D data | **Both / toggle**: static client-side posing by default (no ROS runtime); optional live mode over rosbridge when a real robot/sim is running. |
| Feature scope | **Trim / redesign** for web. Drop dead code and fix known bugs during the rewrite. |
| Output artifact | **TBD** — browse + visualize only for now; package generation deferred to a future phase. |

## URDF / mesh / 3D pipeline — chosen approach

**FastAPI resolves and serves; client-side FK.**

- FastAPI shells the `xacro` CLI to resolve a robot's xacro (+ its `xacro_args`)
  into a flat URDF XML string.
- FastAPI serves mesh files over an HTTP static route, resolving `package://`
  references to URLs via `ament_index_python`.
- The browser uses `urdf-loaders` + three.js to fetch the URDF and meshes and
  build the model.
- Static posing: joint sliders drive forward kinematics client-side
  (`urdf-loaders` `setJointValue`). No ROS required.
- Live mode (toggle): roslibjs connects to rosbridge, subscribes to
  `/joint_states` + TF, and drives the same viewer joints.

Rejected alternatives:
- *RSP + rosbridge always*: forces a ROS runtime even for static viewing,
  defeating the main simplification.
- *Server-side glTF conversion*: articulation/joint mapping is fragile and the
  conversion tooling is brittle for per-pose xacro args.

## Architecture

```
ros2 launch  ──►  uvicorn (FastAPI)                      [Python]
                   ├─ /api   catalog + filter + validate + urdf
                   │         (replaces C++ RobotConfigManager)
                   ├─ /meshes  static files (package:// resolver)
                   └─ serves built React SPA
                          │ HTTP / WS
                          ▼
                   Browser (React + TS + three.js)        [no Qt, no RViz]
                          │ optional (live toggle only)
                          ▼
                   rosbridge_suite ◄─ RSP / JSP            [live mode]
```

Retired: all Qt packages, `RVizPanel`, `rviz_common`/`rviz_rendering`/
`rviz_default_plugins`, `qtbase5-dev`.
Kept: `robots.yaml`, robot-description dependency packages, mesh assets.

## Data model

Python pydantic models mirror the existing C++ structs (single source of truth
stays `robots.yaml`):

- `CategoryInfo` — id, display_name, description, manufacturer, website.
- `RobotSpecifications` — degrees_of_freedom, payload_kg, reach_mm, weight_kg,
  repeatability_mm, max_speed_ms, mounting_options, safety_certified,
  collaborative, torque_sensing.
- `RobotConfig` — id, display_name, description, image_path, urdf_package,
  urdf_path, xacro_args, category, specifications, required_packages,
  optional_packages, tags.
- `RobotFilter` — category, min/max payload, min/max reach, degrees_of_freedom,
  collaborative_only, required_tags, search_text.

## API surface (FastAPI)

```
GET  /api/categories            -> [CategoryInfo]
GET  /api/robots                -> [RobotConfig]
POST /api/robots/filter         -> [RobotConfig]      (body: RobotFilter)
GET  /api/robots/{id}           -> RobotConfig
GET  /api/robots/{id}/urdf      -> {urdf_xml, mesh_base, missing_packages[]}
GET  /api/robots/{id}/validate  -> {ok, missing_packages[]}
GET  /meshes/{pkg}/{path}       -> binary mesh (package:// resolver)
```

Filtering may also be done client-side given the small catalog; the endpoint is
the source of truth and the plan decides where filtering runs.

## Frontend structure (React + TS, Vite)

```
App ─ Wizard shell (nav rail; replaces NavigationWidget)
 ├─ StartScreen
 ├─ RobotSelection ─ FilterPanel + RobotCardGrid + DetailPanel (specs)
 │                    └─ Viewer3D (shared)
 └─ (future: Summary / Export — output artifact TBD)

Viewer3D ─ three.js + urdf-loaders + OrbitControls
           + visual/collision toggle + JointSliders + Live toggle

State: Zustand (selected robot, active filter, live-mode flag)
```

## Data flow

1. Boot: React calls `GET /api/categories`, `GET /api/robots`.
2. Filter: filter state → `POST /api/robots/filter` (or client-side) → list.
3. Select: `GET /api/robots/{id}/urdf` → URDF XML + mesh base URL +
   missing-packages list. Browser renders; sliders pose the robot.
4. Live toggle on: roslibjs connects rosbridge, subscribes `/joint_states` + TF,
   drives the viewer joints.

## Testing strategy

- **Python**: pytest catalog parity — load/filter/search/validate produce the
  same results against `robots.yaml` as the current C++ `RobotConfigManager`.
- **Frontend**: Vitest component tests; Playwright e2e
  (filter → select → viewer renders) — Playwright MCP already available.
- **3D**: headless load of each catalog robot's URDF; assert link/joint counts.

## Phasing

Each phase is its own spec → plan → implement cycle.

- **P0 — Scaffold & contracts.** Create the web workspace (FastAPI server +
  Vite/React app). Port the `robots.yaml` loader to a Python `RobotCatalog`.
  Define pydantic schemas. Add a `ros2 launch` entry that starts uvicorn.
  Pytest catalog-parity against the C++ behavior.
- **P1 — 3D viewer (static).** `/api/robots/{id}/urdf` xacro endpoint +
  `/meshes` `package://` resolver. `Viewer3D` component: urdf-loaders, orbit
  controls, visual/collision toggle, joint sliders (client FK). Headless
  URDF-load tests.
- **P2 — Catalog UI.** FilterPanel + RobotCardGrid + DetailPanel + selection →
  viewer + missing-package surfacing. Drop the dead
  `ClickableRobotWidgetWithPalette` duplicate; fix the known bugs (stale config
  dupe, arg-widget crash, null-deref, payload mismatch) during the rewrite.
  Vitest + Playwright e2e.
- **P3 — Live ROS toggle.** Optional rosbridge launch, roslibjs, static↔live
  switch driving joints from `/joint_states` + TF. Two launch profiles:
  app-only (no ROS) and app + ROS.
- **P4 — Wizard shell + retire Qt.** Web wizard shell + StartScreen. **Delete**
  the Qt packages, `RVizPanel`, and the `qtbase5`/`rviz_*` dependencies. Build
  cleanup.
- **P5 — Packaging & docs.** One-command `ros2 launch` start, README, dev
  workflow.
- **P6 (future, TBD) — Output package generation.** Deferred until the output
  artifact is decided. Not in current scope.

## Open items

- **Output artifact (P6)**: what the assistant ultimately generates
  (description package, config, launch files, exported YAML) is undecided.
  Tracked as a future phase; does not block P0–P5.
- **Filtering location**: server-side endpoint vs client-side — decided per
  the P2 plan.
- **Mesh formats**: confirm catalog robots' meshes are web-renderable
  (`.dae`/`.stl`/`.obj` → three.js loaders); flag any `.dae` material edge
  cases during P1.
