# Architecture — and where C++ fits

## TL;DR

**The web UI has no C++ backend.** The original C++ / Qt / RViz / MoveIt
desktop application was *removed* and replaced by:

- a **Python** backend (FastAPI) — the API server, and
- a **TypeScript/React** frontend (three.js + urdf-loader) — the page.

There is **no C++ in the request path** of the web UI. Nothing the browser
does, and nothing the API server does to answer it, calls into C++. The
whole point of this rewrite was to retire the C++/Qt/RViz/MoveIt stack.

So the short answer to "how is C++ playing a role in this web UI" is:
**it isn't.** The sections below explain what the C++ used to do, what
replaced each piece, and the only places where ROS/compiled packages are
still *touched* (as data, not as a C++ API).

---

## What there used to be (now deleted)

The repo previously contained four ROS 2 packages built with C++/CMake:

| Package | Role (C++) |
| --- | --- |
| `robot_description_setup_assistant` | Qt main window / app entry (`main.cpp`, `setup_assistant_widget.cpp`) |
| `robot_description_setup_framework` | Qt framework + `RVizPanel` (embedded RViz for the 3D view) |
| `robot_description_core_plugins` | Qt widgets + `RobotConfigManager` (C++ class that loaded `robots.yaml`, filtered/searched, validated packages) |
| `robot_description_common` | CMake helper/meta package |

The desktop app was a Qt window: a left nav, a robot catalog grid (Qt widgets),
and an embedded **RViz** render panel that showed the robot's URDF using the
MoveIt `RobotStateDisplay`. `RobotConfigManager` (C++) was the "backend" —
it read the YAML catalog and answered filter/search/validation in-process.

All four packages, plus the Qt sources of the assistant package, were **deleted**
in the rewrite (commits on `feat/webui-rewrite`, phase "P4 — retire Qt"). The
assistant package was reduced to a **data-only** ament package that ships
`config/robots.yaml`, `resources/` (images), and `launch/webui.launch.py`.

Run `git log --oneline master..HEAD -- robot_description_core_plugins` etc. to
see the removals, or `git show 7c41925 --stat` style on the P4 commits.

## What replaced each C++ piece

| Old (C++) | New |
| --- | --- |
| `RobotConfigManager` — load `robots.yaml`, filter, search, validate packages | `web/backend/rdsa_web/catalog.py` + `validation.py` (**Python**) |
| Qt catalog/filter/spec widgets | React components (`FilterPanel`, `RobotGrid`, `DetailPanel`, `Select`, …) — **TypeScript** |
| `RVizPanel` — embedded RViz, MoveIt `RobotStateDisplay` for 3D | `Viewer3D.tsx` — **three.js + urdf-loader** in the browser |
| Qt main window / app shell | FastAPI app (`app.py`) serving a React SPA |
| MoveIt URDF/SRDF model loading | `urdf.py` shelling out to the `xacro` CLI |

---

## Current architecture

```
ros2 launch / web/run.sh
        │
        ▼
 uvicorn  ──►  FastAPI app  (web/backend/rdsa_web/, PYTHON)
                 ├─ /api/...        catalog, filter, validate, urdf, image, package
                 ├─ /meshes/...     robot mesh files (package:// resolved)
                 ├─ /ws/joint_states  live ROS joint relay (rclpy)
                 └─ /               the built React SPA (static files)
                        │ HTTP + WebSocket (JSON / binary)
                        ▼
                 Browser  (web/frontend/, REACT + three.js + urdf-loader)
                        │ optional, only in "Live (ROS)" mode
                        ▼
                 ROS 2 graph  (a node publishing /joint_states)
```

Two processes own everything: **uvicorn (Python)** and the **browser (JS)**.
No C++ process is involved.

### How the frontend connects to the backend

Plain HTTP/WebSocket to the same FastAPI server. The client functions live in
`web/frontend/src/api.ts` and `jointSocket.ts`:

| Frontend call | HTTP | Backend handler (`app.py`) | Backend logic |
| --- | --- | --- | --- |
| `fetchRobots()` | `GET /api/robots` | `robots()` | `catalog.get_all_robots()` |
| `fetchCategories()` | `GET /api/categories` | `categories()` | `catalog.get_categories()` |
| `filterRobots(f)` | `POST /api/robots/filter` | `filter_robots()` | `catalog.filter_robots()` |
| `fetchUrdf(id)` | `GET /api/robots/{id}/urdf` | `robot_urdf()` | `urdf.resolve_urdf()` (runs `xacro`) |
| (mesh loads) | `GET /meshes/{pkg}/{path}` | `mesh()` | `meshes.resolve_mesh_path()` |
| `imageUrl(id)` | `GET /api/robots/{id}/image` | `robot_image()` | serves catalog PNG |
| `fetchValidation(id)` | `GET /api/robots/{id}/validate` | `validate()` | `validation.get_missing_packages()` |
| `packageUrl(id)` | `GET /api/robots/{id}/package` | `robot_package()` | `package_gen.build_package_zip()` |
| `connectJointStates()` | `WS /ws/joint_states` | `ws_joint_states()` | `ros_bridge.JointStateRelay` |

In dev mode (`npm run dev`) Vite proxies `/api`, `/meshes`, `/ws` to the
backend; in production the same FastAPI process serves the built SPA at `/`.

### How the backend connects to ROS (this is where ROS — not C++ — is touched)

The Python backend uses ROS **Python** tooling only:

1. **Package paths** — `ament_index_python.get_package_share_directory(...)`
   to locate `robots.yaml`, robot images, and mesh files. (Python API.)
2. **URDF** — `urdf.resolve_urdf()` runs the **`xacro` CLI** (a Python tool)
   as a subprocess to expand a robot's `*.xacro` into URDF XML, which is sent
   to the browser as text. urdf-loader renders it client-side.
3. **Meshes** — the `/meshes/{pkg}/{rel}` route reads mesh files (`.dae`/`.stl`)
   straight off disk from the description package's `share/` dir and streams
   them to the browser (traversal-guarded). The browser does the 3D.
4. **Live joints** — `ros_bridge.JointStateRelay` is an **`rclpy`** (Python ROS
   client) node that subscribes to `/joint_states` and relays the latest values
   over the WebSocket. Only active when you flip "Live (ROS)".

None of these is a C++ call. `xacro`, `ament_index_python`, and `rclpy` are
Python.

### Example: what happens when you click a robot card

1. Browser → `GET /api/robots/ur3/urdf`.
2. FastAPI `robot_urdf()` → `urdf.resolve_urdf()` → subprocess `xacro ur.urdf.xacro ur_type:=ur3` → URDF XML string. Returns `{urdf_xml, mesh_base:"/meshes", missing_packages, error}`.
3. Browser `Viewer3D` parses the URDF with `urdf-loader`; for each `package://pkg/...` mesh it requests `GET /meshes/pkg/...`; the backend streams the `.dae`/`.stl`.
4. three.js renders the robot. Joint sliders / "Randomize" pose it locally; "Live (ROS)" instead drives joints from the `/ws/joint_states` relay.

---

## The only compiled/ROS code still in the picture

The robot **description packages** (`ur_description`, the KUKA packages under
`deps/`) are ROS packages and are built with colcon. But the web UI consumes
only their **data** — the xacro/URDF files and the mesh files — via the `xacro`
CLI and plain file reads. It never links against or calls any C++ symbol from
them. They could be pure-data packages and nothing here would change.

The generated **bringup package** you can download (`<id>_bringup`) is an
ament_cmake package, but it contains no C++ either — just a `launch/view.launch.py`
that starts `robot_state_publisher` + `joint_state_publisher_gui` (standard ROS
nodes) on the robot's xacro.

## Summary

- **Frontend:** React + three.js (TypeScript), in the browser.
- **Backend:** FastAPI (Python). Talks to ROS via `ament_index_python`, the
  `xacro` CLI, file serving, and an `rclpy` `/joint_states` relay.
- **C++:** none in the web UI. The old C++/Qt/RViz/MoveIt app was the thing this
  rewrite removed.
