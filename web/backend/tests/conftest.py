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
