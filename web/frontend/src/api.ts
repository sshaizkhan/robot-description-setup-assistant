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
