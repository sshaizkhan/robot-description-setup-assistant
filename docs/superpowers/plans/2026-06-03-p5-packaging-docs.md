# P5 — Packaging & Docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the app runnable as one local server + browser: the FastAPI backend optionally serves the built React SPA, a one-command run script builds the frontend and launches the server, the ROS launch file forwards the SPA path, and a README documents dev + prod workflows and live mode.

**Architecture:** `create_app` gains an optional `frontend_dist` (env `RDSA_FRONTEND_DIST`). When the directory exists, the app mounts it as a static SPA at `/` AFTER all `/api`, `/meshes`, `/ws` routes (so the API wins). When absent (tests, API-only dev), nothing is mounted. A `web/run.sh` builds the frontend and starts uvicorn with the env pointed at `dist/`.

**Tech Stack:** FastAPI `StaticFiles`; bash; existing stack.

---

## File structure

```
web/backend/rdsa_web/app.py        # MODIFY: optional SPA static mount
web/backend/tests/test_api.py      # MODIFY: SPA mount test (tmp dir)
web/run.sh                         # NEW: build frontend + serve (one command)
robot_description_setup_assistant/launch/webui.launch.py  # MODIFY: forward RDSA_FRONTEND_DIST
README.md                          # NEW: project README (web UI)
```

---

## Task 1: Backend — optionally serve the built SPA

**Files:**
- Modify: `web/backend/rdsa_web/app.py`
- Modify: `web/backend/tests/test_api.py`

- [ ] **Step 1: Write the failing tests**

Append to `web/backend/tests/test_api.py`:

```python
def test_serves_spa_when_dist_exists(tmp_path):
    from rdsa_web.app import create_app
    from rdsa_web.catalog import RobotCatalog

    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>spa</title>")

    app = create_app(
        catalog=RobotCatalog.from_file(ROBOTS_YAML), frontend_dist=str(dist)
    )
    client = TestClient(app)
    resp = client.get("/")
    assert resp.status_code == 200
    assert "spa" in resp.text


def test_api_still_wins_over_spa_mount(tmp_path):
    from rdsa_web.app import create_app
    from rdsa_web.catalog import RobotCatalog

    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("spa")

    app = create_app(
        catalog=RobotCatalog.from_file(ROBOTS_YAML), frontend_dist=str(dist)
    )
    client = TestClient(app)
    assert len(client.get("/api/robots").json()) == 20


def test_no_spa_mount_without_dist():
    # The default app (no dist) returns 404 at / — API-only mode is intact.
    resp = _client().get("/")
    assert resp.status_code == 404
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_api.py -k spa -v`
Expected: FAIL — `create_app` has no `frontend_dist` param.

- [ ] **Step 3: Modify `app.py`**

Add the import near the other fastapi imports in `web/backend/rdsa_web/app.py`:

```python
from fastapi.staticfiles import StaticFiles
```

Change the signature and resolve the default from the environment:

```python
def create_app(catalog: RobotCatalog | None = None, relay=None, frontend_dist=None) -> FastAPI:
    app = FastAPI(title="RDSA Web", version="0.1.0")
    catalog = catalog or _default_catalog()
    relay = relay if relay is not None else JointStateRelay()
    frontend_dist = frontend_dist or os.environ.get("RDSA_FRONTEND_DIST")
```

Immediately before `return app` (after the WebSocket route), mount the SPA when present:

```python
    if frontend_dist and Path(frontend_dist).is_dir():
        app.mount("/", StaticFiles(directory=frontend_dist, html=True), name="spa")
```

- [ ] **Step 4: Run the full backend suite**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/ -q`
Expected: all pass (43 prior + 3 new = 46).

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(web): optionally serve the built SPA via RDSA_FRONTEND_DIST"
```

---

## Task 2: One-command run script

**Files:**
- Create: `web/run.sh`

- [ ] **Step 1: Write the script**

`web/run.sh`:

```bash
#!/usr/bin/env bash
# Build the frontend and serve the whole app (API + SPA) from one FastAPI server.
#
# Usage: web/run.sh [host] [port]
#   Requires: the rdsa-web venv at web/backend/.venv, npm, and a sourced ROS env
#   (or RDSA_ROBOTS_YAML pointing at config/robots.yaml).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${1:-127.0.0.1}"
PORT="${2:-8000}"

echo "[run] building frontend..."
( cd "$HERE/frontend" && npm install && npm run build )

echo "[run] starting backend on http://$HOST:$PORT ..."
cd "$HERE/backend"
# shellcheck disable=SC1091
. .venv/bin/activate
export RDSA_FRONTEND_DIST="$HERE/frontend/dist"
exec uvicorn rdsa_web.app:app --host "$HOST" --port "$PORT"
```

- [ ] **Step 2: Make it executable**

Run: `chmod +x web/run.sh`

- [ ] **Step 3: Smoke the script briefly (not committed beyond the script)**

Run (requires `RDSA_ROBOTS_YAML` set or ROS sourced):
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant
RDSA_ROBOTS_YAML="$(pwd)/robot_description_setup_assistant/config/robots.yaml" \
  bash -c 'web/run.sh 127.0.0.1 8142 >/tmp/run.log 2>&1 &' ; sleep 12
curl -s -o /dev/null -w "spa /: %{http_code}\n" localhost:8142/
curl -s -o /dev/null -w "api: %{http_code}\n" localhost:8142/api/robots
pkill -f "uvicorn rdsa_web.app:app" 2>/dev/null || true
```
Expected: `spa /: 200` and `api: 200`.

- [ ] **Step 4: Commit**

```bash
git add web/run.sh
git commit -m "feat(web): add one-command build-and-serve script"
```

---

## Task 3: ROS launch forwards the SPA path + README

**Files:**
- Modify: `robot_description_setup_assistant/launch/webui.launch.py`
- Create: `README.md`

- [ ] **Step 1: Forward RDSA_FRONTEND_DIST in the launch file**

In `robot_description_setup_assistant/launch/webui.launch.py`, replace the `additional_env` line of the `ExecuteProcess` with one that also forwards the SPA dir when set in the environment:

```python
            additional_env={
                "RDSA_ROBOTS_YAML": robots_yaml,
                **(
                    {"RDSA_FRONTEND_DIST": os.environ["RDSA_FRONTEND_DIST"]}
                    if os.environ.get("RDSA_FRONTEND_DIST")
                    else {}
                ),
            },
```

- [ ] **Step 2: Verify the launch file still parses**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant && . web/backend/.venv/bin/activate
python3 -c "import importlib.util as u; s=u.spec_from_file_location('w','robot_description_setup_assistant/launch/webui.launch.py'); m=u.module_from_spec(s); s.loader.exec_module(m); print('actions:', len(m.generate_launch_description().entities))"
```
Expected: `actions: 3`.

- [ ] **Step 3: Write the README**

`README.md`:

```markdown
# Robot Description Setup Assistant (Web UI)

Browse a catalog of robots, filter by specs, and preview each robot's URDF in
3D — all in the browser. The legacy Qt + RViz desktop app has been replaced by
a FastAPI backend and a React + three.js frontend.

## Architecture

```
ros2 launch ──► uvicorn (FastAPI)            [Python]
                 ├─ /api      catalog + filter + validate + urdf
                 ├─ /meshes   package:// mesh files (traversal-guarded)
                 ├─ /ws/joint_states   live ROS joint relay (rclpy)
                 └─ /          built React SPA (when RDSA_FRONTEND_DIST set)
                        │ HTTP / WS
                        ▼
                 Browser (React + three.js + urdf-loader)
```

The robot catalog is `robot_description_setup_assistant/config/robots.yaml`.

## Prerequisites

- ROS 2 Humble sourced (`. /opt/ros/humble/setup.bash`) and this workspace
  built (`colcon build`) + sourced (`. install/setup.bash`).
- Python venv for the backend (uses system site-packages for `rclpy`, `xacro`,
  `ament_index_python`):
  ```bash
  cd web/backend
  uv venv --system-site-packages --python 3.10 .venv   # or python3 -m venv
  . .venv/bin/activate && uv pip install -e ".[dev]"    # or pip install -e ".[dev]"
  ```
- Node.js + npm for the frontend.

## Run (production: one server, one command)

```bash
web/run.sh                 # builds the frontend, serves API + SPA on :8000
# then open http://127.0.0.1:8000
```

Or via ROS, after building the frontend (`cd web/frontend && npm run build`) and
exporting the dist path:

```bash
export RDSA_FRONTEND_DIST="$PWD/web/frontend/dist"
ros2 launch robot_description_setup_assistant webui.launch.py
```

## Develop

Two terminals (hot-reload frontend, proxied to the backend):

```bash
# terminal 1 — backend API
cd web/backend && . .venv/bin/activate
RDSA_ROBOTS_YAML="$PWD/../../robot_description_setup_assistant/config/robots.yaml" \
  uvicorn rdsa_web.app:app --port 8000

# terminal 2 — frontend dev server (proxies /api, /meshes, /ws to :8000)
cd web/frontend && npm run dev
```

## Live (ROS) mode

Static posing (joint sliders) needs no ROS. The "Live (ROS)" toggle subscribes
to `/joint_states` over a WebSocket relay; it requires a running ROS graph
publishing that topic (a sim, hardware, or `robot_state_publisher` +
`joint_state_publisher`).

## Tests

```bash
cd web/backend && . .venv/bin/activate && pytest          # backend
cd web/frontend && npm test                               # frontend
```
```

- [ ] **Step 4: Commit**

```bash
git add robot_description_setup_assistant/launch/webui.launch.py README.md
git commit -m "docs(web): forward SPA dir in launch and add README"
```

---

## Definition of done (P5)

- `cd web/backend && . .venv/bin/activate && pytest tests/ -q` — all green (46).
- `web/run.sh` builds the frontend and serves API + SPA; `/` returns 200 (SPA) and `/api/robots` returns 20.
- `webui.launch.py` parses (3 actions) and forwards `RDSA_FRONTEND_DIST` when set.
- README documents prerequisites, prod run, dev workflow, live mode, and tests.

## Notes for the executor

- The SPA mount MUST be added after all API/ws routes so `/api`, `/meshes`, `/ws` are matched first (Starlette checks routes before the `/` mount).
- `web/frontend/dist` is gitignored (P0); `run.sh` rebuilds it, so the smoke step needs npm.
- Keep the API-only default (no dist) working — tests and the dev proxy depend on it.
