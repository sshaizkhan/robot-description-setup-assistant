import { describe, expect, it, vi } from "vitest";
import { fetchUrdf } from "../api";

describe("fetchUrdf", () => {
  it("returns the parsed URDF response", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        urdf_xml: "<robot/>",
        mesh_base: "/meshes",
        missing_packages: [],
      }),
    });
    const result = await fetchUrdf("ur3", fakeFetch as unknown as typeof fetch);
    expect(fakeFetch).toHaveBeenCalledWith("/api/robots/ur3/urdf");
    expect(result.urdf_xml).toBe("<robot/>");
    expect(result.mesh_base).toBe("/meshes");
  });

  it("throws on a non-ok response", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    await expect(
      fetchUrdf("nope", fakeFetch as unknown as typeof fetch),
    ).rejects.toThrow("404");
  });
});
