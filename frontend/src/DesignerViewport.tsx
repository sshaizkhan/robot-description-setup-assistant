import { Box, Eye, Focus, Grid3x3, Magnet, Move, RotateCw, Scan, Tags, Weight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { buildScene, DEFAULT_LAYERS, entityHit, matrixOf, meshBytes, releaseMeshes, type Layers, type SceneStatus } from "./designerScene";
import { drawn, lightViewBytes, markDrawing, unfinishedDrawing } from "./drawGuard";
import { parentWorld, stored } from "./frameEdit";
import { disposeObject3D } from "./materials";
import type { RobotDefinition, Vector3 } from "./robotDefinition";
import type { AxisLine } from "./DesignerAxisCandidates";
import type { Trail } from "./DesignerPlayground";
import { useStage } from "./useStage";
import { visibleBox } from "./useModel";

export interface PickHit {
  /** In the root link's frame (ROS axes, metres). */
  point: Vector3;
  /** The outward normal of the face that was hit, in the root's frame; null if not a surface. */
  normal: Vector3 | null;
  entity: string | null;
}

interface Props {
  definition: RobotDefinition;
  /** Shown instead while an edit is previewed and not applied. */
  preview: RobotDefinition | null;
  selected: string;
  hidden: ReadonlySet<string>;
  isolated: string | null;
  meshes: ReadonlyMap<string, Uint8Array>;
  onSelect: (id: string) => void;
  labelOf: (id: string) => string;
  /** Joint values to draw at (#302), with the reference pose as a ghost. */
  values?: Record<string, number> | null;
  /** While set, a click picks a point on the geometry instead of selecting. */
  picking?: boolean;
  onPick?: (hit: PickHit) => void;
  /** 3D handles on the selected joint origin or frame; a drag gives its new pose in the root's frame. */
  handles?: boolean;
  onHandleMove?: (rootPose: THREE.Matrix4) => void;
  onApply?: () => void;
  onCancel?: () => void;
  previewNote?: string | null;
  /** Suggested joint axes (#309), in the root link's frame; the active one is drawn bold. */
  axisLines?: readonly AxisLine[];
  /** The playground's TCP trail and the point at its cursor (#305). */
  trail?: Trail | null;
}

const TRAIL = 0x2563eb;
const RECORDED = 0xdb2777;

/** A trail as lines in the root link's frame, turned like the scene; breaks where a point is unknown. */
export function trailObject(trail: Trail): THREE.Group {
  const group = new THREE.Group();
  group.rotation.x = -Math.PI / 2;
  group.name = "playground-trail";
  const line = (points: (Vector3 | null)[], color: number, name: string) => {
    let run: THREE.Vector3[] = [];
    const flush = () => {
      if (run.length > 1) {
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(run), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.9 }));
        l.renderOrder = 10;
        l.name = name;
        group.add(l);
      }
      run = [];
    };
    for (const p of points) {
      if (p && p.every(Number.isFinite)) run.push(new THREE.Vector3(...p));
      else flush();
    }
    flush();
  };
  line(trail.points, TRAIL, "trail");
  if (trail.recorded) line(trail.recorded, RECORDED, "recorded");
  if (trail.at) {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.008, 16, 12), new THREE.MeshBasicMaterial({ color: TRAIL, depthTest: false }));
    dot.position.set(...trail.at);
    dot.renderOrder = 11;
    dot.name = "trail-cursor";
    group.add(dot);
  }
  return group;
}

/**
 * Free an object's materials after the next frame is drawn. A rebuild of the scene (each step of
 * playback, #305) makes materials of the same kind again: freed at once, the renderer would
 * drop and recompile their shader programs every frame.
 */
function disposeLater(o: THREE.Object3D) {
  requestAnimationFrame(() => requestAnimationFrame(() => disposeObject3D(o)));
}

/** A click, not the end of a drag that turned the camera. */
const CLICK_PX = 4;
export const SNAP_M = 0.005;
export const SNAP_RAD = (5 * Math.PI) / 180;

/** A hit in three.js world space, as a point and a normal of the root link's frame. */
export function hitInRoot(root: THREE.Object3D, hit: THREE.Intersection): PickHit {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const point = hit.point.clone().applyMatrix4(inverse);
  let normal: Vector3 | null = null;
  if (hit.face) {
    const world = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    normal = world.transformDirection(inverse).toArray() as Vector3;
  }
  const clean = (v: number) => Number(v.toPrecision(12)) + 0;
  return { point: point.toArray().map(clean) as Vector3, normal: normal && (normal.map(clean) as Vector3), entity: entityHit([hit]) };
}

/** Whether a hit is on a part's geometry, not on a triad, an arrow or a joint marker. */
export function onGeometry(hit: THREE.Intersection): boolean {
  const o = hit.object as THREE.Mesh;
  return !!o.isMesh && !!hit.face && o.userData.geometry === true;
}

/** The definition in 3D at its reference pose. A click on a link, joint or frame selects it. */
export function DesignerViewport(props: Props) {
  const { definition, preview, selected, hidden, isolated, meshes, onSelect, labelOf } = props;
  const mountRef = useRef<HTMLDivElement>(null);
  const stageRef = useStage(mountRef);
  const rootRef = useRef<THREE.Group | null>(null);
  const [status, setStatus] = useState<SceneStatus>({ unplaced: [], meshesShown: 0, meshesMissing: [] });
  const [showGrid, setShowGrid] = useState(true);
  const [labels, setLabels] = useState(true);
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS);
  const toggle = (layer: keyof Layers) => setLayers((l) => ({ ...l, [layer]: !l[layer] }));
  const [snap, setSnap] = useState(false);
  const [mode, setMode] = useState<"translate" | "rotate">("translate");
  // The component the camera was last fitted to: a new one is fitted once, an edit is not.
  const fitted = useRef<string | null>(null);
  const shown = preview ?? definition;
  const values = props.values ?? undefined;
  const ghosted = !!preview || !!(values && Object.values(values).some((v) => v));
  const label = useRef(labelOf);
  label.current = labelOf;

  // The light view (#333): meshes as boxes, for a project too big for this tab's memory.
  const [crashed] = useState(unfinishedDrawing);
  const [lightChoice, setLightChoice] = useState<{ id: string; light: boolean } | null>(null);
  const bytes = meshBytes(shown, meshes);
  const lightWhy = crashed?.id === shown.id && bytes > 0 ? "crashed" : bytes > lightViewBytes() ? "large" : null;
  const light = lightChoice?.id === shown.id ? lightChoice.light : lightWhy !== null;
  const setLight = (on: boolean) => setLightChoice({ id: shown.id, light: on });

  // Decoded geometry is kept by the bytes of each file; files the page let go are freed here.
  const held = useRef<ReadonlyMap<string, Uint8Array>>(meshes);
  useEffect(() => {
    const before = new Set(held.current.values());
    for (const bytes of meshes.values()) before.delete(bytes);
    releaseMeshes(before);
    held.current = meshes;
  }, [meshes]);
  useEffect(() => () => releaseMeshes(held.current.values()), []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    // Noted until the drawing is on screen: a tab killed while drawing opens light next time.
    if (!light && bytes > 0) markDrawing(shown.id, bytes);
    const { root, status: next } = buildScene(shown, { selected, hidden, isolated, meshes, values, labels, layers, light, labelOf: (id) => label.current(id) });
    stage.scene.add(root);
    rootRef.current = root;
    // The pose before the edit, or the reference pose, see-through.
    const ghost = ghosted ? buildScene(definition, { selected: null, hidden, isolated, meshes, ghost: true, layers, light }).root : null;
    if (ghost) stage.scene.add(ghost);
    setStatus(next);
    let frame = 0;
    if (fitted.current !== shown.id) {
      // After the layout has given the canvas its size: a fit before that misses on a phone.
      frame = requestAnimationFrame(() => {
        fitted.current = shown.id;
        stage.fit(visibleBox(root));
      });
    }
    stage.redraw();
    let painted = requestAnimationFrame(() => (painted = requestAnimationFrame(() => drawn())));
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(painted);
      for (const r of [root, ghost]) {
        if (!r) continue;
        r.removeFromParent();
        disposeLater(r);
      }
      if (rootRef.current === root) rootRef.current = null;
    };
  }, [shown, definition, ghosted, selected, hidden, isolated, meshes, values, labels, layers, light, bytes, stageRef]);

  useEffect(() => stageRef.current?.showGrid(showGrid), [showGrid, stageRef]);

  const trail = props.trail ?? null;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !trail) return;
    const group = trailObject(trail);
    stage.scene.add(group);
    stage.redraw();
    return () => {
      group.removeFromParent();
      disposeObject3D(group);
      stage.redraw();
    };
  }, [trail, stageRef]);

  const pickRef = useRef({ picking: props.picking, onPick: props.onPick, onSelect });
  pickRef.current = { picking: props.picking, onPick: props.onPick, onSelect };
  useEffect(() => {
    const stage = stageRef.current;
    const canvas = stage?.canvas;
    if (!stage || !canvas || !stage.camera) return;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_PX || !rootRef.current) return;
      const box = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - box.left) / box.width) * 2 - 1, -((e.clientY - box.top) / box.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.params.Line = { threshold: 0.01 };
      ray.setFromCamera(ndc, stage.camera!);
      rootRef.current.updateMatrixWorld(true); // the scene may not have been drawn since it changed
      const hits = ray.intersectObject(rootRef.current, true);
      const { picking, onPick, onSelect: select } = pickRef.current;
      if (picking) {
        const surface = hits.find(onGeometry);
        if (surface && onPick) onPick(hitInRoot(rootRef.current, surface));
        return;
      }
      const id = entityHit(hits);
      if (id) select(id);
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    return () => {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
    };
  }, [stageRef]);

  // 3D handles on the committed pose of the selection; a drag previews, Apply commits.
  const moveRef = useRef(props.onHandleMove);
  moveRef.current = props.onHandleMove;
  useEffect(() => {
    const stage = stageRef.current;
    if (!props.handles || !stage?.camera || !stage.canvas) return;
    const parent = parentWorld(definition, selected);
    const t = stored(definition, selected);
    if (!parent) return;
    const pose = parent.multiply(matrixOf(t ?? { translation_m: [0, 0, 0] }));
    // The root of the scene turns ROS z up into three.js y up; the handle lives in the same turn.
    const frame = new THREE.Group();
    frame.rotation.x = -Math.PI / 2;
    const proxy = new THREE.Object3D();
    proxy.applyMatrix4(pose);
    frame.add(proxy);
    stage.scene.add(frame);
    const controls = new TransformControls(stage.camera, stage.canvas);
    controls.attach(proxy);
    controls.setMode(mode);
    controls.setSpace("local");
    controls.setTranslationSnap(snap ? SNAP_M : null);
    controls.setRotationSnap(snap ? SNAP_RAD : null);
    controls.setSize(1.3);
    const helper = controls.getHelper();
    stage.scene.add(helper);
    const onChange = () => {
      proxy.updateMatrix();
      moveRef.current?.(proxy.matrix.clone());
      stage.redraw();
    };
    const onDrag = (e: { value: unknown }) => {
      if (stage.orbit) stage.orbit.enabled = !e.value;
    };
    controls.addEventListener("objectChange", onChange);
    controls.addEventListener("dragging-changed", onDrag);
    controls.addEventListener("change", stage.redraw);
    stage.redraw();
    return () => {
      controls.removeEventListener("objectChange", onChange);
      controls.removeEventListener("dragging-changed", onDrag);
      controls.removeEventListener("change", stage.redraw);
      controls.detach();
      helper.removeFromParent();
      controls.dispose();
      frame.removeFromParent();
      if (stage.orbit) stage.orbit.enabled = true;
      stage.redraw();
    };
  }, [props.handles, definition, selected, mode, snap, stageRef]);

  // Suggested axes (#309): lines in the root's frame, in the same z-up turn as the scene.
  const axisLines = props.axisLines;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !axisLines?.length) return;
    const frame = new THREE.Group();
    frame.rotation.x = -Math.PI / 2;
    frame.name = "axis-candidates";
    for (const line of axisLines) {
      const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...line.from), new THREE.Vector3(...line.to)]);
      const material = new THREE.LineDashedMaterial({ color: line.kind === "revolute" ? 0xd97706 : 0x2563eb, dashSize: 0.01, gapSize: line.active ? 0.002 : 0.006, depthTest: false, transparent: true });
      const drawn = new THREE.Line(geometry, material);
      drawn.computeLineDistances();
      drawn.renderOrder = 10;
      drawn.userData.axisCandidate = line.id;
      frame.add(drawn);
      const end = new THREE.Mesh(new THREE.SphereGeometry(line.active ? 0.006 : 0.004, 12, 8), new THREE.MeshBasicMaterial({ color: material.color, depthTest: false }));
      end.position.set(...line.to);
      end.renderOrder = 10;
      frame.add(end);
    }
    stage.scene.add(frame);
    stage.redraw();
    return () => {
      frame.removeFromParent();
      disposeObject3D(frame);
      stage.redraw();
    };
  }, [axisLines, stageRef]);

  const fit = () => {
    if (rootRef.current) stageRef.current?.fit(visibleBox(rootRef.current));
  };
  const partial = status.unplaced.length + status.meshesMissing.length;

  return (
    <section
      className={`designer-viewport${props.picking ? " picking" : ""}`}
      aria-label="3D view"
      // Read by tools/perf/browser.py (#333): the view is usable once every mesh is drawn.
      data-meshes-shown={status.meshesShown}
      data-meshes-missing={status.meshesMissing.length}
      data-light-view={light ? "on" : "off"}
    >
      <div ref={mountRef} className="viewer-canvas" />
      <p className="sr-only" aria-live="polite">
        Selected in the 3D view: {labelOf(selected)}
      </p>
      {(preview || props.previewNote) && (
        <div className="designer-preview-badge" role="status">
          <span>
            {props.previewNote ?? "Preview of an edit, not applied."} {trail ? "See-through: the reference pose." : "The see-through model is the pose before."}
            {trail && (
              <span className="playground-legend">
                {" "}
                <span className="swatch trail" /> path of the followed frame at the checked samples
                {trail.recorded && (
                  <>
                    , <span className="swatch recorded" /> recorded path
                  </>
                )}
                .
              </span>
            )}
          </span>
          {preview && props.onApply && (
            <span className="button-row">
              <button type="button" className="button small primary" onClick={props.onApply}>
                Apply
              </button>
              <button type="button" className="button small" onClick={props.onCancel}>
                Cancel
              </button>
            </span>
          )}
        </div>
      )}
      {light && bytes > 0 && (
        <div className="designer-light-badge" role="status">
          <span>
            Light view: {status.meshesBoxed ?? 0} {status.meshesBoxed === 1 ? "mesh is" : "meshes are"} drawn as boxes, to save memory.{" "}
            {lightWhy === "crashed"
              ? "The last time this component was drawn, the tab closed before the drawing was done, most likely because it ran out of memory."
              : lightWhy === "large"
                ? `Its mesh files are ${(bytes / 1048576).toFixed(0)} MB.`
                : ""}
          </span>
          <button type="button" className="button small" onClick={() => setLight(false)}>
            Draw all meshes
          </button>
        </div>
      )}
      {partial > 0 && (
        <details className="designer-partial">
          <summary>
            Partial geometry: {partial} {partial === 1 ? "item is" : "items are"} not drawn
          </summary>
          <ul>
            {status.unplaced.map((id) => (
              <li key={id}>
                <button type="button" className="link-button" onClick={() => onSelect(id)}>
                  {labelOf(id)}
                </button>{" "}
                has no known place yet (an origin or transform is unknown)
              </li>
            ))}
            {status.meshesMissing.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </details>
      )}
      {layers.inertia && (
        <p className="viewer-legend">
          Dot: centre of mass (red: no body has this inertia). Dashed: principal axes. Wireframe: the uniform solid ellipsoid with the same mass and inertia. Tensor about
          the centre of mass, kg m².
        </p>
      )}
      <div className="viewer-tools" role="toolbar" aria-label="View">
        <button type="button" onClick={fit} title="Reset the camera to show the whole component">
          <Focus aria-hidden /> Reset camera
        </button>
        <button type="button" aria-pressed={showGrid} onClick={() => setShowGrid((on) => !on)}>
          <Grid3x3 aria-hidden /> Grid
        </button>
        <button type="button" aria-pressed={labels} onClick={() => setLabels((on) => !on)} title="Names of joints and frames">
          <Tags aria-hidden /> Names
        </button>
        <button type="button" aria-pressed={layers.visual} onClick={() => toggle("visual")} title="Visual geometry">
          <Eye aria-hidden /> Visual
        </button>
        <button type="button" aria-pressed={layers.collision} onClick={() => toggle("collision")} title="Collision geometry, as an orange wireframe">
          <Scan aria-hidden /> Collision
        </button>
        <button type="button" aria-pressed={light} onClick={() => setLight(!light)} title="Draw meshes as their bounding boxes, to save memory">
          <Box aria-hidden /> Light
        </button>
        <button
          type="button"
          aria-pressed={layers.inertia}
          onClick={() => toggle("inertia")}
          title="Centre of mass, principal axes of inertia and the uniform solid ellipsoid with the same mass and inertia"
        >
          <Weight aria-hidden /> Inertia
        </button>
        {props.handles && (
          <>
            <button type="button" aria-pressed={mode === "translate"} onClick={() => setMode("translate")}>
              <Move aria-hidden /> Move
            </button>
            <button type="button" aria-pressed={mode === "rotate"} onClick={() => setMode("rotate")}>
              <RotateCw aria-hidden /> Turn
            </button>
            <button type="button" aria-pressed={snap} onClick={() => setSnap((on) => !on)} title="Snap to 5 mm and 5 degrees">
              <Magnet aria-hidden /> Snap
            </button>
          </>
        )}
      </div>
    </section>
  );
}
