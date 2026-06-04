# P3 — Live ROS Toggle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an optional "Live (ROS)" mode. When off (default), the viewer is posed by the joint sliders (static, no ROS). When on, the browser receives live `/joint_states` from a running ROS graph and drives the same robot joints.

**Architecture deviation from spec (recorded):** The spec named rosbridge_suite + roslibjs for the live path. rosbridge is NOT installed in this environment and cannot be assumed installable. Instead the FastAPI backend hosts a WebSocket (`/ws/joint_states`) backed by an `rclpy` subscriber that relays the latest `/joint_states` as JSON. The browser uses the native `WebSocket` API. This needs no extra ROS package and no `roslib` dependency, and fits the hybrid architecture (the FastAPI server already owns the backend). Same capability, smaller surface.

**Tech Stack:** `rclpy` + `sensor_msgs` + FastAPI WebSocket (backend); native `WebSocket` + React (frontend). All present in the workspace.

---

## Design

- `JointStateRelay` (backend): starts an `rclpy` node on a background executor thread, subscribes `/joint_states`, keeps the latest `{joint_name: position}` dict behind a lock. `start()` is lazy and idempotent — it is only called when a WebSocket client connects, so static mode never touches ROS. `latest()` returns a snapshot.
- `/ws/joint_states` (backend): accepts the socket, lazily `start()`s the relay, then pushes `{"joints": {...}}` every 100 ms. If ROS init fails, it sends one `{"joints": {}, "error": "..."}` frame and keeps the socket alive (static viewer still works).
- Frontend: a pure `parseJointMessage` (tested), a `connectJointStates(url, onJoints, WS?)` client (tested with a mock socket), and a "Live (ROS)" checkbox in `App`. When live, `App` opens the socket, stores the latest joints, and passes them to `Viewer3D`. `Viewer3D` applies live joint values when present and hides the sliders in that mode.

## File structure

```
web/backend/rdsa_web/
  ros_bridge.py            # NEW: joint_state_to_dict + JointStateRelay
  app.py                   # MODIFY: inject relay + /ws/joint_states
web/backend/tests/
  test_ros_bridge.py       # NEW
  test_api.py              # MODIFY: ws test with a fake relay
web/frontend/src/
  liveJoints.ts            # NEW: parseJointMessage
  jointSocket.ts           # NEW: connectJointStates
  Viewer3D.tsx             # MODIFY: optional liveJoints prop
  App.tsx                  # MODIFY: Live toggle + socket wiring
  vite.config.ts           # MODIFY: proxy /ws (websocket)
  __tests__/
    liveJoints.test.ts     # NEW
    jointSocket.test.ts    # NEW
    App.test.tsx           # MODIFY: live toggle opens a socket
```

---

## Task 1: Backend — JointStateRelay

**Files:**
- Create: `web/backend/rdsa_web/ros_bridge.py`
- Create: `web/backend/tests/test_ros_bridge.py`

- [ ] **Step 1: Write the failing test (pure mapping only — no ROS needed)**

`web/backend/tests/test_ros_bridge.py`:

```python
from rdsa_web.ros_bridge import JointStateRelay, joint_state_to_dict


def test_joint_state_to_dict_zips_names_and_positions():
    assert joint_state_to_dict(["a", "b"], [0.5, 1.0]) == {"a": 0.5, "b": 1.0}


def test_joint_state_to_dict_truncates_to_shortest():
    assert joint_state_to_dict(["a", "b"], [0.5]) == {"a": 0.5}


def test_relay_latest_is_empty_before_start():
    relay = JointStateRelay()
    assert relay.latest() == {}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_ros_bridge.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rdsa_web.ros_bridge'`.

- [ ] **Step 3: Write the module**

`web/backend/rdsa_web/ros_bridge.py`:

```python
"""Relay ROS /joint_states to the web layer via rclpy.

rclpy is imported lazily inside start() so that importing this module (and
running static-mode code) never requires a ROS environment.
"""
from __future__ import annotations

import threading
from typing import Iterable


def joint_state_to_dict(
    names: Iterable[str], positions: Iterable[float]
) -> dict[str, float]:
    return {name: float(pos) for name, pos in zip(names, positions)}


class JointStateRelay:
    def __init__(self, topic: str = "/joint_states") -> None:
        self._topic = topic
        self._latest: dict[str, float] = {}
        self._lock = threading.Lock()
        self._node = None
        self._executor = None
        self._thread: threading.Thread | None = None
        self._started = False

    def start(self) -> None:
        if self._started:
            return
        import rclpy
        from rclpy.executors import SingleThreadedExecutor
        from sensor_msgs.msg import JointState

        if not rclpy.ok():
            rclpy.init()
        self._node = rclpy.create_node("rdsa_joint_relay")

        def _cb(msg) -> None:
            with self._lock:
                self._latest = joint_state_to_dict(msg.name, msg.position)

        self._node.create_subscription(JointState, self._topic, _cb, 10)
        self._executor = SingleThreadedExecutor()
        self._executor.add_node(self._node)
        self._thread = threading.Thread(target=self._executor.spin, daemon=True)
        self._thread.start()
        self._started = True

    def latest(self) -> dict[str, float]:
        with self._lock:
            return dict(self._latest)

    def stop(self) -> None:
        if self._executor is not None:
            self._executor.shutdown()
        if self._node is not None:
            self._node.destroy_node()
        self._started = False
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_ros_bridge.py -v`
Expected: 3 passed.

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/ros_bridge.py web/backend/tests/test_ros_bridge.py
git commit -m "feat(web): add rclpy JointStateRelay for live mode"
```

---

## Task 2: Backend — /ws/joint_states endpoint

**Files:**
- Modify: `web/backend/rdsa_web/app.py`
- Modify: `web/backend/tests/test_api.py`

- [ ] **Step 1: Write the failing WebSocket test (uses a fake relay — no ROS)**

Append to `web/backend/tests/test_api.py`:

```python
def test_ws_joint_states_streams_relay_snapshot():
    from rdsa_web.app import create_app
    from rdsa_web.catalog import RobotCatalog

    class FakeRelay:
        started = False

        def start(self):
            self.started = True

        def latest(self):
            return {"shoulder_pan_joint": 0.5}

    relay = FakeRelay()
    app = create_app(catalog=RobotCatalog.from_file(ROBOTS_YAML), relay=relay)
    client = TestClient(app)
    with client.websocket_connect("/ws/joint_states") as ws:
        msg = ws.receive_json()
    assert relay.started is True
    assert msg["joints"] == {"shoulder_pan_joint": 0.5}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_api.py -k ws_joint -v`
Expected: FAIL — `create_app` has no `relay` param / no `/ws/joint_states` route.

- [ ] **Step 3: Modify `app.py`**

Add imports at the top of `web/backend/rdsa_web/app.py` (after the existing `from fastapi...` lines):

```python
import asyncio

from fastapi import WebSocket, WebSocketDisconnect

from .ros_bridge import JointStateRelay
```

Change the `create_app` signature and add the relay default at the top of the function:

```python
def create_app(catalog: RobotCatalog | None = None, relay=None) -> FastAPI:
    app = FastAPI(title="RDSA Web", version="0.1.0")
    catalog = catalog or _default_catalog()
    relay = relay if relay is not None else JointStateRelay()
```

Add this WebSocket route immediately before `return app`:

```python
    @app.websocket("/ws/joint_states")
    async def ws_joint_states(ws: WebSocket) -> None:
        await ws.accept()
        try:
            relay.start()
        except Exception as exc:  # ROS unavailable: keep socket alive, no joints
            await ws.send_json({"joints": {}, "error": str(exc)})
        try:
            while True:
                await ws.send_json({"joints": relay.latest()})
                await asyncio.sleep(0.1)
        except WebSocketDisconnect:
            return
```

- [ ] **Step 4: Run the full backend suite**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/ -q`
Expected: all pass (39 prior + 3 ros_bridge + 1 ws = 43).

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(web): add /ws/joint_states live relay endpoint"
```

---

## Task 3: Frontend — parseJointMessage + connectJointStates

**Files:**
- Create: `web/frontend/src/liveJoints.ts`
- Create: `web/frontend/src/jointSocket.ts`
- Create: `web/frontend/src/__tests__/liveJoints.test.ts`
- Create: `web/frontend/src/__tests__/jointSocket.test.ts`

- [ ] **Step 1: Write the failing liveJoints test**

`web/frontend/src/__tests__/liveJoints.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { parseJointMessage } from "../liveJoints";

describe("parseJointMessage", () => {
  it("extracts the joints map", () => {
    expect(parseJointMessage('{"joints":{"a":0.5,"b":1}}')).toEqual({
      a: 0.5,
      b: 1,
    });
  });

  it("returns an empty map when joints are absent", () => {
    expect(parseJointMessage('{"error":"no ros"}')).toEqual({});
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- liveJoints`
Expected: FAIL — cannot find module `../liveJoints`.

- [ ] **Step 3: Write `liveJoints.ts`**

`web/frontend/src/liveJoints.ts`:

```typescript
export interface JointStateMessage {
  joints?: Record<string, number>;
  error?: string;
}

export function parseJointMessage(data: string): Record<string, number> {
  const msg = JSON.parse(data) as JointStateMessage;
  return msg.joints ?? {};
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- liveJoints`
Expected: 2 passed.

- [ ] **Step 5: Write the failing jointSocket test**

`web/frontend/src/__tests__/jointSocket.test.ts`:

```typescript
import { describe, expect, it, vi } from "vitest";
import { connectJointStates } from "../jointSocket";

class MockSocket {
  url: string;
  onmessage: ((e: { data: string }) => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
  }
  close() {
    this.closed = true;
  }
}

describe("connectJointStates", () => {
  it("parses messages and forwards joints", () => {
    const onJoints = vi.fn();
    let made: MockSocket | null = null;
    const factory = ((url: string) => {
      made = new MockSocket(url);
      return made;
    }) as unknown as typeof WebSocket;

    const close = connectJointStates("ws://x/ws/joint_states", onJoints, factory);
    made!.onmessage?.({ data: '{"joints":{"a":0.5}}' });
    expect(onJoints).toHaveBeenCalledWith({ a: 0.5 });

    close();
    expect(made!.closed).toBe(true);
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `cd web/frontend && npm test -- jointSocket`
Expected: FAIL — cannot find module `../jointSocket`.

- [ ] **Step 7: Write `jointSocket.ts`**

`web/frontend/src/jointSocket.ts`:

```typescript
import { parseJointMessage } from "./liveJoints";

/**
 * Connect to the live joint-state WebSocket. Calls `onJoints` with each parsed
 * joint map. Returns a function that closes the socket.
 */
export function connectJointStates(
  url: string,
  onJoints: (joints: Record<string, number>) => void,
  WS: typeof WebSocket = WebSocket,
): () => void {
  const ws = new WS(url);
  ws.onmessage = (e: MessageEvent) => onJoints(parseJointMessage(e.data));
  return () => ws.close();
}
```

- [ ] **Step 8: Run test to verify it passes**

Run: `cd web/frontend && npm test -- jointSocket liveJoints`
Expected: all pass.

- [ ] **Step 9: Commit**

```bash
git add web/frontend/src/liveJoints.ts web/frontend/src/jointSocket.ts web/frontend/src/__tests__/liveJoints.test.ts web/frontend/src/__tests__/jointSocket.test.ts
git commit -m "feat(web): add live joint-state socket client"
```

---

## Task 4: Frontend — Viewer3D live joints + App toggle

**Files:**
- Modify: `web/frontend/src/Viewer3D.tsx`
- Modify: `web/frontend/src/App.tsx`
- Modify: `web/frontend/src/vite.config.ts`
- Modify: `web/frontend/src/__tests__/App.test.tsx`

- [ ] **Step 1: Add an optional `liveJoints` prop to `Viewer3D`**

In `web/frontend/src/Viewer3D.tsx`, change the props interface and signature:

```tsx
interface Viewer3DProps {
  urdfXml: string;
  meshBase: string;
  liveJoints?: Record<string, number> | null;
}

export function Viewer3D({ urdfXml, meshBase, liveJoints }: Viewer3DProps) {
```

Add this effect after the existing collision-toggle effect (applies live joint values when present):

```tsx
  useEffect(() => {
    const robot = robotRef.current;
    if (!robot || !liveJoints) return;
    for (const [name, value] of Object.entries(liveJoints)) {
      robot.setJointValue(name, value);
    }
  }, [liveJoints]);
```

Replace the joint-sliders block at the end of the return with a conditional that hides sliders in live mode:

```tsx
      {liveJoints ? (
        <p className="live-note">Live ROS joint states</p>
      ) : (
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
      )}
```

- [ ] **Step 2: Update the App test for the live toggle**

Add this mock near the other `vi.mock` calls in `web/frontend/src/__tests__/App.test.tsx`:

```tsx
vi.mock("../jointSocket", () => ({
  connectJointStates: vi.fn(() => vi.fn()),
}));
```

Add this test inside the `describe("App", ...)` block:

```tsx
  it("opens a live joint socket when Live is toggled on", async () => {
    const { connectJointStates } = await import("../jointSocket");
    vi.mocked(fetchRobots).mockResolvedValue(robots);
    vi.mocked(fetchCategories).mockResolvedValue([]);
    vi.mocked(fetchUrdf).mockResolvedValue({
      urdf_xml: "<robot/>",
      mesh_base: "/meshes",
      missing_packages: [],
    });
    vi.mocked(fetchValidation).mockResolvedValue({ ok: true, missing_packages: [] });

    render(<App />);
    await waitFor(() => expect(screen.getByText("UR3")).toBeInTheDocument());
    fireEvent.click(screen.getByText("UR3"));
    await waitFor(() => expect(screen.getByTestId("viewer")).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText("Live (ROS)"));
    expect(connectJointStates).toHaveBeenCalled();
  });
```

Also update the `Viewer3D` stub in this file to ignore the new prop (no change needed if it only reads `urdfXml`).

- [ ] **Step 3: Run the App test to verify the new case fails**

Run: `cd web/frontend && npm test -- App`
Expected: the new "Live" test FAILS — no "Live (ROS)" control yet.

- [ ] **Step 4: Wire the toggle into `App.tsx`**

In `web/frontend/src/App.tsx`, add the import:

```tsx
import { connectJointStates } from "./jointSocket";
```

Add state and effect inside `App` (after the existing `useState` hooks):

```tsx
  const [live, setLive] = useState(false);
  const [liveJoints, setLiveJoints] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    if (!live || !selectedId) {
      setLiveJoints(null);
      return;
    }
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const url = `${proto}://${window.location.host}/ws/joint_states`;
    const close = connectJointStates(url, setLiveJoints);
    return close;
  }, [live, selectedId]);
```

In the JSX, add the Live checkbox in the header and pass `liveJoints` to the viewer. Replace the header and the viewer line:

```tsx
      <header className="app-header">
        <h1>Robot Description Setup Assistant</h1>
        <label className="live-toggle">
          <input
            type="checkbox"
            checked={live}
            onChange={(e) => setLive(e.target.checked)}
          />
          Live (ROS)
        </label>
      </header>
```

```tsx
          {selectedId && urdf && (
            <Viewer3D
              urdfXml={urdf.urdf_xml}
              meshBase={urdf.mesh_base}
              liveJoints={live ? liveJoints : null}
            />
          )}
```

- [ ] **Step 5: Add the `/ws` proxy in `vite.config.ts`**

In `web/frontend/vite.config.ts`, extend the proxy block:

```typescript
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/meshes": "http://127.0.0.1:8000",
      "/ws": { target: "ws://127.0.0.1:8000", ws: true },
    },
  },
```

- [ ] **Step 6: Run the full frontend suite + build**

Run: `cd web/frontend && npm test && npm run build`
Expected: all tests pass; build succeeds.

- [ ] **Step 7: Commit**

```bash
git add web/frontend/src/Viewer3D.tsx web/frontend/src/App.tsx web/frontend/vite.config.ts web/frontend/src/__tests__/App.test.tsx
git commit -m "feat(web): add Live (ROS) toggle driving viewer joints"
```

---

## Task 5: Live end-to-end smoke (scripted, not committed)

**Files:** none (verification only)

- [ ] **Step 1: Verify the relay receives real ROS joint states**

This proves the rclpy relay path without a browser. Start the backend, publish a `/joint_states` message, and read the relay snapshot via a short WebSocket client.

Run:
```bash
cd web/backend && . .venv/bin/activate
RDSA_ROBOTS_YAML="$(cd ../.. && pwd)/robot_description_setup_assistant/config/robots.yaml" \
  uvicorn rdsa_web.app:app --port 8000 >/tmp/rdsa_be.log 2>&1 &
BE=$!
# publish joint states at 5 Hz in the background
ros2 topic pub -r 5 /joint_states sensor_msgs/msg/JointState \
  '{name: ["shoulder_pan_joint"], position: [1.23]}' >/dev/null 2>&1 &
PUB=$!
sleep 3
python3 - <<'PY'
import asyncio, json, websockets
async def main():
    async with websockets.connect("ws://127.0.0.1:8000/ws/joint_states") as ws:
        # read a few frames; the relay should pick up the published value
        for _ in range(15):
            msg = json.loads(await ws.recv())
            if msg["joints"].get("shoulder_pan_joint"):
                print("LIVE OK:", msg["joints"]); return
        print("NO JOINTS RECEIVED:", msg)
asyncio.run(main())
PY
kill $PUB $BE 2>/dev/null
```
Expected: prints `LIVE OK: {'shoulder_pan_joint': 1.23}` (value may differ slightly). If it prints `NO JOINTS RECEIVED`, the relay/topic wiring is wrong — stop and debug before declaring P3 done.

---

## Definition of done (P3)

- `cd web/backend && . .venv/bin/activate && pytest tests/ -q` — all green (43).
- `cd web/frontend && npm test` — all green (incl. liveJoints, jointSocket, App live toggle).
- `cd web/frontend && npm run build` — succeeds.
- Scripted live smoke (Task 5) prints `LIVE OK` with the published joint value.
- Static mode unchanged and requires no ROS (relay only starts on WebSocket connect).

## Notes for the executor

- The relay starts ROS lazily on first WebSocket connect; importing `ros_bridge` or running any static-mode test must not require ROS.
- `rclpy.init()` is global; the relay guards with `rclpy.ok()` and never calls `rclpy.shutdown()` (other components may use rclpy).
- This phase uses a FastAPI WebSocket relay instead of rosbridge (recorded deviation); P5 launch docs should mention live mode needs a ROS graph publishing `/joint_states` (e.g. a running `robot_state_publisher` + `joint_state_publisher`, sim, or hardware).
