import { describe, expect, it } from "vitest";
import { resolvePackageUrl } from "../meshUrl";
import { optimizedMeshUrl } from "../meshUrl";

describe("resolvePackageUrl", () => {
  it("maps a package:// URL to the mesh base route", () => {
    expect(
      resolvePackageUrl("/meshes", "package://ur_description/meshes/ur3/base.dae"),
    ).toBe("/meshes/ur_description/meshes/ur3/base.dae");
  });

  it("passes through non-package URLs unchanged", () => {
    expect(resolvePackageUrl("/meshes", "file:///abs/x.stl")).toBe(
      "file:///abs/x.stl",
    );
  });

  it("handles a trailing slash on the mesh base", () => {
    expect(
      resolvePackageUrl("/meshes/", "package://pkg/a/b.stl"),
    ).toBe("/meshes/pkg/a/b.stl");
  });
});

describe("optimizedMeshUrl", () => {
  it("maps a visual .dae under meshBase to the optimized .glb URL", () => {
    expect(
      optimizedMeshUrl(
        "/meshes",
        "/meshes-opt",
        "/meshes/abb_robot_descriptions/meshes/irb/visual/link_1.dae",
      ),
    ).toBe("/meshes-opt/abb_robot_descriptions/meshes/irb/visual/link_1.glb");
  });

  it("maps a visual .stl too", () => {
    expect(
      optimizedMeshUrl("/meshes", "/meshes-opt", "/meshes/p/meshes/r/visual/l.stl"),
    ).toBe("/meshes-opt/p/meshes/r/visual/l.glb");
  });

  it("returns null for collision meshes", () => {
    expect(
      optimizedMeshUrl("/meshes", "/meshes-opt", "/meshes/p/meshes/r/collision/l.stl"),
    ).toBeNull();
  });

  it("returns null for URLs outside meshBase or non-mesh extensions", () => {
    expect(optimizedMeshUrl("/meshes", "/meshes-opt", "/other/x/visual/l.dae")).toBeNull();
    expect(
      optimizedMeshUrl("/meshes", "/meshes-opt", "/meshes/p/visual/readme.txt"),
    ).toBeNull();
  });

  it("handles trailing slashes on the bases", () => {
    expect(
      optimizedMeshUrl("/meshes/", "/meshes-opt/", "/meshes/p/visual/l.dae"),
    ).toBe("/meshes-opt/p/visual/l.glb");
  });
});
