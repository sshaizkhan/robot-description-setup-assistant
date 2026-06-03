# P0 — Scaffold & Contracts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the Python FastAPI backend that owns the robot catalog (replacing the C++ `RobotConfigManager`), expose the API contract the web frontend will consume, add a `ros2 launch` entry to start it, and add a minimal React smoke page that fetches the catalog.

**Architecture:** A FastAPI app reads `robots.yaml` into pydantic models via a `RobotCatalog` class that mirrors the C++ struct/filter semantics. Catalog/filter/search/validate logic is pure-Python and unit-tested for parity. The app serves a JSON API; a thin Vite/React page proves the contract end-to-end. Package validation uses `ament_index_python`.

**Tech Stack:** Python 3.10, FastAPI, uvicorn, pydantic v2, PyYAML, pytest (backend); Vite + React + TypeScript + Vitest (frontend); `ros2 launch` + `ament_index_python` (ROS integration).

---

## Reference facts (from the existing codebase)

- Catalog source of truth: `robot_description_setup_assistant/config/robots.yaml`.
- Catalog contains **3 categories** (`universal_robots`, `franka`, `kuka`) and **20 robots**.
- Robot ids: `ur3, ur3e, ur5, ur5e, ur10, ur10e, ur16e, ur20, ur30, kr6_r700_sixx, kr6_r900_sixx, kr10_r1100_2, kr16_r2010_2, kr210_r2700_2, kr210_r3100_2, kr560_r3100_2, lbr_iisy3_r760, lbr_iisy11_r1300, lbr_iisy15_r930, lbr_iiwa14_r820`.
- `ur3` reference values: `display_name="UR3"`, `urdf_package="ur_description"`, `urdf_path="urdf/ur.urdf.xacro"`, `xacro_args="name:=ur3_robot ur_type:=ur3"`, `category="universal_robots"`, `specifications.degrees_of_freedom=6`, `payload_kg=3.0`, `reach_mm=500`, `collaborative=true`, `required_packages=["ur_description","ur_msgs"]`, `tags` includes `"collaborative"`.
- C++ struct field names to mirror exactly: see `robot_description_core_plugins/include/robot_description_core_plugins/robot_config_manager.hpp`.
- YAML uses key `mounting` inside `specifications`; the C++ field is `mounting_options`. The loader maps `mounting` → `mounting_options`.

## Filter & search semantics (parity with C++ `matchesFilter`/`matchesSearchTerm`)

A robot matches a `RobotFilter` when ALL provided (non-null) constraints hold:
- `category`: `robot.category == filter.category`.
- `min_payload`: `robot.specifications.payload_kg >= min_payload`.
- `max_payload`: `robot.specifications.payload_kg <= max_payload`.
- `min_reach`: `robot.specifications.reach_mm >= min_reach`.
- `max_reach`: `robot.specifications.reach_mm <= max_reach`.
- `degrees_of_freedom`: `robot.specifications.degrees_of_freedom == degrees_of_freedom`.
- `collaborative_only` (when true): `robot.specifications.collaborative is True`.
- `required_tags`: every tag in `required_tags` is in `robot.tags`.
- `search_text`: matches per the search rule below.

Search rule (`matchesSearchTerm`, case-insensitive substring): term appears in any of `display_name`, `description`, `category`, or any entry of `tags`.

## File structure (created in this phase)

```
web/backend/
  pyproject.toml                 # package + deps + pytest config
  rdsa_web/
    __init__.py
    models.py                    # pydantic: CategoryInfo, RobotSpecifications, RobotConfig, RobotFilter
    catalog.py                   # RobotCatalog: load + get + filter + search
    validation.py                # missing-package check via ament_index_python
    app.py                       # FastAPI app + endpoints
  tests/
    conftest.py                  # path to source robots.yaml
    test_models.py
    test_catalog.py
    test_filter.py
    test_search.py
    test_validation.py
    test_api.py
web/frontend/
  package.json
  index.html
  vite.config.ts
  tsconfig.json
  src/
    api.ts
    App.tsx
    main.tsx
  src/__tests__/App.test.tsx
robot_description_setup_assistant/launch/
  webui.launch.py                # ros2 launch -> uvicorn
```

---

## Task 1: Backend scaffold + dependencies + health endpoint

**Files:**
- Create: `web/backend/pyproject.toml`
- Create: `web/backend/rdsa_web/__init__.py`
- Create: `web/backend/rdsa_web/app.py`
- Create: `web/backend/tests/test_api.py` (health test only in this task)

- [ ] **Step 1: Create the Python project metadata**

`web/backend/pyproject.toml`:

```toml
[project]
name = "rdsa-web"
version = "0.1.0"
description = "Web backend for the Robot Description Setup Assistant"
requires-python = ">=3.10"
dependencies = [
    "fastapi>=0.110",
    "uvicorn[standard]>=0.29",
    "pydantic>=2.6",
    "pyyaml>=6.0",
]

[project.optional-dependencies]
dev = [
    "pytest>=8.0",
    "httpx>=0.27",
]

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[tool.setuptools.packages.find]
where = ["."]
include = ["rdsa_web*"]

[tool.pytest.ini_options]
testpaths = ["tests"]
```

- [ ] **Step 2: Create the package init**

`web/backend/rdsa_web/__init__.py`:

```python
"""Web backend for the Robot Description Setup Assistant."""

__version__ = "0.1.0"
```

- [ ] **Step 3: Create the app with a health endpoint**

`web/backend/rdsa_web/app.py`:

```python
"""FastAPI application factory and routes."""
from __future__ import annotations

from fastapi import FastAPI


def create_app() -> FastAPI:
    app = FastAPI(title="RDSA Web", version="0.1.0")

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    return app


app = create_app()
```

- [ ] **Step 4: Write the health test**

`web/backend/tests/test_api.py`:

```python
from fastapi.testclient import TestClient

from rdsa_web.app import create_app


def test_health_returns_ok():
    client = TestClient(create_app())
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
```

- [ ] **Step 5: Create a venv with system site-packages and install deps**

The catalog/validation code imports `ament_index_python` (a ROS system package), so the venv must expose system site-packages.

Run:
```bash
cd web/backend
python3 -m venv --system-site-packages .venv
. .venv/bin/activate
pip install -e ".[dev]"
```
Expected: `Successfully installed ... fastapi ... uvicorn ... pydantic ... pytest ...`

- [ ] **Step 6: Run the health test**

Run:
```bash
cd web/backend && . .venv/bin/activate && pytest tests/test_api.py -v
```
Expected: `test_health_returns_ok PASSED`

- [ ] **Step 7: Commit**

```bash
git add web/backend/pyproject.toml web/backend/rdsa_web/__init__.py web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(web): scaffold FastAPI backend with health endpoint"
```

(The `.venv` directory is build output — add `web/backend/.venv/` to `.gitignore` in this commit if not already ignored.)

---

## Task 2: pydantic models mirroring the C++ structs

**Files:**
- Create: `web/backend/rdsa_web/models.py`
- Create: `web/backend/tests/test_models.py`

- [ ] **Step 1: Write the failing test**

`web/backend/tests/test_models.py`:

```python
from rdsa_web.models import (
    CategoryInfo,
    RobotConfig,
    RobotFilter,
    RobotSpecifications,
)


def test_specifications_defaults():
    spec = RobotSpecifications()
    assert spec.degrees_of_freedom == 0
    assert spec.payload_kg == 0.0
    assert spec.mounting_options == []
    assert spec.collaborative is False


def test_robot_config_minimal():
    robot = RobotConfig(id="ur3", display_name="UR3", urdf_package="ur_description")
    assert robot.category == ""
    assert robot.tags == []
    assert isinstance(robot.specifications, RobotSpecifications)


def test_filter_is_empty_by_default():
    f = RobotFilter()
    assert f.is_empty() is True
    assert RobotFilter(category="kuka").is_empty() is False
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_models.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'rdsa_web.models'`

- [ ] **Step 3: Write the models**

`web/backend/rdsa_web/models.py`:

```python
"""Pydantic models mirroring the C++ robot config structs."""
from __future__ import annotations

from pydantic import BaseModel, Field


class CategoryInfo(BaseModel):
    id: str = ""
    display_name: str = ""
    description: str = ""
    manufacturer: str = ""
    website: str = ""


class RobotSpecifications(BaseModel):
    degrees_of_freedom: int = 0
    payload_kg: float = 0.0
    reach_mm: float = 0.0
    weight_kg: float = 0.0
    repeatability_mm: float = 0.0
    max_speed_ms: float = 0.0
    mounting_options: list[str] = Field(default_factory=list)
    safety_certified: bool = False
    collaborative: bool = False
    torque_sensing: bool = False


class RobotConfig(BaseModel):
    id: str
    display_name: str
    description: str = ""
    image_path: str = ""
    urdf_package: str
    urdf_path: str = ""
    xacro_args: str = ""
    category: str = ""
    specifications: RobotSpecifications = Field(default_factory=RobotSpecifications)
    required_packages: list[str] = Field(default_factory=list)
    optional_packages: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)


class RobotFilter(BaseModel):
    category: str | None = None
    min_payload: float | None = None
    max_payload: float | None = None
    min_reach: float | None = None
    max_reach: float | None = None
    degrees_of_freedom: int | None = None
    collaborative_only: bool | None = None
    required_tags: list[str] = Field(default_factory=list)
    search_text: str = ""

    def is_empty(self) -> bool:
        return (
            self.category is None
            and self.min_payload is None
            and self.max_payload is None
            and self.min_reach is None
            and self.max_reach is None
            and self.degrees_of_freedom is None
            and self.collaborative_only is None
            and not self.required_tags
            and not self.search_text
        )
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_models.py -v`
Expected: all 3 tests PASS

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/models.py web/backend/tests/test_models.py
git commit -m "feat(web): add pydantic models mirroring robot config structs"
```

---

## Task 3: RobotCatalog YAML loader

**Files:**
- Create: `web/backend/rdsa_web/catalog.py`
- Create: `web/backend/tests/conftest.py`
- Create: `web/backend/tests/test_catalog.py`

- [ ] **Step 1: Add the shared fixture pointing at the real robots.yaml**

`web/backend/tests/conftest.py`:

```python
from pathlib import Path

import pytest

# web/backend/tests/conftest.py -> repo root is 3 levels up.
REPO_ROOT = Path(__file__).resolve().parents[3]
ROBOTS_YAML = (
    REPO_ROOT
    / "robot_description_setup_assistant"
    / "config"
    / "robots.yaml"
)


@pytest.fixture
def robots_yaml_path() -> Path:
    assert ROBOTS_YAML.exists(), f"missing catalog file: {ROBOTS_YAML}"
    return ROBOTS_YAML
```

- [ ] **Step 2: Write the failing loader test**

`web/backend/tests/test_catalog.py`:

```python
from rdsa_web.catalog import RobotCatalog


def test_loads_all_robots_and_categories(robots_yaml_path):
    cat = RobotCatalog.from_file(robots_yaml_path)
    assert len(cat.get_all_robots()) == 20
    assert len(cat.get_categories()) == 3


def test_ur3_fields_parsed(robots_yaml_path):
    cat = RobotCatalog.from_file(robots_yaml_path)
    ur3 = cat.get_robot_by_id("ur3")
    assert ur3 is not None
    assert ur3.display_name == "UR3"
    assert ur3.urdf_package == "ur_description"
    assert ur3.urdf_path == "urdf/ur.urdf.xacro"
    assert ur3.xacro_args == "name:=ur3_robot ur_type:=ur3"
    assert ur3.category == "universal_robots"
    assert ur3.specifications.degrees_of_freedom == 6
    assert ur3.specifications.payload_kg == 3.0
    assert ur3.specifications.reach_mm == 500
    assert ur3.specifications.collaborative is True
    assert "collaborative" in ur3.tags
    assert ur3.required_packages == ["ur_description", "ur_msgs"]


def test_mounting_key_maps_to_mounting_options(robots_yaml_path):
    cat = RobotCatalog.from_file(robots_yaml_path)
    ur3 = cat.get_robot_by_id("ur3")
    assert "floor" in ur3.specifications.mounting_options


def test_unknown_robot_id_returns_none(robots_yaml_path):
    cat = RobotCatalog.from_file(robots_yaml_path)
    assert cat.get_robot_by_id("does_not_exist") is None
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_catalog.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'rdsa_web.catalog'`

- [ ] **Step 4: Write the loader (load + get accessors)**

`web/backend/rdsa_web/catalog.py`:

```python
"""Robot catalog: loads robots.yaml into models and provides queries."""
from __future__ import annotations

from pathlib import Path

import yaml

from .models import CategoryInfo, RobotConfig, RobotFilter, RobotSpecifications


class RobotCatalog:
    def __init__(
        self,
        robots: dict[str, RobotConfig],
        categories: dict[str, CategoryInfo],
    ) -> None:
        self._robots = robots
        self._categories = categories

    # -- construction --------------------------------------------------
    @classmethod
    def from_file(cls, path: str | Path) -> "RobotCatalog":
        data = yaml.safe_load(Path(path).read_text()) or {}
        categories = {
            cid: cls._parse_category(cid, node)
            for cid, node in (data.get("categories") or {}).items()
        }
        robots = {
            rid: cls._parse_robot(rid, node)
            for rid, node in (data.get("robots") or {}).items()
        }
        return cls(robots, categories)

    @staticmethod
    def _parse_category(cid: str, node: dict) -> CategoryInfo:
        return CategoryInfo(
            id=cid,
            display_name=node.get("display_name", ""),
            description=node.get("description", ""),
            manufacturer=node.get("manufacturer", ""),
            website=node.get("website", ""),
        )

    @staticmethod
    def _parse_specs(node: dict | None) -> RobotSpecifications:
        node = node or {}
        return RobotSpecifications(
            degrees_of_freedom=node.get("degrees_of_freedom", 0),
            payload_kg=node.get("payload_kg", 0.0),
            reach_mm=node.get("reach_mm", 0.0),
            weight_kg=node.get("weight_kg", 0.0),
            repeatability_mm=node.get("repeatability_mm", 0.0),
            max_speed_ms=node.get("max_speed_ms", 0.0),
            mounting_options=list(node.get("mounting", []) or []),
            safety_certified=node.get("safety_certified", False),
            collaborative=node.get("collaborative", False),
            torque_sensing=node.get("torque_sensing", False),
        )

    @classmethod
    def _parse_robot(cls, rid: str, node: dict) -> RobotConfig:
        return RobotConfig(
            id=rid,
            display_name=node.get("display_name", ""),
            description=node.get("description", ""),
            image_path=node.get("image_path", ""),
            urdf_package=node.get("urdf_package", ""),
            urdf_path=node.get("urdf_path", ""),
            xacro_args=node.get("xacro_args", ""),
            category=node.get("category", ""),
            specifications=cls._parse_specs(node.get("specifications")),
            required_packages=list(node.get("required_packages", []) or []),
            optional_packages=list(node.get("optional_packages", []) or []),
            tags=list(node.get("tags", []) or []),
        )

    # -- queries -------------------------------------------------------
    def get_all_robots(self) -> list[RobotConfig]:
        return list(self._robots.values())

    def get_robot_by_id(self, robot_id: str) -> RobotConfig | None:
        return self._robots.get(robot_id)

    def get_categories(self) -> list[CategoryInfo]:
        return list(self._categories.values())

    def get_category_info(self, category_id: str) -> CategoryInfo | None:
        return self._categories.get(category_id)

    def get_robots_by_category(self, category: str) -> list[RobotConfig]:
        return [r for r in self._robots.values() if r.category == category]
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_catalog.py -v`
Expected: all 4 tests PASS

- [ ] **Step 6: Commit**

```bash
git add web/backend/rdsa_web/catalog.py web/backend/tests/conftest.py web/backend/tests/test_catalog.py
git commit -m "feat(web): add RobotCatalog YAML loader with parity tests"
```

---

## Task 4: Filter logic

**Files:**
- Modify: `web/backend/rdsa_web/catalog.py` (add `filter_robots`)
- Create: `web/backend/tests/test_filter.py`

- [ ] **Step 1: Write the failing filter tests**

`web/backend/tests/test_filter.py`:

```python
from rdsa_web.catalog import RobotCatalog
from rdsa_web.models import RobotFilter


def _cat(p):
    return RobotCatalog.from_file(p)


def test_empty_filter_returns_all(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    assert len(cat.filter_robots(RobotFilter())) == 20


def test_filter_by_category(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.filter_robots(RobotFilter(category="universal_robots"))
    assert len(result) == 9
    assert all(r.category == "universal_robots" for r in result)


def test_filter_collaborative_only(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.filter_robots(RobotFilter(collaborative_only=True))
    assert all(r.specifications.collaborative for r in result)
    assert any(r.id == "ur3" for r in result)


def test_filter_min_payload(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.filter_robots(RobotFilter(min_payload=10.0))
    assert all(r.specifications.payload_kg >= 10.0 for r in result)


def test_filter_required_tags_all_must_match(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.filter_robots(RobotFilter(required_tags=["collaborative", "compact"]))
    assert all(
        "collaborative" in r.tags and "compact" in r.tags for r in result
    )
    assert any(r.id == "ur3" for r in result)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_filter.py -v`
Expected: FAIL with `AttributeError: 'RobotCatalog' object has no attribute 'filter_robots'`

- [ ] **Step 3: Add `filter_robots` and `_matches_filter` to the catalog**

Append these methods inside the `RobotCatalog` class in `web/backend/rdsa_web/catalog.py` (after `get_robots_by_category`):

```python
    def filter_robots(self, flt: RobotFilter) -> list[RobotConfig]:
        if flt.is_empty():
            return self.get_all_robots()
        return [r for r in self._robots.values() if self._matches_filter(r, flt)]

    @staticmethod
    def _matches_filter(r: RobotConfig, flt: RobotFilter) -> bool:
        s = r.specifications
        if flt.category is not None and r.category != flt.category:
            return False
        if flt.min_payload is not None and s.payload_kg < flt.min_payload:
            return False
        if flt.max_payload is not None and s.payload_kg > flt.max_payload:
            return False
        if flt.min_reach is not None and s.reach_mm < flt.min_reach:
            return False
        if flt.max_reach is not None and s.reach_mm > flt.max_reach:
            return False
        if (
            flt.degrees_of_freedom is not None
            and s.degrees_of_freedom != flt.degrees_of_freedom
        ):
            return False
        if flt.collaborative_only is True and not s.collaborative:
            return False
        if any(tag not in r.tags for tag in flt.required_tags):
            return False
        if flt.search_text and not RobotCatalog._matches_search(r, flt.search_text):
            return False
        return True
```

Note: `_matches_search` is added in Task 5. The `search_text` branch is only reached when `search_text` is non-empty; the filter tests in this task all leave it empty, so they pass before Task 5. Do not run a `search_text` filter until Task 5 is complete.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_filter.py -v`
Expected: all 5 tests PASS

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/catalog.py web/backend/tests/test_filter.py
git commit -m "feat(web): add robot filtering with parity tests"
```

---

## Task 5: Search logic

**Files:**
- Modify: `web/backend/rdsa_web/catalog.py` (add `search_robots`, `_matches_search`)
- Create: `web/backend/tests/test_search.py`

- [ ] **Step 1: Write the failing search tests**

`web/backend/tests/test_search.py`:

```python
from rdsa_web.catalog import RobotCatalog
from rdsa_web.models import RobotFilter


def _cat(p):
    return RobotCatalog.from_file(p)


def test_search_matches_display_name(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.search_robots("UR3")
    assert any(r.id == "ur3" for r in result)


def test_search_is_case_insensitive(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    assert cat.search_robots("ur3") == cat.search_robots("UR3")


def test_search_matches_tag(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.search_robots("collaborative")
    assert any(r.id == "ur3" for r in result)


def test_search_via_filter_search_text(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    result = cat.filter_robots(RobotFilter(search_text="UR3"))
    assert any(r.id == "ur3" for r in result)


def test_search_no_match_returns_empty(robots_yaml_path):
    cat = _cat(robots_yaml_path)
    assert cat.search_robots("zzzznotarobot") == []
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_search.py -v`
Expected: FAIL with `AttributeError: 'RobotCatalog' object has no attribute 'search_robots'`

- [ ] **Step 3: Add search to the catalog**

Append these methods inside the `RobotCatalog` class in `web/backend/rdsa_web/catalog.py` (after `_matches_filter`):

```python
    def search_robots(self, term: str) -> list[RobotConfig]:
        if not term:
            return self.get_all_robots()
        return [r for r in self._robots.values() if self._matches_search(r, term)]

    @staticmethod
    def _matches_search(r: RobotConfig, term: str) -> bool:
        needle = term.lower()
        haystacks = [r.display_name, r.description, r.category, *r.tags]
        return any(needle in h.lower() for h in haystacks)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_search.py tests/test_filter.py -v`
Expected: all tests PASS (filter tests still green, including the `search_text` branch now)

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/catalog.py web/backend/tests/test_search.py
git commit -m "feat(web): add case-insensitive robot search with parity tests"
```

---

## Task 6: Package validation

**Files:**
- Create: `web/backend/rdsa_web/validation.py`
- Create: `web/backend/tests/test_validation.py`

- [ ] **Step 1: Write the failing validation tests**

`web/backend/tests/test_validation.py` (uses monkeypatch so the test does not depend on which ROS packages are actually installed):

```python
import rdsa_web.validation as validation
from rdsa_web.models import RobotConfig


def _robot(required):
    return RobotConfig(
        id="x",
        display_name="X",
        urdf_package="x_description",
        required_packages=required,
    )


def test_no_missing_when_all_present(monkeypatch):
    monkeypatch.setattr(
        validation, "_package_exists", lambda name: True
    )
    robot = _robot(["a_pkg", "b_pkg"])
    assert validation.get_missing_packages(robot) == []
    assert validation.validate_robot_packages(robot) is True


def test_reports_missing(monkeypatch):
    present = {"a_pkg"}
    monkeypatch.setattr(
        validation, "_package_exists", lambda name: name in present
    )
    robot = _robot(["a_pkg", "b_pkg"])
    assert validation.get_missing_packages(robot) == ["b_pkg"]
    assert validation.validate_robot_packages(robot) is False


def test_empty_required_is_valid(monkeypatch):
    monkeypatch.setattr(validation, "_package_exists", lambda name: False)
    robot = _robot([])
    assert validation.get_missing_packages(robot) == []
    assert validation.validate_robot_packages(robot) is True
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_validation.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'rdsa_web.validation'`

- [ ] **Step 3: Write the validation module**

`web/backend/rdsa_web/validation.py`:

```python
"""Robot package validation via ament_index_python."""
from __future__ import annotations

from ament_index_python.packages import (
    PackageNotFoundError,
    get_package_share_directory,
)

from .models import RobotConfig


def _package_exists(name: str) -> bool:
    try:
        get_package_share_directory(name)
        return True
    except PackageNotFoundError:
        return False


def get_missing_packages(robot: RobotConfig) -> list[str]:
    return [p for p in robot.required_packages if not _package_exists(p)]


def validate_robot_packages(robot: RobotConfig) -> bool:
    return not get_missing_packages(robot)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_validation.py -v`
Expected: all 3 tests PASS

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/validation.py web/backend/tests/test_validation.py
git commit -m "feat(web): add robot package validation via ament_index"
```

---

## Task 7: Wire the API endpoints

**Files:**
- Modify: `web/backend/rdsa_web/app.py`
- Modify: `web/backend/tests/test_api.py`

- [ ] **Step 1: Write the failing API tests**

Append to `web/backend/tests/test_api.py`:

```python
from pathlib import Path

from rdsa_web.catalog import RobotCatalog

# web/backend/tests/test_api.py -> repo root is 3 levels up.
ROBOTS_YAML = (
    Path(__file__).resolve().parents[3]
    / "robot_description_setup_assistant"
    / "config"
    / "robots.yaml"
)


def _client():
    app = create_app(catalog=RobotCatalog.from_file(ROBOTS_YAML))
    return TestClient(app)


def test_get_categories():
    resp = _client().get("/api/categories")
    assert resp.status_code == 200
    assert len(resp.json()) == 3


def test_get_robots():
    resp = _client().get("/api/robots")
    assert resp.status_code == 200
    assert len(resp.json()) == 20


def test_get_robot_by_id():
    resp = _client().get("/api/robots/ur3")
    assert resp.status_code == 200
    assert resp.json()["display_name"] == "UR3"


def test_get_robot_by_id_404():
    resp = _client().get("/api/robots/nope")
    assert resp.status_code == 404


def test_filter_robots_endpoint():
    resp = _client().post("/api/robots/filter", json={"category": "universal_robots"})
    assert resp.status_code == 200
    assert len(resp.json()) == 9


def test_validate_endpoint_shape():
    resp = _client().get("/api/robots/ur3/validate")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {"ok", "missing_packages"}
    assert isinstance(body["missing_packages"], list)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/test_api.py -v`
Expected: FAIL — `create_app()` does not accept a `catalog` argument and the new routes do not exist.

- [ ] **Step 3: Rewrite `app.py` to take a catalog and serve the routes**

Replace the contents of `web/backend/rdsa_web/app.py`:

```python
"""FastAPI application factory and routes."""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException

from .catalog import RobotCatalog
from .models import CategoryInfo, RobotConfig, RobotFilter
from .validation import get_missing_packages


def _default_catalog() -> RobotCatalog:
    """Locate robots.yaml: env override first, then the installed package."""
    override = os.environ.get("RDSA_ROBOTS_YAML")
    if override:
        return RobotCatalog.from_file(Path(override))
    from ament_index_python.packages import get_package_share_directory

    share = Path(get_package_share_directory("robot_description_setup_assistant"))
    return RobotCatalog.from_file(share / "config" / "robots.yaml")


def create_app(catalog: RobotCatalog | None = None) -> FastAPI:
    app = FastAPI(title="RDSA Web", version="0.1.0")
    catalog = catalog or _default_catalog()

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/categories", response_model=list[CategoryInfo])
    def categories() -> list[CategoryInfo]:
        return catalog.get_categories()

    @app.get("/api/robots", response_model=list[RobotConfig])
    def robots() -> list[RobotConfig]:
        return catalog.get_all_robots()

    @app.post("/api/robots/filter", response_model=list[RobotConfig])
    def filter_robots(flt: RobotFilter) -> list[RobotConfig]:
        return catalog.filter_robots(flt)

    @app.get("/api/robots/{robot_id}", response_model=RobotConfig)
    def robot(robot_id: str) -> RobotConfig:
        found = catalog.get_robot_by_id(robot_id)
        if found is None:
            raise HTTPException(status_code=404, detail=f"unknown robot: {robot_id}")
        return found

    @app.get("/api/robots/{robot_id}/validate")
    def validate(robot_id: str) -> dict:
        found = catalog.get_robot_by_id(robot_id)
        if found is None:
            raise HTTPException(status_code=404, detail=f"unknown robot: {robot_id}")
        missing = get_missing_packages(found)
        return {"ok": not missing, "missing_packages": missing}

    return app


app = create_app()
```

Note: `/api/robots/{robot_id}` is declared after `/api/robots/filter` so the literal `filter` path is not captured as a `robot_id`. Keep this order.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web/backend && . .venv/bin/activate && pytest tests/ -v`
Expected: every test across all files PASSES.

The module-level `app = create_app()` calls `_default_catalog()`, which needs `RDSA_ROBOTS_YAML` or the installed ROS package. For the test process, set the env so import succeeds:

Run: `cd web/backend && . .venv/bin/activate && RDSA_ROBOTS_YAML="$(cd ../.. && pwd)/robot_description_setup_assistant/config/robots.yaml" pytest tests/ -v`
Expected: all tests PASS.

- [ ] **Step 5: Commit**

```bash
git add web/backend/rdsa_web/app.py web/backend/tests/test_api.py
git commit -m "feat(web): wire catalog/filter/validate API endpoints"
```

---

## Task 8: ros2 launch entry to start uvicorn

**Files:**
- Create: `robot_description_setup_assistant/launch/webui.launch.py`

- [ ] **Step 1: Write the launch file**

`robot_description_setup_assistant/launch/webui.launch.py`:

```python
"""Launch the RDSA web UI backend (uvicorn serving FastAPI)."""
import os

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, ExecuteProcess
from launch.substitutions import LaunchConfiguration


def generate_launch_description():
    share = get_package_share_directory("robot_description_setup_assistant")
    robots_yaml = os.path.join(share, "config", "robots.yaml")

    host = LaunchConfiguration("host")
    port = LaunchConfiguration("port")

    return LaunchDescription([
        DeclareLaunchArgument("host", default_value="127.0.0.1"),
        DeclareLaunchArgument("port", default_value="8000"),
        ExecuteProcess(
            cmd=[
                "uvicorn", "rdsa_web.app:app",
                "--host", host,
                "--port", port,
            ],
            additional_env={"RDSA_ROBOTS_YAML": robots_yaml},
            output="screen",
        ),
    ])
```

- [ ] **Step 2: Verify the launch file parses**

This starts a long-running server, so verify it builds a valid `LaunchDescription` without launching the server:

Run:
```bash
cd web/backend && . .venv/bin/activate && cd ../.. && \
python3 -c "import sys; sys.argv=['x']; \
import importlib.util as u; \
s=u.spec_from_file_location('webui','robot_description_setup_assistant/launch/webui.launch.py'); \
m=u.module_from_spec(s); s.loader.exec_module(m); \
ld=m.generate_launch_description(); print('actions:', len(ld.entities))"
```
Expected: `actions: 3` (two launch args + one process), no exceptions.

- [ ] **Step 3: Smoke-test the server manually (optional, not committed)**

Run (Ctrl-C to stop after checking):
```bash
cd web/backend && . .venv/bin/activate && \
RDSA_ROBOTS_YAML="$(cd ../.. && pwd)/robot_description_setup_assistant/config/robots.yaml" \
uvicorn rdsa_web.app:app --port 8000 &
sleep 2 && curl -s localhost:8000/api/robots | head -c 80 && echo && kill %1
```
Expected: a JSON array beginning with robot data; process stops.

- [ ] **Step 4: Commit**

```bash
git add robot_description_setup_assistant/launch/webui.launch.py
git commit -m "feat(web): add ros2 launch entry to start the web backend"
```

---

## Task 9: Minimal React smoke frontend

**Files:**
- Create: `web/frontend/package.json`
- Create: `web/frontend/tsconfig.json`
- Create: `web/frontend/vite.config.ts`
- Create: `web/frontend/index.html`
- Create: `web/frontend/src/api.ts`
- Create: `web/frontend/src/App.tsx`
- Create: `web/frontend/src/main.tsx`
- Create: `web/frontend/src/__tests__/App.test.tsx`

- [ ] **Step 1: Create the package manifest**

`web/frontend/package.json`:

```json
{
  "name": "rdsa-frontend",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@testing-library/react": "^16.0.0",
    "@testing-library/jest-dom": "^6.4.0",
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.1",
    "jsdom": "^24.1.0",
    "typescript": "^5.5.3",
    "vite": "^5.3.4",
    "vitest": "^2.0.4"
  }
}
```

- [ ] **Step 2: Create TypeScript + Vite config**

`web/frontend/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "useDefineForClassFields": true,
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "types": ["vitest/globals", "@testing-library/jest-dom"]
  },
  "include": ["src"]
}
```

`web/frontend/vite.config.ts`:

```typescript
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  test: {
    globals: true,
    environment: "jsdom",
  },
});
```

- [ ] **Step 3: Create the entry HTML + main**

`web/frontend/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Robot Description Setup Assistant</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`web/frontend/src/main.tsx`:

```tsx
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
```

- [ ] **Step 4: Create the API client and the smoke component**

`web/frontend/src/api.ts`:

```typescript
export interface RobotConfig {
  id: string;
  display_name: string;
  category: string;
}

export async function fetchRobots(
  fetchImpl: typeof fetch = fetch,
): Promise<RobotConfig[]> {
  const resp = await fetchImpl("/api/robots");
  if (!resp.ok) throw new Error(`fetch /api/robots failed: ${resp.status}`);
  return (await resp.json()) as RobotConfig[];
}
```

`web/frontend/src/App.tsx`:

```tsx
import { useEffect, useState } from "react";
import { fetchRobots, type RobotConfig } from "./api";

export function App() {
  const [robots, setRobots] = useState<RobotConfig[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchRobots()
      .then(setRobots)
      .catch((e) => setError(String(e)));
  }, []);

  if (error) return <p role="alert">{error}</p>;

  return (
    <main>
      <h1>Robot Catalog</h1>
      <p>{robots.length} robots</p>
      <ul>
        {robots.map((r) => (
          <li key={r.id}>{r.display_name}</li>
        ))}
      </ul>
    </main>
  );
}
```

- [ ] **Step 5: Write the component test**

`web/frontend/src/__tests__/App.test.tsx`:

```tsx
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fetchRobots } from "../api";
import { App } from "../App";

vi.mock("../api", () => ({
  fetchRobots: vi.fn(),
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
});
```

- [ ] **Step 6: Install deps and run the test**

Run:
```bash
cd web/frontend && npm install && npm test
```
Expected: `App > renders the robot list from the API` PASSES.

- [ ] **Step 7: Build to confirm the toolchain is wired**

Run: `cd web/frontend && npm run build`
Expected: build succeeds, emits `dist/`.

- [ ] **Step 8: Commit**

```bash
git add web/frontend/package.json web/frontend/package-lock.json web/frontend/tsconfig.json web/frontend/vite.config.ts web/frontend/index.html web/frontend/src/api.ts web/frontend/src/App.tsx web/frontend/src/main.tsx web/frontend/src/__tests__/App.test.tsx
git commit -m "feat(web): add minimal React smoke frontend with Vitest test"
```

---

## Task 10: Ignore build artifacts

**Files:**
- Modify: `.gitignore` (repo root)

- [ ] **Step 1: Append ignores for web build output**

Append to `.gitignore`:

```gitignore
# Web UI build artifacts
web/backend/.venv/
web/backend/**/__pycache__/
web/backend/*.egg-info/
web/frontend/node_modules/
web/frontend/dist/
```

- [ ] **Step 2: Verify nothing stray is tracked**

Run: `git status --porcelain`
Expected: no `.venv`, `node_modules`, `dist`, or `__pycache__` entries listed.

- [ ] **Step 3: Commit**

```bash
git add .gitignore
git commit -m "chore(web): ignore web build artifacts"
```

---

## Definition of done (P0)

- `cd web/backend && . .venv/bin/activate && RDSA_ROBOTS_YAML=<repo>/robot_description_setup_assistant/config/robots.yaml pytest tests/ -v` — all green.
- `cd web/frontend && npm test` — green.
- `cd web/frontend && npm run build` — succeeds.
- `ros2 launch robot_description_setup_assistant webui.launch.py` starts uvicorn; `curl localhost:8000/api/robots` returns 20 robots. (Requires the package to be built/installed so the launch file is on the ament index — covered by the existing colcon build; not asserted by automated tests in P0.)
- No Qt/RViz code touched. C++ `RobotConfigManager` remains in place until P4.

## Notes for the executor

- The venv MUST be created with `--system-site-packages` so `ament_index_python` and `xacro` (ROS system packages) are importable.
- Route declaration order in `app.py` matters: `/api/robots/filter` before `/api/robots/{robot_id}`.
- Parity counts (20 robots, 3 categories, 9 universal_robots) are derived from the current `robots.yaml`; if the YAML changes, update the test expectations.
- This plan delivers the API contract only. The 3D viewer (`/urdf`, `/meshes`) is P1; the real catalog UI is P2. Keep the smoke frontend minimal.
