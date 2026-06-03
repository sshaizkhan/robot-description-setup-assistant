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

export interface UrdfResponse {
  urdf_xml: string;
  mesh_base: string;
  missing_packages: string[];
}

export async function fetchUrdf(
  robotId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UrdfResponse> {
  const resp = await fetchImpl(`/api/robots/${robotId}/urdf`);
  if (!resp.ok)
    throw new Error(`fetch /api/robots/${robotId}/urdf failed: ${resp.status}`);
  return (await resp.json()) as UrdfResponse;
}
