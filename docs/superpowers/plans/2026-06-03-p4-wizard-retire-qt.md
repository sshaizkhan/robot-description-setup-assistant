# P4 — Wizard Shell + Retire Qt Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a thin web wizard shell (StartScreen → catalog) and retire all Qt/RViz/MoveIt code: delete the Qt framework, the C++ plugins package, and the CMake meta-package; strip the assistant package to a data-only ament package that just installs `config/robots.yaml`, `resources/`, and the web launch file.

**Architecture:** The web app gains a `StartScreen` gate shown before the catalog. The three Qt-only packages (`robot_description_setup_framework`, `robot_description_core_plugins`, `robot_description_common`) are deleted. `robot_description_setup_assistant` becomes a pure ament_cmake data package (no C++, no Qt, no RViz) that still provides the catalog YAML + images + `webui.launch.py` consumed by the Python backend.

**Tech Stack:** React + Vitest (frontend); ament_cmake data package + colcon (ROS packaging).

---

## What is deleted vs kept

Deleted (Qt/RViz/MoveIt — fully replaced by the web app):
- `robot_description_setup_framework/` (Qt framework + `RVizPanel`).
- `robot_description_core_plugins/` (Qt widgets + C++ `RobotConfigManager` + stale duplicate `config/robots.yaml` + C++ tests).
- `robot_description_common/` (CMake meta-package; only the deleted Qt packages used its macros).
- `robot_description_setup_assistant/src/`, `include/`, `launch/setup_assistant.launch.py` (Qt main app + the RViz launch).

Kept:
- `robot_description_setup_assistant/config/robots.yaml`, `resources/`, `launch/webui.launch.py`.
- Everything under `web/`.

The Python backend reads the catalog via `RDSA_ROBOTS_YAML` (tests) or `ament_index` (runtime) and serves images from the assistant package share — both survive because the package and its data are kept.

## File structure

```
web/frontend/src/
  StartScreen.tsx              # NEW
  App.tsx                      # MODIFY: gate catalog behind StartScreen
  __tests__/
    StartScreen.test.tsx       # NEW
    App.test.tsx               # MODIFY: enter from StartScreen
robot_description_setup_assistant/
  CMakeLists.txt               # REWRITE: data-only ament_cmake
  package.xml                  # REWRITE: drop qt/rviz/framework/plugins/common deps
  launch/setup_assistant.launch.py   # DELETE
  src/ , include/              # DELETE
robot_description_setup_framework/   # DELETE (whole dir)
robot_description_core_plugins/      # DELETE (whole dir)
robot_description_common/            # DELETE (whole dir)
```

---

## Task 1: Frontend — StartScreen wizard gate

**Files:**
- Create: `web/frontend/src/StartScreen.tsx`
- Create: `web/frontend/src/__tests__/StartScreen.test.tsx`
- Modify: `web/frontend/src/App.tsx`
- Modify: `web/frontend/src/__tests__/App.test.tsx`

- [ ] **Step 1: Write the failing StartScreen test**

`web/frontend/src/__tests__/StartScreen.test.tsx`:

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StartScreen } from "../StartScreen";

describe("StartScreen", () => {
  it("shows a title and a begin button", () => {
    render(<StartScreen onBegin={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /browse robots/i })).toBeInTheDocument();
  });

  it("calls onBegin when the button is clicked", () => {
    const onBegin = vi.fn();
    render(<StartScreen onBegin={onBegin} />);
    fireEvent.click(screen.getByRole("button", { name: /browse robots/i }));
    expect(onBegin).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- StartScreen`
Expected: FAIL — cannot find module `../StartScreen`.

- [ ] **Step 3: Write `StartScreen.tsx`**

`web/frontend/src/StartScreen.tsx`:

```tsx
interface StartScreenProps {
  onBegin: () => void;
}

export function StartScreen({ onBegin }: StartScreenProps) {
  return (
    <div className="start-screen">
      <h1>Robot Description Setup Assistant</h1>
      <p>Browse the robot catalog and preview robots in 3D.</p>
      <button type="button" onClick={onBegin}>
        Browse robots
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- StartScreen`
Expected: 2 passed.

- [ ] **Step 5: Gate the catalog in `App.tsx`**

In `web/frontend/src/App.tsx`, add the import:

```tsx
import { StartScreen } from "./StartScreen";
```

Add a `started` state with the other `useState` hooks:

```tsx
  const [started, setStarted] = useState(false);
```

Immediately after `if (error) return ...`, add the start gate:

```tsx
  if (!started) {
    return <StartScreen onBegin={() => setStarted(true)} />;
  }
```

- [ ] **Step 6: Update the App tests to enter from the StartScreen**

In `web/frontend/src/__tests__/App.test.tsx`, add this helper above the `describe` block:

```tsx
function enterCatalog() {
  fireEvent.click(screen.getByRole("button", { name: /browse robots/i }));
}
```

In EACH test, immediately after `render(<App />);`, add `enterCatalog();` before the first `waitFor`. For example the first test becomes:

```tsx
    render(<App />);
    enterCatalog();
    await waitFor(() => expect(screen.getByText("UR3")).toBeInTheDocument());
```

Apply the same `enterCatalog();` insertion to all four tests.

- [ ] **Step 7: Run the full frontend suite + build**

Run: `cd web/frontend && npm test && npm run build`
Expected: all tests pass; build succeeds.

- [ ] **Step 8: Commit**

```bash
git add web/frontend/src/StartScreen.tsx web/frontend/src/App.tsx web/frontend/src/__tests__/StartScreen.test.tsx web/frontend/src/__tests__/App.test.tsx
git commit -m "feat(web): add StartScreen wizard gate before the catalog"
```

---

## Task 2: Strip the assistant package to data-only

**Files:**
- Rewrite: `robot_description_setup_assistant/CMakeLists.txt`
- Rewrite: `robot_description_setup_assistant/package.xml`
- Delete: `robot_description_setup_assistant/src/`, `robot_description_setup_assistant/include/`, `robot_description_setup_assistant/launch/setup_assistant.launch.py`

- [ ] **Step 1: Rewrite `CMakeLists.txt` (data-only)**

Replace `robot_description_setup_assistant/CMakeLists.txt` with:

```cmake
cmake_minimum_required(VERSION 3.10)
project(robot_description_setup_assistant)

find_package(ament_cmake REQUIRED)

# Data-only package: provides the robot catalog, images, and the web UI launch
# file. All Qt/RViz/MoveIt code was removed in favour of the web UI (see web/).
install(DIRECTORY launch DESTINATION share/${PROJECT_NAME})
install(DIRECTORY resources DESTINATION share/${PROJECT_NAME})
install(DIRECTORY config DESTINATION share/${PROJECT_NAME})

ament_package()
```

- [ ] **Step 2: Rewrite `package.xml` (drop Qt/RViz/framework/plugins/common)**

Replace `robot_description_setup_assistant/package.xml` with:

```xml
<?xml version="1.0"?>
<?xml-model href="http://download.ros.org/schema/package_format3.xsd" schematypens="http://www.w3.org/2001/XMLSchema"?>
<package format="3">
  <name>robot_description_setup_assistant</name>
  <version>0.2.0</version>
  <description>Robot catalog data and web UI launch for the Robot Description Setup Assistant</description>
  <maintainer email="sshaizkhan@gmail.com">Shahwaz Khan</maintainer>
  <license>BSD</license>

  <author email="sshaizkhan@gmail.com">Shahwaz Khan</author>

  <buildtool_depend>ament_cmake</buildtool_depend>

  <export>
    <build_type>ament_cmake</build_type>
  </export>
</package>
```

- [ ] **Step 3: Delete the Qt sources and the RViz launch**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant
git rm -r robot_description_setup_assistant/src robot_description_setup_assistant/include
git rm robot_description_setup_assistant/launch/setup_assistant.launch.py
rm -rf robot_description_setup_assistant/launch/__pycache__
```
Expected: the Qt main app sources and the RViz launch are removed; `launch/webui.launch.py`, `config/`, and `resources/` remain.

- [ ] **Step 4: Commit**

```bash
git add robot_description_setup_assistant/CMakeLists.txt robot_description_setup_assistant/package.xml
git commit -m "refactor(assistant): reduce to data-only ament package (drop Qt app)"
```

---

## Task 3: Delete the Qt-only packages

**Files:**
- Delete: `robot_description_setup_framework/`, `robot_description_core_plugins/`, `robot_description_common/`

- [ ] **Step 1: Remove the three packages**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant
git rm -r robot_description_setup_framework robot_description_core_plugins robot_description_common
```
Expected: all three directories are staged for deletion.

- [ ] **Step 2: Confirm no remaining references**

Run:
```bash
grep -rn "robot_description_setup_framework\|robot_description_core_plugins\|robot_description_common" \
  --include=*.xml --include=*.txt --include=*.cmake --include=*.py . \
  | grep -v -E 'build/|install/|docs/|web/'
```
Expected: no output (no source/build file still references the deleted packages). If anything prints, fix it before committing.

- [ ] **Step 3: Commit**

```bash
git commit -m "refactor: delete Qt framework, C++ plugins, and CMake meta package"
```

---

## Task 4: Rebuild + verify

**Files:** none (verification only)

- [ ] **Step 1: Rebuild the data-only package**

Run:
```bash
cd /home/bot/rds_ws
colcon build --merge-install --packages-select robot_description_setup_assistant 2>&1 | tail -5
```
Expected: `Finished <<< robot_description_setup_assistant` with no errors.

- [ ] **Step 2: Verify the catalog + image still resolve from the installed share**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant/web/backend && . .venv/bin/activate
python3 -c "
from ament_index_python.packages import get_package_share_directory as g
from pathlib import Path
s = Path(g('robot_description_setup_assistant'))
print('robots.yaml:', (s/'config/robots.yaml').exists())
print('ur3 image:', (s/'resources/graphics/universal_robots/ur3.png').exists())
print('webui launch:', (s/'launch/webui.launch.py').exists())
"
```
Expected: all three print `True`. (If the env was not re-sourced after the build, run `. /home/bot/rds_ws/install/setup.bash` first.)

- [ ] **Step 3: Verify the web suites are unaffected**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant/web/backend && . .venv/bin/activate && pytest tests/ -q 2>&1 | tail -3
cd ../frontend && npm test 2>&1 | tail -3
```
Expected: backend 43 green; frontend all green.

- [ ] **Step 4: Confirm only the web packages remain as source ROS packages**

Run:
```bash
cd /home/bot/rds_ws/src/robot-description-setup-assistant && ls -d */ | grep -v -E 'web|deps|docs|log|build|install'
```
Expected: only `robot_description_setup_assistant/` remains of the original four.

---

## Definition of done (P4)

- StartScreen gates the catalog; clicking "Browse robots" reveals it; all frontend tests green.
- The three Qt packages and the assistant's Qt sources are deleted; `grep` finds no dangling references.
- `colcon build --packages-select robot_description_setup_assistant` succeeds.
- Catalog YAML, images, and `webui.launch.py` still resolve from the installed share.
- Backend (43) and frontend suites still pass.
- No `qtbase5-dev`, `rviz_*`, or MoveIt dependency remains in any kept `package.xml`.

## Notes for the executor

- This is destructive but fully git-reversible (all deletions are commits on `feat/webui-rewrite`).
- The backend's parity tests read the SOURCE `robots.yaml` via `RDSA_ROBOTS_YAML`, so they pass regardless of the colcon rebuild; the rebuild matters only for the `ament_index` runtime paths (image endpoint + launch).
- Do NOT delete anything under `deps/` (vendored robot descriptions the viewer needs) or `web/`.
- The version bumps to `0.2.0` to mark the package's change of purpose (Qt app → data-only).
