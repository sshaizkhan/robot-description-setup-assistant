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
