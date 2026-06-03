import { useEffect, useState } from "react";
import { fetchRobots, fetchUrdf, type RobotConfig, type UrdfResponse } from "./api";
import { Viewer3D } from "./Viewer3D";

export function App() {
  const [robots, setRobots] = useState<RobotConfig[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [urdf, setUrdf] = useState<UrdfResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    fetchRobots()
      .then(setRobots)
      .catch((e) => setError(String(e)));
  }, []);

  const onSelect = (id: string) => {
    setSelected(id);
    setUrdf(null);
    fetchUrdf(id)
      .then(setUrdf)
      .catch((e) => setError(String(e)));
  };

  if (error) return <p role="alert">{error}</p>;

  return (
    <main>
      <h1>Robot Catalog</h1>
      <p>{robots.length} robots</p>
      <ul>
        {robots.map((r) => (
          <li key={r.id}>
            <button onClick={() => onSelect(r.id)}>{r.display_name}</button>
          </li>
        ))}
      </ul>
      {selected && urdf && (
        <Viewer3D urdfXml={urdf.urdf_xml} meshBase={urdf.mesh_base} />
      )}
    </main>
  );
}
