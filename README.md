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
