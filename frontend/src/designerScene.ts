/**
 * What the Robot Designer's viewport draws (#301): the links of a RobotDefinition at its
 * reference pose (every joint at 0), their geometry, a triad for each frame and an arrow for
 * each joint axis. Each pickable object carries the id of its entity in userData.entity, the same
 * id that the tree, the inspector and the diagnostics select.
 *
 * Nothing is placed by a guess: a link whose joint has no origin yet, a frame without a
 * transform and a mesh without a unit or bytes are left out and listed, so that the view can say
 * the geometry is partial.
 *
 * Mesh files are decoded once (#333). The scene is built again on every selection and edit, and
 * a project names the same bytes for many links (the archive keeps one blob per digest), so the
 * decoded geometry is kept by the bytes and shared by every mesh drawn from them. It is freed by
 * releaseMeshes when the project's files change. In the light view a mesh is drawn as its
 * bounding box, and only the box is kept: what a tab that ran out of memory opens in.
 */
import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { checkInertia } from "./physical";
import type { Geometry, Link, RobotDefinition, Transform } from "./robotDefinition";

export const UNIT_SCALE: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254 };
const ACCENT = 0x187a44;
const AXIS = 0xd97706;
const BONE = 0x8b949e;
const BODY = 0xb8c0c6;
const COLLISION = 0xc2410c;
const MASS = 0x1f2937;
const WRONG = 0xdc2626;

/** A transform of the definition as a matrix: R = Rz Ry Rx, as URDF; or a quaternion. */
export function matrixOf(t: Transform | undefined): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (!t) return m;
  const q = t.quaternion_xyzw
    ? new THREE.Quaternion(...t.quaternion_xyzw)
    : new THREE.Quaternion().setFromEuler(new THREE.Euler(...(t.rpy_rad ?? [0, 0, 0]), "ZYX"));
  return m.compose(new THREE.Vector3(...t.translation_m), q, new THREE.Vector3(1, 1, 1));
}

export interface Placement {
  /** Link id -> its pose in the root link's frame, at the reference pose. */
  links: Map<string, THREE.Matrix4>;
  /** Links that cannot be placed: a joint on the way has no origin, or none reaches them. */
  unplaced: string[];
}

/** The motion of a joint at a value: a turn about its axis (rad) or a slide along it (m). */
function motion(type: string, axis: [number, number, number] | undefined, value: number): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (!value || !axis || type === "fixed") return m;
  const a = new THREE.Vector3(...axis).normalize();
  if (type === "prismatic") return m.makeTranslation(a.multiplyScalar(value));
  return m.makeRotationAxis(a, value);
}

/**
 * Forward kinematics from the root, at the reference pose or at given joint values (#302). A
 * coupled joint follows its lead: multiplier * lead + offset.
 */
export function place(d: RobotDefinition, values: Record<string, number> = {}): Placement {
  const valueOf = (id: string, depth = 0): number => {
    const j = (d.joints ?? []).find((x) => x.id === id);
    if (j?.coupling && depth < 16) return j.coupling.multiplier * valueOf(j.coupling.joint, depth + 1) + (j.coupling.offset ?? 0);
    return values[id] ?? 0;
  };
  const links = new Map<string, THREE.Matrix4>();
  if (d.root && (d.links ?? []).some((l) => l.id === d.root)) links.set(d.root, new THREE.Matrix4());
  for (let grew = true; grew; ) {
    grew = false;
    for (const j of d.joints ?? []) {
      const parent = links.get(j.parent);
      if (!parent || links.has(j.child) || !j.origin) continue;
      if (!(d.links ?? []).some((l) => l.id === j.child)) continue;
      links.set(j.child, parent.clone().multiply(matrixOf(j.origin)).multiply(motion(j.type, j.axis, valueOf(j.id))));
      grew = true;
    }
  }
  return { links, unplaced: (d.links ?? []).map((l) => l.id).filter((id) => !links.has(id)) };
}

export interface SceneStatus {
  unplaced: string[]; // entity ids that are not drawn, because where they are is unknown
  meshesShown: number;
  /** Meshes drawn as boxes in the light view. */
  meshesBoxed?: number;
  meshesMissing: string[]; // "link1/body: no length unit", "base_link/body: file not opened"
}

export interface SceneOptions {
  selected: string | null;
  hidden: ReadonlySet<string>;
  isolated: string | null;
  /** The bytes of mesh files by the path the definition gives, as opened from a project. */
  meshes?: ReadonlyMap<string, Uint8Array>;
  /** Joint values to draw at (#302); the reference pose where none is given. */
  values?: Record<string, number>;
  /** Drawn see-through, without pick targets: the pose before an edit (#302). */
  ghost?: boolean;
  /** Names beside the triads of frames and joints (#302). */
  labels?: boolean;
  labelOf?: (id: string) => string;
  /** What is drawn (#303): visual and collision geometry, and the mass overlay. */
  layers?: Layers;
  /** Meshes drawn as their bounding boxes, to save memory (#333). */
  light?: boolean;
}

export interface Layers {
  visual: boolean;
  collision: boolean;
  /** Centre of mass, principal axes of inertia and the equivalent uniform ellipsoid. */
  inertia: boolean;
}
export const DEFAULT_LAYERS: Layers = { visual: true, collision: true, inertia: false };

/** A name that always faces the camera. None where the browser draws no 2D canvas (tests). */
function label(text: string): THREE.Sprite | null {
  const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
  const context = canvas?.getContext?.("2d") ?? null;
  if (!canvas || !context) return null;
  const size = 28;
  context.font = `600 ${size}px sans-serif`;
  canvas.width = Math.ceil(context.measureText(text).width) + 16;
  canvas.height = size + 12;
  context.font = `600 ${size}px sans-serif`;
  context.fillStyle = "rgba(255,255,255,0.85)";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#14171c";
  context.fillText(text, 8, size);
  const texture = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  const height = 0.014;
  sprite.scale.set((height * canvas.width) / canvas.height, height, 1);
  sprite.center.set(0, 0);
  sprite.renderOrder = 12;
  return sprite;
}

function material(color: number, selected: boolean, transparent = false) {
  return new THREE.MeshStandardMaterial({
    color: selected ? ACCENT : color,
    emissive: selected ? ACCENT : 0x000000,
    emissiveIntensity: selected ? 0.35 : 0,
    roughness: 0.6,
    metalness: 0.1,
    transparent,
    opacity: transparent ? 0.75 : 1,
  });
}

function triad(length: number, entity: string, selected: boolean): THREE.Group {
  const group = new THREE.Group();
  const scale = selected ? 1.6 : 1;
  for (const [direction, color] of [
    [new THREE.Vector3(1, 0, 0), 0xe5484d],
    [new THREE.Vector3(0, 1, 0), 0x30a46c],
    [new THREE.Vector3(0, 0, 1), 0x3e63dd],
  ] as const) {
    const arrow = new THREE.ArrowHelper(direction, new THREE.Vector3(), length * scale, color, length * 0.25 * scale, length * 0.12 * scale);
    arrow.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) {
        m.depthTest = false;
        m.transparent = true;
      }
      o.renderOrder = 10;
    });
    group.add(arrow);
  }
  // Something the pointer can hit: arrows are lines.
  const knob = new THREE.Mesh(new THREE.SphereGeometry(length * (selected ? 0.12 : 0.16), 16, 12), material(selected ? ACCENT : 0x6b7280, selected));
  knob.userData.entity = entity;
  knob.renderOrder = 11;
  group.add(knob);
  group.userData.entity = entity;
  return group;
}

function meshGeometry(g: Geometry, bytes: Uint8Array): THREE.BufferGeometry | null {
  const path = (g.mesh?.path ?? "").toLowerCase();
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  if (path.endsWith(".stl")) return new STLLoader().parse(buffer);
  if (path.endsWith(".obj")) {
    const parts: THREE.BufferGeometry[] = [];
    new OBJLoader().parse(new TextDecoder().decode(bytes)).traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) parts.push(mesh.geometry as THREE.BufferGeometry);
    });
    for (const extra of parts.slice(1)) extra.dispose();
    return parts[0] ?? null;
  }
  return null;
}

/** What the bytes of one file decode to, by the reader (the extension): geometry, or its box. */
type Decoded = { geometry: THREE.BufferGeometry | null; box?: THREE.Box3 | null; unreadable?: boolean };
const decoded = new WeakMap<Uint8Array, Map<string, Decoded>>();

function readerOf(g: Geometry): string {
  return (g.mesh?.path ?? "").toLowerCase().split(".").pop() ?? "";
}

function decode(g: Geometry, bytes: Uint8Array): THREE.BufferGeometry | null {
  try {
    const geometry = meshGeometry(g, bytes);
    if (geometry) geometry.userData.shared = true;
    return geometry;
  } catch {
    return null;
  }
}

/** The geometry of the bytes, decoded once and shared: a mesh drawn from it must not dispose it. */
export function sharedGeometry(g: Geometry, bytes: Uint8Array, light = false): Decoded {
  const reader = readerOf(g);
  let byReader = decoded.get(bytes);
  if (!byReader) decoded.set(bytes, (byReader = new Map()));
  let found = byReader.get(reader);
  if (!found) byReader.set(reader, (found = { geometry: null }));
  if (light) {
    if (found.box === undefined && !found.unreadable) {
      const geometry = found.geometry ?? decode(g, bytes);
      geometry?.computeBoundingBox();
      found.box = geometry?.boundingBox?.clone() ?? null;
      found.unreadable = !geometry;
    }
    // The light view keeps the box and nothing else: the decoded triangles are let go.
    found.geometry?.dispose();
    found.geometry = null;
  } else if (!found.geometry && !found.unreadable) {
    found.geometry = decode(g, bytes);
    found.unreadable = !found.geometry;
  }
  return found;
}

/** Free the decoded geometry of files the page no longer holds (#333). */
export function releaseMeshes(files: Iterable<Uint8Array>): void {
  for (const bytes of files) {
    for (const found of decoded.get(bytes)?.values() ?? []) found.geometry?.dispose();
    decoded.delete(bytes);
  }
}

/** Bytes of the mesh files a definition draws, each file counted once. */
export function meshBytes(d: RobotDefinition, meshes: ReadonlyMap<string, Uint8Array> | undefined): number {
  const seen = new Set<Uint8Array>();
  for (const link of d.links ?? []) {
    for (const g of link.geometry ?? []) {
      const bytes = g.shape === "mesh" && g.mesh?.path ? meshes?.get(g.mesh.path) : undefined;
      if (bytes) seen.add(bytes);
    }
  }
  return [...seen].reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

function shape(g: Geometry, link: string, selected: boolean, options: SceneOptions, status: SceneStatus, as: "visual" | "collision"): THREE.Object3D | null {
  let geometry: THREE.BufferGeometry | null = null;
  let scale = 1;
  if (g.shape === "box" && g.size_m) geometry = new THREE.BoxGeometry(...g.size_m);
  else if (g.shape === "sphere" && g.radius_m) geometry = new THREE.SphereGeometry(g.radius_m, 24, 16);
  else if (g.shape === "cylinder" && g.radius_m && g.length_m) {
    geometry = new THREE.CylinderGeometry(g.radius_m, g.radius_m, g.length_m, 24);
    geometry.rotateX(Math.PI / 2); // URDF cylinders lie along z
  } else if (g.shape === "mesh") {
    const where = `${link}/${g.id}${as === "collision" ? " (collision)" : ""}`;
    const unit = g.mesh?.unit;
    const bytes = g.mesh?.path ? options.meshes?.get(g.mesh.path) : undefined;
    if (!unit || !(unit in UNIT_SCALE)) {
      status.meshesMissing.push(`${where}: no length unit`);
      return null;
    }
    if (!bytes) {
      status.meshesMissing.push(`${where}: file not opened`);
      return null;
    }
    const found = sharedGeometry(g, bytes, options.light);
    if (options.light && found.box) {
      // A box where the mesh is, with the size and place the mesh has, drawn in its own geometry.
      const size = found.box.getSize(new THREE.Vector3());
      geometry = new THREE.BoxGeometry(Math.max(size.x, 1e-6), Math.max(size.y, 1e-6), Math.max(size.z, 1e-6));
      const centre = found.box.getCenter(new THREE.Vector3());
      geometry.translate(centre.x, centre.y, centre.z);
      status.meshesBoxed = (status.meshesBoxed ?? 0) + 1;
    } else geometry = found.geometry;
    if (!geometry) {
      status.meshesMissing.push(`${where}: this view cannot read the file`);
      return null;
    }
    scale = UNIT_SCALE[unit];
    status.meshesShown += 1;
  }
  if (!geometry) return null;
  // Collision is an orange wireframe, never the selection green, and only what is really there.
  const mesh = new THREE.Mesh(
    geometry,
    as === "collision" ? new THREE.MeshBasicMaterial({ color: selected ? ACCENT : COLLISION, wireframe: true, transparent: true, opacity: 0.9 }) : material(BODY, selected),
  );
  if (as === "collision") mesh.userData.collision = true;
  mesh.scale.setScalar(scale);
  const holder = new THREE.Group();
  holder.applyMatrix4(matrixOf(g.origin));
  holder.add(mesh);
  mesh.userData.entity = link;
  mesh.userData.geometry = true; // a place on the part, which picking may hit (#302)
  return holder;
}

/**
 * The centre of mass with the principal axes of inertia, and the uniform solid ellipsoid with
 * the same mass and inertia. A tensor no body has gets a red marker and no ellipsoid.
 */
function massOverlay(link: Link, index: number, selected: boolean): THREE.Object3D | null {
  const com = link.inertial?.center_of_mass;
  if (!com) return null;
  const group = new THREE.Group();
  group.applyMatrix4(matrixOf(com));
  group.name = `mass:${link.id}`;
  const check = checkInertia(link, index);
  const bad = check.diagnostics.length > 0;
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.008, 16, 12), new THREE.MeshBasicMaterial({ color: bad ? WRONG : MASS, depthTest: false }));
  marker.renderOrder = 13;
  marker.userData.entity = link.id;
  marker.userData.mass = bad ? "invalid" : "com";
  group.add(marker);
  if (check.principal && !bad) {
    const axes = new THREE.Matrix4().setFromMatrix3(check.principal.axes);
    const holder = new THREE.Group();
    holder.applyMatrix4(axes);
    holder.name = "principal";
    for (const [i, color] of [[0, 0xe5484d], [1, 0x30a46c], [2, 0x3e63dd]] as const) {
      const dir = new THREE.Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
      const length = check.ellipsoid ? Math.max(check.ellipsoid[i] * 1.2, 0.02) : 0.04;
      const points = [dir.clone().multiplyScalar(-length), dir.clone().multiplyScalar(length)];
      const line = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color, dashSize: 0.006, gapSize: 0.004, depthTest: false }));
      line.computeLineDistances();
      line.renderOrder = 12;
      holder.add(line);
    }
    if (check.ellipsoid && check.ellipsoid.every((a) => a > 0)) {
      const ellipsoid = new THREE.Mesh(
        new THREE.SphereGeometry(1, 24, 16),
        new THREE.MeshBasicMaterial({ color: selected ? ACCENT : MASS, wireframe: true, transparent: true, opacity: 0.35 }),
      );
      ellipsoid.scale.set(...check.ellipsoid);
      ellipsoid.name = "ellipsoid";
      holder.add(ellipsoid);
    }
    group.add(holder);
  }
  return group;
}

/** Whether an entity is drawn, given hidden ids and one isolated entity with its neighbours. */
function shown(d: RobotDefinition, id: string, options: SceneOptions): boolean {
  if (options.hidden.has(id)) return false;
  const only = options.isolated;
  if (!only || only === id) return true;
  const joint = (d.joints ?? []).find((j) => j.id === only);
  if (joint) return id === joint.parent || id === joint.child;
  const frame = (d.frames ?? []).find((f) => f.id === only);
  if (frame) return id === frame.link;
  return (d.frames ?? []).some((f) => f.id === id && f.link === only);
}

/** The scene of a definition, in ROS axes (z up) turned into three.js axes (y up). */
export function buildScene(d: RobotDefinition, options: SceneOptions): { root: THREE.Group; status: SceneStatus } {
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  root.name = "designer";
  const { links, unplaced } = place(d, options.values);
  const status: SceneStatus = { unplaced: [...unplaced], meshesShown: 0, meshesMissing: [] };
  for (const link of d.links ?? []) {
    const pose = links.get(link.id);
    if (!pose || !shown(d, link.id, options)) continue;
    const group = new THREE.Group();
    group.applyMatrix4(pose);
    group.userData.entity = link.id;
    const selected = options.selected === link.id;
    group.add(triad(0.05, link.id, selected));
    const layers = options.layers ?? DEFAULT_LAYERS;
    for (const g of link.geometry ?? []) {
      // A "both" geometry is drawn once: as the visual where visuals are on, else as collision.
      const as = g.role === "collision" ? "collision" : g.role === "visual" ? "visual" : layers.visual ? "visual" : "collision";
      if (as === "visual" ? !layers.visual : !layers.collision) continue;
      const object = shape(g, link.id, selected, options, status, as);
      if (object) group.add(object);
    }
    if (layers.inertia && !options.ghost) {
      const mass = massOverlay(link, (d.links ?? []).indexOf(link), selected);
      if (mass) group.add(mass);
    }
    root.add(group);
  }
  for (const joint of d.joints ?? []) {
    const parent = links.get(joint.parent);
    const child = links.get(joint.child);
    if (!parent || !child) {
      if (!status.unplaced.includes(joint.id)) status.unplaced.push(joint.id);
      continue;
    }
    if (!shown(d, joint.id, options)) continue;
    const selected = options.selected === joint.id;
    const from = new THREE.Vector3().setFromMatrixPosition(parent);
    const to = new THREE.Vector3().setFromMatrixPosition(child);
    const length = from.distanceTo(to);
    if (length > 1e-9) {
      const bone = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, length, 8), material(BONE, selected));
      bone.position.copy(from).add(to).multiplyScalar(0.5);
      bone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
      bone.userData.entity = joint.id;
      root.add(bone);
    }
    const name = options.labels && !options.ghost ? label(options.labelOf?.(joint.id) ?? joint.id) : null;
    if (name) {
      name.position.copy(to).add(new THREE.Vector3(0.015, 0, 0.015));
      root.add(name);
    }
    if (joint.axis && joint.type !== "fixed" && Math.hypot(...joint.axis) > 0) {
      const direction = new THREE.Vector3(...joint.axis).normalize().transformDirection(child);
      const arrow = new THREE.ArrowHelper(direction, to, selected ? 0.16 : 0.11, selected ? ACCENT : AXIS, 0.03, 0.018);
      arrow.userData.entity = joint.id;
      root.add(arrow);
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.11, 10), material(AXIS, selected, true));
      handle.position.copy(to).addScaledVector(direction, 0.055);
      handle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
      handle.userData.entity = joint.id;
      root.add(handle);
    }
  }
  for (const frame of d.frames ?? []) {
    const at = links.get(frame.link);
    if (!at || !frame.transform) {
      status.unplaced.push(frame.id);
      continue;
    }
    if (!shown(d, frame.id, options)) continue;
    const group = triad(frame.role === "tcp" || frame.role === "flange" ? 0.09 : 0.07, frame.id, options.selected === frame.id);
    group.applyMatrix4(at.clone().multiply(matrixOf(frame.transform)));
    const name = options.labels && !options.ghost ? label(options.labelOf?.(frame.id) ?? frame.id) : null;
    if (name) {
      name.position.set(0.012, 0.012, 0.012);
      group.add(name);
    }
    root.add(group);
  }
  if (options.ghost) {
    root.name = "designer-ghost";
    root.traverse((o) => {
      delete o.userData.entity;
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) {
        m.transparent = true;
        m.opacity = 0.25;
        m.depthWrite = false;
      }
    });
  }
  return { root, status };
}

/** The entity of the first pickable object a ray hits, walking up to the one that names it. */
export function entityHit(hits: THREE.Intersection[]): string | null {
  for (const hit of hits) {
    for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) {
      if (typeof o.userData.entity === "string") return o.userData.entity;
    }
  }
  return null;
}
