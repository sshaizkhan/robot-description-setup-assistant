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
