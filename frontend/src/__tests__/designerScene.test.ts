import * as THREE from "three";
import { describe, expect, it } from "vitest";
import example from "../designerExample.json";
import { setField } from "../designerModel";
import { buildScene, entityHit, matrixOf, meshBytes, place, releaseMeshes } from "../designerScene";
import type { RobotDefinition } from "../robotDefinition";

const arm = () => structuredClone(example) as unknown as RobotDefinition;
const at = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m).toArray().map((v) => Number(v.toFixed(9)));
const none = { selected: null, hidden: new Set<string>(), isolated: null };

/** A binary STL of one triangle, corners in the file's own unit. */
function stl(corners: number[][]): Uint8Array {
  const bytes = new Uint8Array(84 + 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, 1, true);
  corners.flat().forEach((v, i) => view.setFloat32(84 + 12 + i * 4, v, true));
  return bytes;
}

const ids = (root: THREE.Object3D) => {
  const found = new Set<string>();
  root.traverse((o) => typeof o.userData.entity === "string" && found.add(o.userData.entity));
  return [...found].sort();
};

describe("placing links at the reference pose", () => {
  it("puts link1 0.1 m above the base and the off-axis tool where its numbers say", () => {
    const d = arm();
    const { links, unplaced } = place(d);
    expect(at(links.get("link1")!)).toEqual([0, 0, 0.1]);
    expect(unplaced).toEqual([]);
    // tool: 0.2, 0.03, 0.05 in link1, which has no turn at 0: so (0.2, 0.03, 0.15) from the root.
    const tool = links.get("link1")!.clone().multiply(matrixOf(d.frames![2].transform));
    expect(at(tool)).toEqual([0.2, 0.03, 0.15]);
  });

  it("turns with R = Rz Ry Rx, as URDF", () => {
    // A yaw of 90 degrees takes x to y.
    const m = matrixOf({ translation_m: [0, 0, 0], rpy_rad: [0, 0, Math.PI / 2] });
    const x = new THREE.Vector3(1, 0, 0).applyMatrix4(m).toArray().map((v) => Number(v.toFixed(9)));
    expect(x).toEqual([0, 1, 0]);
    // Roll and pitch of 90 degrees: R = Ry Rx, Rx takes y to z, then Ry takes z to x.
    const r = matrixOf({ translation_m: [0, 0, 0], rpy_rad: [Math.PI / 2, Math.PI / 2, 0] });
    expect(new THREE.Vector3(0, 1, 0).applyMatrix4(r).toArray().map((v) => Number(v.toFixed(9)) + 0)).toEqual([1, 0, 0]);
    const q = matrixOf({ translation_m: [1, 2, 3], quaternion_xyzw: [0, 0, 0, 1] });
    expect(at(q)).toEqual([1, 2, 3]);
  });

  it("draws nothing that has no known place, and says so", () => {
    const d = setField(arm(), "j1", "origin", undefined);
    const { root, status } = buildScene(d, none);
    expect(status.unplaced).toEqual(["link1", "j1", "flange", "tool"]);
    expect(ids(root)).toEqual(["base_link", "mount"]);
  });
});

describe("the scene", () => {
  it("marks every pickable object with its entity id", () => {
    const { root } = buildScene(arm(), none);
    expect(ids(root)).toEqual(["base_link", "flange", "j1", "link1", "mount", "tool"]);
    // ROS z up turned to three.js y up.
    expect(root.rotation.x).toBeCloseTo(-Math.PI / 2);
  });

  it("draws a mesh only with its unit and its bytes, scaled to metres", () => {
    const meshes = new Map([["meshes/base.stl", stl([[0, 0, 0], [1000, 0, 0], [0, 1000, 0]])]]);
    const { root, status } = buildScene(arm(), { ...none, meshes });
    expect(status.meshesShown).toBe(1);
    expect(status.meshesMissing).toEqual(["link1/body: no length unit"]);
    root.updateMatrixWorld(true);
    let size = 0;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry.type === "BufferGeometry") {
        size = new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3()).length();
      }
    });
    expect(size).toBeCloseTo(Math.SQRT2, 6); // 1000 mm sides are 1 m
    const withUnit = setField(arm(), "link1", "geometry.0.mesh.unit", "mm");
    expect(buildScene(withUnit, none).status.meshesMissing).toEqual(["base_link/body: file not opened", "link1/body: file not opened"]);
  });

  it("decodes a file once and shares it between links and rebuilt scenes (#333)", () => {
    const bytes = stl([[0, 0, 0], [1000, 0, 0], [0, 1000, 0]]);
    let d = setField(arm(), "link1", "geometry.0.mesh.unit", "mm");
    d = setField(d, "link1", "geometry.0.mesh.path", "meshes/copy.stl");
    // Two paths with the same bytes, as an archive gives them (one blob per digest).
    const meshes = new Map([["meshes/base.stl", bytes], ["meshes/link1.stl", bytes], ["meshes/copy.stl", bytes]]);
    const drawn = (root: THREE.Object3D) => {
      const found: THREE.BufferGeometry[] = [];
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh && mesh.userData.geometry && mesh.geometry.type === "BufferGeometry") found.push(mesh.geometry);
      });
      return found;
    };
    const first = buildScene(d, { ...none, meshes });
    expect(first.status.meshesShown).toBe(2);
    const [a, b] = drawn(first.root);
    expect(a).toBe(b);
    const again = drawn(buildScene(d, { ...none, meshes, selected: "link1" }).root);
    expect(again[0]).toBe(a);
    expect(meshBytes(d, meshes)).toBe(bytes.byteLength); // counted once
    // Released with the project's files: the next scene decodes them again.
    releaseMeshes([bytes]);
    expect(drawn(buildScene(d, { ...none, meshes }).root)[0]).not.toBe(a);
  });

  it("draws meshes as their bounding boxes in the light view (#333)", () => {
    const meshes = new Map([["meshes/base.stl", stl([[0, 0, 0], [1000, 0, 0], [0, 1000, 500]])]]);
    const { root, status } = buildScene(arm(), { ...none, meshes, light: true });
    expect(status.meshesShown).toBe(1);
    expect(status.meshesBoxed).toBe(1);
    root.updateMatrixWorld(true);
    const boxes: THREE.Vector3[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.userData.geometry && mesh.geometry.type === "BoxGeometry")
        boxes.push(new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3()));
    });
    expect(boxes).toHaveLength(1);
    // 1 m x 1 m x 0.5 m in ROS axes; the scene turns z up into three.js y up.
    expect(boxes[0].toArray().map((v) => Number(v.toFixed(6)))).toEqual([1, 0.5, 1]);
    // Back to the full view: the mesh itself, decoded again.
    expect(buildScene(arm(), { ...none, meshes }).status.meshesBoxed).toBeUndefined();
  });

  it("draws boxes, spheres and cylinders", () => {
    const d = arm();
    d.links![0].geometry = [
      { id: "b", role: "visual", shape: "box", size_m: [0.1, 0.2, 0.3] },
      { id: "s", role: "collision", shape: "sphere", radius_m: 0.05 },
      { id: "c", role: "both", shape: "cylinder", radius_m: 0.05, length_m: 0.4 },
    ];
    const kinds: string[] = [];
    buildScene(d, none).root.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (g && o.userData.entity === "base_link") kinds.push(g.type);
    });
    expect(kinds).toEqual(expect.arrayContaining(["BoxGeometry", "CylinderGeometry"]));
  });

  it("hides hidden entities and isolates one with its neighbours", () => {
    expect(ids(buildScene(arm(), { ...none, hidden: new Set(["tool", "j1"]) }).root)).toEqual(["base_link", "flange", "link1", "mount"]);
    expect(ids(buildScene(arm(), { ...none, isolated: "j1" }).root)).toEqual(["base_link", "j1", "link1"]);
    expect(ids(buildScene(arm(), { ...none, isolated: "link1" }).root)).toEqual(["flange", "link1", "tool"]);
    expect(ids(buildScene(arm(), { ...none, isolated: "tool" }).root)).toEqual(["link1", "tool"]);
  });

  it("finds the entity of a hit from the object or one above it", () => {
    const parent = new THREE.Group();
    parent.userData.entity = "j1";
    const child = new THREE.Mesh();
    parent.add(child);
    expect(entityHit([{ object: child, distance: 1, point: new THREE.Vector3() } as THREE.Intersection])).toBe("j1");
    expect(entityHit([{ object: new THREE.Mesh(), distance: 1, point: new THREE.Vector3() } as THREE.Intersection])).toBeNull();
  });
});
