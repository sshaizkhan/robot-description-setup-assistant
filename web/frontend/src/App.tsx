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
