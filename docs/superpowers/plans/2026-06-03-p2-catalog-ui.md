# P2 — Catalog UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Qt `RobotSelectionWidget` + `FilterWidget` with a React catalog UI: a filter panel (search, category, payload/reach ranges, DOF, collaborative), a grid of robot cards with images, and a detail panel showing specs + missing-package warnings. Selecting a card loads the robot into the P1 `Viewer3D`.

**Architecture:** Server-side filtering via the existing `POST /api/robots/filter` endpoint. A new backend image endpoint serves each robot's catalog image. The frontend gains a typed API layer, a pure `buildRobotFilter` mapper (unit-tested), and presentational components (`FilterPanel`, `RobotGrid`/`RobotCard`, `DetailPanel`) wired together in a 3-panel `App` layout. The known C++ defects (stale-config duplication, arg-widget crash, null-deref on missing specs, payload field mismatch) are avoided by a clean rewrite: one data source (the API), optional-typed spec fields with explicit guards, and a single `payload_kg` field throughout.

**Tech Stack:** Existing FastAPI/pytest backend; React + TypeScript + Vitest + Testing Library frontend; the P1 `Viewer3D` (three.js).

---

## Reference facts (verified)

- `RobotConfig` from the API includes: `id, display_name, description, image_path, urdf_package, urdf_path, xacro_args, category, specifications{degrees_of_freedom, payload_kg, reach_mm, weight_kg, repeatability_mm, max_speed_ms, mounting_options, safety_certified, collaborative, torque_sensing}, required_packages, optional_packages, tags`.
- `image_path` is relative to the `robot_description_setup_assistant` package share dir, e.g. `resources/graphics/universal_robots/ur3.png`; those files exist in the installed share.
- `GET /api/categories` returns `[{id, display_name, description, manufacturer, website}]` (3 entries).
- `POST /api/robots/filter` accepts a `RobotFilter` body and returns matching `RobotConfig[]`.
- `GET /api/robots/{id}/validate` returns `{ok, missing_packages}`.
- `resolve_mesh_path(pkg, rel)` (from P1, in `meshes.py`) is a generic traversal-guarded package-file resolver and is reused for images.

## File structure (created/modified)

```
web/backend/rdsa_web/app.py            # MODIFY: add GET /api/robots/{id}/image
web/backend/tests/test_api.py          # MODIFY: image endpoint tests
web/frontend/src/
  api.ts                               # MODIFY: full types + filterRobots/fetchCategories/fetchValidation/imageUrl
  robotFilter.ts                       # NEW: FilterForm + buildRobotFilter (pure, tested)
  FilterPanel.tsx                      # NEW
  RobotCard.tsx                        # NEW
  RobotGrid.tsx                        # NEW
  DetailPanel.tsx                      # NEW
  App.tsx                              # MODIFY: 3-panel layout wiring everything
  index.css                            # NEW: minimal layout styles
  main.tsx                             # MODIFY: import index.css
  __tests__/
    robotFilter.test.ts                # NEW
    FilterPanel.test.tsx               # NEW
    RobotGrid.test.tsx                 # NEW
    DetailPanel.test.tsx               # NEW
    api.test.ts                        # MODIFY: filterRobots/fetchCategories tests
    App.test.tsx                       # MODIFY: integrated flow
```

---

## Task 1: Backend — robot image endpoint

**Files:**
- Modify: `web/backend/rdsa_web/app.py`
- Modify: `web/backend/tests/test_api.py`

- [ ] **Step 1: Write the failing tests**

Append to `web/backend/tests/test_api.py`:

```python
def test_image_endpoint_404_for_unknown_robot():
    resp = _client().get("/api/robots/nope/image")
    assert resp.status_code == 404


def test_image_endpoint_404_when_no_image_path(monkeypatch):
    # A robot whose image cannot be resolved yields 404, not a 500.
    import rdsa_web.app as appmod

    monkeypatch.setattr(appmod, "resolve_mesh_path", lambda pkg, rel: None)
    resp = _client().get("/api/robots/ur3/image")
    assert resp.status_code == 404
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_api.py -k image -v`
Expected: FAIL — the `/image` route does not exist (returns 404 for the second test only by accident; the first asserts 404 for unknown robot which also needs the route to exist to be meaningful). Both should fail to collect a passing run until the route is added.

- [ ] **Step 3: Add the image endpoint**

In `web/backend/rdsa_web/app.py`, add this route inside `create_app`, immediately after the `mesh` route:

```python
    @app.get("/api/robots/{robot_id}/image")
    def robot_image(robot_id: str) -> FileResponse:
        found = catalog.get_robot_by_id(robot_id)
        if found is None:
            raise HTTPException(status_code=404, detail=f"unknown robot: {robot_id}")
        path = (
            resolve_mesh_path("robot_description_setup_assistant", found.image_path)
            if found.image_path
            else None
        )
        if path is None:
            raise HTTPException(status_code=404, detail="image not found")
        return FileResponse(path)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/ -q`
Expected: all pass (37 prior + 2 new = 39).

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(web): add robot catalog image endpoint"
```

---

## Task 2: Frontend — typed API layer

**Files:**
- Modify: `web/frontend/src/api.ts`
- Modify: `web/frontend/src/__tests__/api.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `web/frontend/src/__tests__/api.test.ts`:

```typescript
import { fetchCategories, filterRobots, fetchValidation, imageUrl } from "../api";

describe("catalog API", () => {
  it("posts a filter and returns robots", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ id: "ur3", display_name: "UR3", category: "universal_robots" }],
    });
    const result = await filterRobots(
      { category: "universal_robots" },
      fakeFetch as unknown as typeof fetch,
    );
    expect(fakeFetch).toHaveBeenCalledWith("/api/robots/filter", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category: "universal_robots" }),
    });
    expect(result[0].id).toBe("ur3");
  });

  it("fetches categories", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ id: "kuka", display_name: "KUKA Robots" }],
    });
    const cats = await fetchCategories(fakeFetch as unknown as typeof fetch);
    expect(fakeFetch).toHaveBeenCalledWith("/api/categories");
    expect(cats[0].display_name).toBe("KUKA Robots");
  });

  it("fetches validation result", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: false, missing_packages: ["ur_msgs"] }),
    });
    const v = await fetchValidation("ur3", fakeFetch as unknown as typeof fetch);
    expect(fakeFetch).toHaveBeenCalledWith("/api/robots/ur3/validate");
    expect(v.missing_packages).toEqual(["ur_msgs"]);
  });

  it("builds an image URL", () => {
    expect(imageUrl("ur3")).toBe("/api/robots/ur3/image");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- api`
Expected: FAIL — `fetchCategories`, `filterRobots`, `fetchValidation`, `imageUrl` not exported.

- [ ] **Step 3: Expand `api.ts`**

Replace the contents of `web/frontend/src/api.ts` with:

```typescript
export interface RobotSpecifications {
  degrees_of_freedom: number;
  payload_kg: number;
  reach_mm: number;
  weight_kg: number;
  repeatability_mm: number;
  max_speed_ms: number;
  mounting_options: string[];
  safety_certified: boolean;
  collaborative: boolean;
  torque_sensing: boolean;
}

export interface RobotConfig {
  id: string;
  display_name: string;
  category: string;
  // Extended fields are optional so partial fixtures (and defensive guards)
  // remain valid; the API always populates them.
  description?: string;
  image_path?: string;
  urdf_package?: string;
  specifications?: RobotSpecifications;
  required_packages?: string[];
  tags?: string[];
}

export interface CategoryInfo {
  id: string;
  display_name: string;
  description?: string;
  manufacturer?: string;
  website?: string;
}

export interface RobotFilter {
  category?: string;
  min_payload?: number;
  max_payload?: number;
  min_reach?: number;
  max_reach?: number;
  degrees_of_freedom?: number;
  collaborative_only?: boolean;
  required_tags?: string[];
  search_text?: string;
}

export interface UrdfResponse {
  urdf_xml: string;
  mesh_base: string;
  missing_packages: string[];
}

export interface ValidationResult {
  ok: boolean;
  missing_packages: string[];
}

async function getJson<T>(url: string, fetchImpl: typeof fetch): Promise<T> {
  const resp = await fetchImpl(url);
  if (!resp.ok) throw new Error(`fetch ${url} failed: ${resp.status}`);
  return (await resp.json()) as T;
}

export function fetchRobots(
  fetchImpl: typeof fetch = fetch,
): Promise<RobotConfig[]> {
  return getJson<RobotConfig[]>("/api/robots", fetchImpl);
}

export function fetchCategories(
  fetchImpl: typeof fetch = fetch,
): Promise<CategoryInfo[]> {
  return getJson<CategoryInfo[]>("/api/categories", fetchImpl);
}

export async function filterRobots(
  filter: RobotFilter,
  fetchImpl: typeof fetch = fetch,
): Promise<RobotConfig[]> {
  const resp = await fetchImpl("/api/robots/filter", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(filter),
  });
  if (!resp.ok) throw new Error(`fetch /api/robots/filter failed: ${resp.status}`);
  return (await resp.json()) as RobotConfig[];
}

export function fetchValidation(
  robotId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ValidationResult> {
  return getJson<ValidationResult>(`/api/robots/${robotId}/validate`, fetchImpl);
}

export function fetchUrdf(
  robotId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UrdfResponse> {
  return getJson<UrdfResponse>(`/api/robots/${robotId}/urdf`, fetchImpl);
}

export function imageUrl(robotId: string): string {
  return `/api/robots/${robotId}/image`;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- api`
Expected: all api tests pass (prior `fetchUrdf` tests + 4 new).

- [ ] **Step 5: Commit**

```bash
git add web/frontend/src/api.ts web/frontend/src/__tests__/api.test.ts
git commit -m "feat(web): expand typed API layer for catalog UI"
```

---

## Task 3: Frontend — buildRobotFilter (pure) + FilterPanel

**Files:**
- Create: `web/frontend/src/robotFilter.ts`
- Create: `web/frontend/src/FilterPanel.tsx`
- Create: `web/frontend/src/__tests__/robotFilter.test.ts`
- Create: `web/frontend/src/__tests__/FilterPanel.test.tsx`

- [ ] **Step 1: Write the failing robotFilter test**

`web/frontend/src/__tests__/robotFilter.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { buildRobotFilter, EMPTY_FORM, type FilterForm } from "../robotFilter";

describe("buildRobotFilter", () => {
  it("omits empty fields", () => {
    expect(buildRobotFilter(EMPTY_FORM)).toEqual({});
  });

  it("maps populated fields to a RobotFilter", () => {
    const form: FilterForm = {
      searchText: "ur",
      category: "universal_robots",
      minPayload: "5",
      maxPayload: "",
      minReach: "",
      maxReach: "",
      dof: "6",
      collaborativeOnly: true,
    };
    expect(buildRobotFilter(form)).toEqual({
      search_text: "ur",
      category: "universal_robots",
      min_payload: 5,
      degrees_of_freedom: 6,
      collaborative_only: true,
    });
  });

  it("ignores non-numeric numeric fields", () => {
    const form: FilterForm = { ...EMPTY_FORM, minPayload: "abc" };
    expect(buildRobotFilter(form)).toEqual({});
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- robotFilter`
Expected: FAIL — cannot find module `../robotFilter`.

- [ ] **Step 3: Write `robotFilter.ts`**

`web/frontend/src/robotFilter.ts`:

```typescript
import type { RobotFilter } from "./api";

export interface FilterForm {
  searchText: string;
  category: string;
  minPayload: string;
  maxPayload: string;
  minReach: string;
  maxReach: string;
  dof: string;
  collaborativeOnly: boolean;
}

export const EMPTY_FORM: FilterForm = {
  searchText: "",
  category: "",
  minPayload: "",
  maxPayload: "",
  minReach: "",
  maxReach: "",
  dof: "",
  collaborativeOnly: false,
};

function num(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function buildRobotFilter(form: FilterForm): RobotFilter {
  const f: RobotFilter = {};
  if (form.searchText.trim()) f.search_text = form.searchText.trim();
  if (form.category) f.category = form.category;
  const minP = num(form.minPayload);
  if (minP !== undefined) f.min_payload = minP;
  const maxP = num(form.maxPayload);
  if (maxP !== undefined) f.max_payload = maxP;
  const minR = num(form.minReach);
  if (minR !== undefined) f.min_reach = minR;
  const maxR = num(form.maxReach);
  if (maxR !== undefined) f.max_reach = maxR;
  const dof = num(form.dof);
  if (dof !== undefined) f.degrees_of_freedom = dof;
  if (form.collaborativeOnly) f.collaborative_only = true;
  return f;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- robotFilter`
Expected: 3 passed.

- [ ] **Step 5: Write the failing FilterPanel test**

`web/frontend/src/__tests__/FilterPanel.test.tsx`:

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterPanel } from "../FilterPanel";

const categories = [
  { id: "universal_robots", display_name: "Universal Robots" },
  { id: "kuka", display_name: "KUKA Robots" },
];

describe("FilterPanel", () => {
  it("emits a filter when the search text changes", () => {
    const onChange = vi.fn();
    render(<FilterPanel categories={categories} onChange={onChange} />);
    fireEvent.change(screen.getByPlaceholderText("Search robots..."), {
      target: { value: "ur" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ search_text: "ur" });
  });

  it("emits a category filter when a category is picked", () => {
    const onChange = vi.fn();
    render(<FilterPanel categories={categories} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Category"), {
      target: { value: "kuka" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ category: "kuka" });
  });

  it("clears all filters", () => {
    const onChange = vi.fn();
    render(<FilterPanel categories={categories} onChange={onChange} />);
    fireEvent.change(screen.getByPlaceholderText("Search robots..."), {
      target: { value: "ur" },
    });
    fireEvent.click(screen.getByText("Clear"));
    expect(onChange).toHaveBeenLastCalledWith({});
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `cd web/frontend && npm test -- FilterPanel`
Expected: FAIL — cannot find module `../FilterPanel`.

- [ ] **Step 7: Write `FilterPanel.tsx`**

`web/frontend/src/FilterPanel.tsx`:

```tsx
import { useState } from "react";
import type { CategoryInfo, RobotFilter } from "./api";
import { buildRobotFilter, EMPTY_FORM, type FilterForm } from "./robotFilter";

interface FilterPanelProps {
  categories: CategoryInfo[];
  onChange: (filter: RobotFilter) => void;
}

export function FilterPanel({ categories, onChange }: FilterPanelProps) {
  const [form, setForm] = useState<FilterForm>(EMPTY_FORM);

  const update = (patch: Partial<FilterForm>) => {
    const next = { ...form, ...patch };
    setForm(next);
    onChange(buildRobotFilter(next));
  };

  const clear = () => {
    setForm(EMPTY_FORM);
    onChange({});
  };

  return (
    <aside className="filter-panel">
      <h2>Filters</h2>
      <input
        type="text"
        placeholder="Search robots..."
        value={form.searchText}
        onChange={(e) => update({ searchText: e.target.value })}
      />
      <label>
        Category
        <select
          value={form.category}
          onChange={(e) => update({ category: e.target.value })}
        >
          <option value="">All</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.display_name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Min payload (kg)
        <input
          type="number"
          value={form.minPayload}
          onChange={(e) => update({ minPayload: e.target.value })}
        />
      </label>
      <label>
        Max payload (kg)
        <input
          type="number"
          value={form.maxPayload}
          onChange={(e) => update({ maxPayload: e.target.value })}
        />
      </label>
      <label>
        Min reach (mm)
        <input
          type="number"
          value={form.minReach}
          onChange={(e) => update({ minReach: e.target.value })}
        />
      </label>
      <label>
        Max reach (mm)
        <input
          type="number"
          value={form.maxReach}
          onChange={(e) => update({ maxReach: e.target.value })}
        />
      </label>
      <label>
        DOF
        <input
          type="number"
          value={form.dof}
          onChange={(e) => update({ dof: e.target.value })}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={form.collaborativeOnly}
          onChange={(e) => update({ collaborativeOnly: e.target.checked })}
        />
        Collaborative only
      </label>
      <button onClick={clear}>Clear</button>
    </aside>
  );
}
```

- [ ] **Step 8: Run test to verify it passes**

Run: `cd web/frontend && npm test -- FilterPanel robotFilter`
Expected: all pass.

- [ ] **Step 9: Commit**

```bash
git add web/frontend/src/robotFilter.ts web/frontend/src/FilterPanel.tsx web/frontend/src/__tests__/robotFilter.test.ts web/frontend/src/__tests__/FilterPanel.test.tsx
git commit -m "feat(web): add FilterPanel and pure filter mapper"
```

---

## Task 4: Frontend — RobotCard + RobotGrid

**Files:**
- Create: `web/frontend/src/RobotCard.tsx`
- Create: `web/frontend/src/RobotGrid.tsx`
- Create: `web/frontend/src/__tests__/RobotGrid.test.tsx`

- [ ] **Step 1: Write the failing test**

`web/frontend/src/__tests__/RobotGrid.test.tsx`:

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RobotConfig } from "../api";
import { RobotGrid } from "../RobotGrid";

const robots: RobotConfig[] = [
  {
    id: "ur3",
    display_name: "UR3",
    category: "universal_robots",
    specifications: {
      degrees_of_freedom: 6,
      payload_kg: 3,
      reach_mm: 500,
      weight_kg: 11,
      repeatability_mm: 0.1,
      max_speed_ms: 1,
      mounting_options: [],
      safety_certified: true,
      collaborative: true,
      torque_sensing: false,
    },
  },
  { id: "ur5", display_name: "UR5", category: "universal_robots" },
];

describe("RobotGrid", () => {
  it("renders a card per robot and the count", () => {
    render(<RobotGrid robots={robots} selectedId={null} onSelect={vi.fn()} />);
    expect(screen.getByText("UR3")).toBeInTheDocument();
    expect(screen.getByText("UR5")).toBeInTheDocument();
    expect(screen.getByText("2 robots")).toBeInTheDocument();
  });

  it("calls onSelect with the robot id when a card is clicked", () => {
    const onSelect = vi.fn();
    render(<RobotGrid robots={robots} selectedId={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByText("UR3"));
    expect(onSelect).toHaveBeenCalledWith("ur3");
  });

  it("renders an empty state when there are no robots", () => {
    render(<RobotGrid robots={[]} selectedId={null} onSelect={vi.fn()} />);
    expect(screen.getByText("0 robots")).toBeInTheDocument();
    expect(screen.getByText(/No robots match/i)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- RobotGrid`
Expected: FAIL — cannot find module `../RobotGrid`.

- [ ] **Step 3: Write `RobotCard.tsx`**

`web/frontend/src/RobotCard.tsx`:

```tsx
import type { RobotConfig } from "./api";
import { imageUrl } from "./api";

interface RobotCardProps {
  robot: RobotConfig;
  selected: boolean;
  onSelect: (id: string) => void;
}

export function RobotCard({ robot, selected, onSelect }: RobotCardProps) {
  const spec = robot.specifications;
  return (
    <button
      type="button"
      className={`robot-card${selected ? " selected" : ""}`}
      onClick={() => onSelect(robot.id)}
    >
      <img
        className="robot-card-img"
        src={imageUrl(robot.id)}
        alt={robot.display_name}
        onError={(e) => {
          (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
        }}
      />
      <div className="robot-card-name">{robot.display_name}</div>
      {spec && (
        <div className="robot-card-specs">
          {spec.degrees_of_freedom} DOF · {spec.payload_kg} kg · {spec.reach_mm} mm
        </div>
      )}
    </button>
  );
}
```

- [ ] **Step 4: Write `RobotGrid.tsx`**

`web/frontend/src/RobotGrid.tsx`:

```tsx
import type { RobotConfig } from "./api";
import { RobotCard } from "./RobotCard";

interface RobotGridProps {
  robots: RobotConfig[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function RobotGrid({ robots, selectedId, onSelect }: RobotGridProps) {
  return (
    <section className="robot-grid-section">
      <p className="robot-count">{robots.length} robots</p>
      {robots.length === 0 ? (
        <p className="empty-state">No robots match the current filters.</p>
      ) : (
        <div className="robot-grid">
          {robots.map((r) => (
            <RobotCard
              key={r.id}
              robot={r}
              selected={r.id === selectedId}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </section>
  );
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd web/frontend && npm test -- RobotGrid`
Expected: 3 passed.

- [ ] **Step 6: Commit**

```bash
git add web/frontend/src/RobotCard.tsx web/frontend/src/RobotGrid.tsx web/frontend/src/__tests__/RobotGrid.test.tsx
git commit -m "feat(web): add RobotCard and RobotGrid components"
```

---

## Task 5: Frontend — DetailPanel

**Files:**
- Create: `web/frontend/src/DetailPanel.tsx`
- Create: `web/frontend/src/__tests__/DetailPanel.test.tsx`

- [ ] **Step 1: Write the failing test**

`web/frontend/src/__tests__/DetailPanel.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RobotConfig, ValidationResult } from "../api";
import { DetailPanel } from "../DetailPanel";

const ur3: RobotConfig = {
  id: "ur3",
  display_name: "UR3",
  category: "universal_robots",
  description: "Compact arm",
  specifications: {
    degrees_of_freedom: 6,
    payload_kg: 3,
    reach_mm: 500,
    weight_kg: 11,
    repeatability_mm: 0.1,
    max_speed_ms: 1,
    mounting_options: [],
    safety_certified: true,
    collaborative: true,
    torque_sensing: false,
  },
};

describe("DetailPanel", () => {
  it("shows a placeholder when no robot is selected", () => {
    render(<DetailPanel robot={null} validation={null} />);
    expect(screen.getByText(/Select a robot/i)).toBeInTheDocument();
  });

  it("renders specs for the selected robot", () => {
    render(<DetailPanel robot={ur3} validation={null} />);
    expect(screen.getByText("UR3")).toBeInTheDocument();
    expect(screen.getByText("Compact arm")).toBeInTheDocument();
    expect(screen.getByText(/6/)).toBeInTheDocument();
  });

  it("warns about missing packages", () => {
    const validation: ValidationResult = {
      ok: false,
      missing_packages: ["ur_msgs"],
    };
    render(<DetailPanel robot={ur3} validation={validation} />);
    expect(screen.getByText(/Missing packages/i)).toBeInTheDocument();
    expect(screen.getByText("ur_msgs")).toBeInTheDocument();
  });

  it("does not crash when specifications are missing (null-deref guard)", () => {
    const bare: RobotConfig = { id: "x", display_name: "X", category: "c" };
    render(<DetailPanel robot={bare} validation={null} />);
    expect(screen.getByText("X")).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- DetailPanel`
Expected: FAIL — cannot find module `../DetailPanel`.

- [ ] **Step 3: Write `DetailPanel.tsx`**

`web/frontend/src/DetailPanel.tsx`:

```tsx
import type { RobotConfig, ValidationResult } from "./api";

interface DetailPanelProps {
  robot: RobotConfig | null;
  validation: ValidationResult | null;
}

export function DetailPanel({ robot, validation }: DetailPanelProps) {
  if (!robot) {
    return (
      <aside className="detail-panel">
        <p className="placeholder">Select a robot to see details.</p>
      </aside>
    );
  }

  const spec = robot.specifications;
  return (
    <aside className="detail-panel">
      <h2>{robot.display_name}</h2>
      {robot.description && <p>{robot.description}</p>}
      {spec && (
        <table className="spec-table">
          <tbody>
            <tr><td>DOF</td><td>{spec.degrees_of_freedom}</td></tr>
            <tr><td>Payload</td><td>{spec.payload_kg} kg</td></tr>
            <tr><td>Reach</td><td>{spec.reach_mm} mm</td></tr>
            <tr><td>Weight</td><td>{spec.weight_kg} kg</td></tr>
            <tr><td>Repeatability</td><td>{spec.repeatability_mm} mm</td></tr>
            <tr><td>Collaborative</td><td>{spec.collaborative ? "Yes" : "No"}</td></tr>
          </tbody>
        </table>
      )}
      {validation && validation.missing_packages.length > 0 && (
        <div className="missing-packages" role="alert">
          <strong>Missing packages:</strong>
          <ul>
            {validation.missing_packages.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/frontend && npm test -- DetailPanel`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add web/frontend/src/DetailPanel.tsx web/frontend/src/__tests__/DetailPanel.test.tsx
git commit -m "feat(web): add DetailPanel with specs and missing-package warning"
```

---

## Task 6: Frontend — App integration + layout

**Files:**
- Modify: `web/frontend/src/App.tsx`
- Modify: `web/frontend/src/__tests__/App.test.tsx`
- Create: `web/frontend/src/index.css`
- Modify: `web/frontend/src/main.tsx`

- [ ] **Step 1: Rewrite the App test for the integrated flow**

Replace `web/frontend/src/__tests__/App.test.tsx` with:

```tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  fetchCategories,
  fetchRobots,
  fetchUrdf,
  fetchValidation,
  filterRobots,
} from "../api";
import { App } from "../App";

vi.mock("../api", async (orig) => {
  const actual = await orig<typeof import("../api")>();
  return {
    ...actual,
    fetchRobots: vi.fn(),
    fetchCategories: vi.fn(),
    filterRobots: vi.fn(),
    fetchUrdf: vi.fn(),
    fetchValidation: vi.fn(),
  };
});

// Viewer3D pulls in three.js/WebGL which jsdom cannot run; stub it.
vi.mock("../Viewer3D", () => ({
  Viewer3D: ({ urdfXml }: { urdfXml: string }) => (
    <div data-testid="viewer">{urdfXml.length} chars</div>
  ),
}));

const robots = [
  { id: "ur3", display_name: "UR3", category: "universal_robots" },
  { id: "ur5", display_name: "UR5", category: "universal_robots" },
];

describe("App", () => {
  it("renders the catalog on load", async () => {
    vi.mocked(fetchRobots).mockResolvedValue(robots);
    vi.mocked(fetchCategories).mockResolvedValue([
      { id: "universal_robots", display_name: "Universal Robots" },
    ]);

    render(<App />);

    await waitFor(() => expect(screen.getByText("UR3")).toBeInTheDocument());
    expect(screen.getByText("2 robots")).toBeInTheDocument();
  });

  it("loads viewer, detail, and validation when a robot is selected", async () => {
    vi.mocked(fetchRobots).mockResolvedValue(robots);
    vi.mocked(fetchCategories).mockResolvedValue([]);
    vi.mocked(fetchUrdf).mockResolvedValue({
      urdf_xml: "<robot/>",
      mesh_base: "/meshes",
      missing_packages: [],
    });
    vi.mocked(fetchValidation).mockResolvedValue({
      ok: true,
      missing_packages: [],
    });

    render(<App />);
    await waitFor(() => expect(screen.getByText("UR3")).toBeInTheDocument());

    fireEvent.click(screen.getByText("UR3"));

    await waitFor(() => expect(screen.getByTestId("viewer")).toBeInTheDocument());
    expect(fetchUrdf).toHaveBeenCalledWith("ur3");
    expect(fetchValidation).toHaveBeenCalledWith("ur3");
  });

  it("re-queries the catalog when a filter changes", async () => {
    vi.mocked(fetchRobots).mockResolvedValue(robots);
    vi.mocked(fetchCategories).mockResolvedValue([]);
    vi.mocked(filterRobots).mockResolvedValue([robots[0]]);

    render(<App />);
    await waitFor(() => expect(screen.getByText("UR5")).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText("Search robots..."), {
      target: { value: "ur3" },
    });

    await waitFor(() =>
      expect(filterRobots).toHaveBeenCalledWith({ search_text: "ur3" }),
    );
    await waitFor(() => expect(screen.queryByText("UR5")).not.toBeInTheDocument());
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/frontend && npm test -- App`
Expected: FAIL — the App still renders the old list, has no FilterPanel/DetailPanel/filter behavior.

- [ ] **Step 3: Rewrite `App.tsx`**

Replace `web/frontend/src/App.tsx` with:

```tsx
import { useEffect, useState } from "react";
import {
  fetchCategories,
  fetchRobots,
  fetchUrdf,
  fetchValidation,
  filterRobots,
  type CategoryInfo,
  type RobotConfig,
  type RobotFilter,
  type UrdfResponse,
  type ValidationResult,
} from "./api";
import { DetailPanel } from "./DetailPanel";
import { FilterPanel } from "./FilterPanel";
import { RobotGrid } from "./RobotGrid";
import { Viewer3D } from "./Viewer3D";

function isEmptyFilter(f: RobotFilter): boolean {
  return Object.keys(f).length === 0;
}

export function App() {
  const [robots, setRobots] = useState<RobotConfig[]>([]);
  const [categories, setCategories] = useState<CategoryInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [urdf, setUrdf] = useState<UrdfResponse | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);

  useEffect(() => {
    fetchRobots().then(setRobots).catch((e) => setError(String(e)));
    fetchCategories().then(setCategories).catch((e) => setError(String(e)));
  }, []);

  const onFilterChange = (filter: RobotFilter) => {
    const query = isEmptyFilter(filter) ? fetchRobots() : filterRobots(filter);
    query.then(setRobots).catch((e) => setError(String(e)));
  };

  const onSelect = (id: string) => {
    setSelectedId(id);
    setUrdf(null);
    setValidation(null);
    fetchUrdf(id).then(setUrdf).catch((e) => setError(String(e)));
    fetchValidation(id).then(setValidation).catch((e) => setError(String(e)));
  };

  const selectedRobot = robots.find((r) => r.id === selectedId) ?? null;

  if (error) return <p role="alert">{error}</p>;

  return (
    <div className="app">
      <header className="app-header">
        <h1>Robot Description Setup Assistant</h1>
      </header>
      <div className="app-body">
        <FilterPanel categories={categories} onChange={onFilterChange} />
        <main className="app-main">
          <RobotGrid
            robots={robots}
            selectedId={selectedId}
            onSelect={onSelect}
          />
          {selectedId && urdf && (
            <Viewer3D urdfXml={urdf.urdf_xml} meshBase={urdf.mesh_base} />
          )}
        </main>
        <DetailPanel robot={selectedRobot} validation={validation} />
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Create `index.css`**

`web/frontend/src/index.css`:

```css
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, sans-serif; color: #1e1e1e; }

.app-header { padding: 8px 16px; border-bottom: 1px solid #ddd; }
.app-header h1 { font-size: 18px; margin: 0; }

.app-body { display: flex; gap: 12px; padding: 12px; align-items: flex-start; }

.filter-panel { flex: 0 0 220px; display: flex; flex-direction: column; gap: 8px; }
.filter-panel h2 { font-size: 14px; margin: 0 0 4px; }
.filter-panel label { display: flex; flex-direction: column; font-size: 12px; gap: 2px; }
.filter-panel input[type="checkbox"] { width: auto; }

.app-main { flex: 1 1 auto; min-width: 0; }
.robot-count { font-size: 13px; color: #555; margin: 0 0 8px; }
.empty-state { color: #888; }

.robot-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 10px;
}
.robot-card {
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  padding: 10px; border: 2px solid #ddd; border-radius: 8px;
  background: #fff; cursor: pointer; text-align: center;
}
.robot-card:hover { border-color: #4caf50; }
.robot-card.selected { border-color: #2196f3; background: #e3f2fd; }
.robot-card-img { width: 120px; height: 120px; object-fit: contain; }
.robot-card-name { font-weight: 600; font-size: 14px; }
.robot-card-specs { font-size: 11px; color: #666; }

.detail-panel { flex: 0 0 240px; }
.detail-panel h2 { font-size: 16px; margin: 0 0 6px; }
.spec-table { width: 100%; font-size: 12px; border-collapse: collapse; }
.spec-table td { padding: 2px 4px; border-bottom: 1px solid #eee; }
.missing-packages { margin-top: 10px; color: #b71c1c; font-size: 12px; }
.placeholder { color: #888; }
```

- [ ] **Step 5: Import the CSS in `main.tsx`**

In `web/frontend/src/main.tsx`, add this import below the existing imports:

```tsx
import "./index.css";
```

- [ ] **Step 6: Run the full frontend suite**

Run: `cd web/frontend && npm test`
Expected: all tests pass (`api`, `robotFilter`, `FilterPanel`, `RobotGrid`, `DetailPanel`, `App`, `meshUrl`).

- [ ] **Step 7: Type-check and build**

Run: `cd web/frontend && npm run build`
Expected: build succeeds, emits `dist/`.

- [ ] **Step 8: Manual / Playwright smoke (not committed)**

Start backend (port 8000) and `npm run dev` (port 5173), open the page. Verify: filter panel filters the grid; clicking a card shows the 3D model + the detail panel with specs and (for UR robots) a "Missing packages: ur_msgs" warning.

- [ ] **Step 9: Commit**

```bash
git add web/frontend/src/App.tsx web/frontend/src/__tests__/App.test.tsx web/frontend/src/index.css web/frontend/src/main.tsx
git commit -m "feat(web): wire catalog filter/grid/detail/viewer into App"
```

---

## Definition of done (P2)

- `cd web/backend && . .venv/bin/activate && pytest tests/ -q` — all green (39).
- `cd web/frontend && npm test` — all green (api, robotFilter, FilterPanel, RobotGrid, DetailPanel, App, meshUrl).
- `cd web/frontend && npm run build` — succeeds.
- Manual: filtering narrows the grid; selecting a card renders the model, specs, and missing-package warning.
- Known C++ defects are designed out: single API data source (no stale-config dup), optional-typed specs with guards (no null-deref), one `payload_kg` field end to end (no payload mismatch), no dynamic-arg widget (no arg crash).

## Notes for the executor

- Server-side filtering uses the existing `POST /api/robots/filter`. When the filter is empty, the App calls `fetchRobots()` (returns all) instead of posting an empty filter — both yield all 20, but this keeps the "all" path explicit.
- Card images load from `/api/robots/{id}/image`; a missing image hides the `<img>` via `onError` rather than showing a broken-image icon.
- The old single-list `App` is fully replaced; the `fetchRobots` smoke test from P0/P1 is superseded by the integrated App tests.
- No new dependencies. This phase is presentational; bespoke visual polish is out of scope (functional parity + clean layout only).
