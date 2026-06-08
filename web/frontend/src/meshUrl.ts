const PACKAGE_PREFIX = "package://";

/**
 * Convert a `package://PKG/rel/path` URL into a backend mesh URL
 * (`<meshBase>/PKG/rel/path`). Non-package URLs are returned unchanged.
 */
export function resolvePackageUrl(meshBase: string, url: string): string {
  if (!url.startsWith(PACKAGE_PREFIX)) return url;
  const base = meshBase.replace(/\/$/, "");
  const rest = url.slice(PACKAGE_PREFIX.length);
  return `${base}/${rest}`;
}

/**
 * Map a resolved visual mesh URL (`<meshBase>/PKG/.../visual/x.dae|stl`) to its
 * optimized binary-glTF URL (`<optBase>/PKG/.../visual/x.glb`). Returns null when
 * there is no optimized variant: URL outside meshBase, not a .dae/.stl, or not a
 * visual mesh (collision meshes are left as-is).
 */
export function optimizedMeshUrl(
  meshBase: string,
  optBase: string,
  url: string,
): string | null {
  const mb = meshBase.replace(/\/$/, "");
  const ob = optBase.replace(/\/$/, "");
  const prefix = `${mb}/`;
  if (!url.startsWith(prefix)) return null;
  if (!url.includes("/visual/")) return null;
  if (!/\.(dae|stl)$/i.test(url)) return null;
  const rest = url.slice(prefix.length).replace(/\.(dae|stl)$/i, ".glb");
  return `${ob}/${rest}`;
}
