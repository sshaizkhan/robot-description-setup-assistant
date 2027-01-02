import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Designer } from "../Designer";
import example from "../designerExample.json";
import { loadDraft } from "../designerSession";
import { zipFiles } from "../zip";
import cases from "./projectArchiveCases.json";

// jsdom has no WebGL: a stage that keeps the scene and lets a test click into it.
const stages: { scene: THREE.Scene; canvas: HTMLCanvasElement; camera: THREE.PerspectiveCamera }[] = [];
vi.mock("../stage", () => ({
  createStage: () => {
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const stage = {
      scene: new THREE.Scene(),
      canvas: document.createElement("canvas"),
      camera,
      redraw: vi.fn(),
      fit: vi.fn(),
      showGrid: vi.fn(),
      dispose: vi.fn(),
    };
    stages.push(stage);
    return stage;
  },
}));

let narrow = false;
beforeEach(() => {
  narrow = false;
  stages.length = 0;
  window.matchMedia = ((query: string) => ({
    matches: narrow && query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const startExample = () => {
  render(<Designer />);
  fireEvent.click(screen.getByRole("button", { name: /two-link example/ }));
};
const row = (id: string) => document.querySelector<HTMLElement>(`[role="treeitem"][data-id="${id}"]`)!;
const selectedRow = () => document.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]')?.dataset.id;

describe("Robot Designer", () => {
  it("starts empty and opens the two-link example with nothing unsaved", () => {
    startExample();
    expect(screen.getByRole("heading", { name: "Two-link test arm" })).toBeInTheDocument();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("tree", { name: "Parts of the component" })).toBeInTheDocument();
    expect(selectedRow()).toBe("@component");
  });

  it("reveals the row, the object and the field of a diagnostic", () => {
    startExample();
    fireEvent.click(screen.getByRole("button", { name: /DEFINITION_MISSING_UNIT/ }));
    expect(selectedRow()).toBe("link1");
    expect(document.activeElement).toBe(document.querySelector('[data-field="geometry.0.mesh.unit"]'));
    // The 3D view shows link1 as selected: its objects are drawn in the accent colour.
    const selected: string[] = [];
    stages[0].scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (o.userData.entity && m?.emissiveIntensity) selected.push(o.userData.entity);
    });
    expect(new Set(selected)).toEqual(new Set(["link1"]));
    // Giving the unit answers it.
    fireEvent.change(document.activeElement!, { target: { value: "mm" } });
    expect(screen.queryByRole("button", { name: /DEFINITION_MISSING_UNIT/ })).toBeNull();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(screen.getByText(/Opened as unknown/)).toBeInTheDocument();
  });

  it("selects what a click in the 3D view hits", () => {
    startExample();
    const root = stages[0].scene.getObjectByName("designer")!;
    root.updateMatrixWorld(true);
    // Point the camera at link1's origin, and click the middle of the canvas.
    const target = new THREE.Vector3();
    root.traverse((o) => o.userData.entity === "link1" && (o as THREE.Mesh).isMesh && o.getWorldPosition(target));
    const camera = stages[0].camera;
    camera.position.copy(target).add(new THREE.Vector3(0, 0, 1));
    camera.lookAt(target);
    camera.updateMatrixWorld();
    const canvas = stages[0].canvas;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { clientX: 100, clientY: 100 });
    expect(selectedRow()).toBe("link1");
    // A drag turns the camera and selects nothing.
    fireEvent.click(row("j1"));
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { clientX: 140, clientY: 100 });
    expect(selectedRow()).toBe("j1");
  });

  it("is used by keyboard: move, rename, edit, undo, delete with review, and save", async () => {
    const urls: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => (urls.push(blob), "blob:x"));
    URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    startExample();
    row("@component").focus();
    fireEvent.keyDown(row("@component"), { key: "ArrowDown" });
    fireEvent.keyDown(row("base_link"), { key: "End" });
    expect(selectedRow()).toBe("tool");
    fireEvent.keyDown(row("tool"), { key: "ArrowUp" });
    fireEvent.keyDown(row("flange"), { key: "ArrowUp" });
    expect(selectedRow()).toBe("link1");

    // F2 renames: the id and the selection stay.
    fireEvent.keyDown(row("link1"), { key: "F2" });
    const input = screen.getByRole("textbox", { name: "New name for link1" });
    fireEvent.keyDown(input, { key: "Enter", target: { value: "Forearm" } });
    fireEvent.change(input, { target: { value: "Forearm" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(within(row("link1")).getByText("Forearm")).toBeInTheDocument();
    expect(selectedRow()).toBe("link1");
    expect(screen.getByRole("button", { name: "Undo rename link1" })).toBeEnabled();

    // Enter goes to the inspector; a number typed is previewed, Escape cancels, Enter applies.
    fireEvent.click(row("j1"));
    fireEvent.keyDown(row("j1"), { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toHaveAttribute("data-field", "name"));
    const z = document.querySelector<HTMLInputElement>('[data-field="origin.translation_m.2"]')!;
    fireEvent.change(z, { target: { value: "0.25" } });
    expect(screen.getByText(/^Preview.*not applied/i)).toHaveTextContent("Preview in parent axes: position (0, 0, 0.25) m, roll, pitch, yaw (0, 0, 0) deg. Not applied.");
    fireEvent.keyDown(z, { key: "Escape" });
    expect(screen.queryByText(/^Preview.*not applied/i)).toBeNull();
    expect(z.value).toBe("0.1");
    fireEvent.change(z, { target: { value: "abc" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter numbers in m");
    fireEvent.change(z, { target: { value: "0.25" } });
    fireEvent.keyDown(z, { key: "Enter" });
    expect(screen.queryByText(/^Preview.*not applied/i)).toBeNull();
    expect(screen.getByText(/Opened as \(0, 0, 0.1\)/)).toBeInTheDocument();
    // In mm, the same value; switching the unit back and forth changes nothing.
    fireEvent.change(screen.getByRole("combobox", { name: /Length/ }), { target: { value: "mm" } });
    expect(document.querySelector<HTMLInputElement>('[data-field="origin.translation_m.2"]')!.value).toBe("250");
    fireEvent.change(screen.getByRole("combobox", { name: /Length/ }), { target: { value: "m" } });
    expect(document.querySelector<HTMLInputElement>('[data-field="origin.translation_m.2"]')!.value).toBe("0.25");

    // Delete on a referenced link: a review that lists what goes with it.
    fireEvent.click(row("link1"));
    fireEvent.keyDown(row("link1"), { key: "Delete" });
    const dialog = screen.getByRole("dialog", { name: "Delete Forearm?" });
    expect(within(dialog).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "link Forearm link1",
      "frame flange flange",
      "frame Off-axis tool tool",
      "joint Shoulder j1",
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete 4 items" }));
    expect(row("link1")).toBeNull();
    expect(selectedRow()).toBe("base_link");
    // Ctrl+Z brings back the graph and the selection.
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(row("link1")).not.toBeNull();
    expect(selectedRow()).toBe("link1");
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, shiftKey: true });
    expect(row("link1")).toBeNull();
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(row("link1")).not.toBeNull();

    // The root cannot be deleted at all.
    fireEvent.keyDown(row("base_link"), { key: "Delete" });
    expect(screen.getByRole("dialog", { name: "Base cannot be deleted" })).toHaveTextContent(/root link/);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Ctrl+S saves the definition as a file, and it is saved.
    fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
    expect(urls).toHaveLength(1);
    expect(clicked.mock.contexts[0]).toHaveProperty("download", "two_link_arm.json");
    clicked.mockRestore();
    const saved = JSON.parse(await urls[0].text());
    expect(saved.links[1]).toMatchObject({ id: "link1", name: "Forearm" });
    expect(saved.joints[0].origin.translation_m).toEqual([0, 0, 0.25]);
    expect(saved.provenance["joints.j1.origin.translation_m"]).toEqual({ provenance: "user" });
    expect(screen.getByText("Saved")).toBeInTheDocument();
  });

  it("adds a link with a chosen joint type, and leaves its origin unknown", () => {
    startExample();
    fireEvent.click(row("link1"));
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    const dialog = screen.getByRole("dialog", { name: "Add a link below Upper arm" });
    const add = within(dialog).getByRole("button", { name: "Add" });
    expect(add).toBeDisabled(); // no joint type yet: none is guessed
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "wrist" } });
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "revolute" } });
    fireEvent.click(add);
    expect(selectedRow()).toBe("wrist");
    expect(screen.getByRole("button", { name: /DEFINITION_MISSING_ORIGIN.*the origin of wrist_joint is unknown/ })).toBeInTheDocument();
    expect(screen.getByText(/Partial geometry/)).toBeInTheDocument();
    // A frame, then hide and isolate (view only: no undo step).
    fireEvent.click(screen.getByRole("button", { name: "Frame" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add" }));
    expect(selectedRow()).toBe("tcp");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(row("tcp")).toHaveClass("is-hidden");
    fireEvent.click(screen.getByRole("button", { name: "Isolate" }));
    expect(screen.getByRole("button", { name: "Show all" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    expect(selectedRow()).toBe("tcp_copy");
    expect(screen.getByRole("button", { name: "Undo duplicate tcp" })).toBeEnabled();
  });

  it("keeps unsaved work over a reload, with its undo steps, and nothing in the address", () => {
    const before = window.location.hash;
    startExample();
    fireEvent.click(row("link1"));
    fireEvent.change(document.querySelector('[data-field="geometry.0.mesh.unit"]')!, { target: { value: "mm" } });
    cleanup();
    render(<Designer />);
    expect(screen.getByText("Your unsaved changes in this tab were restored.")).toBeInTheDocument();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(selectedRow()).toBe("link1");
    fireEvent.click(screen.getByRole("button", { name: /Undo edit/ }));
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(window.location.hash).toBe(before);
    expect(loadDraft()?.definition.id).toBe("two_link_arm");
  });

  it("puts the panels in drawers on a narrow screen and gives focus back", async () => {
    narrow = true;
    startExample();
    expect(screen.queryByRole("tree")).toBeNull();
    const parts = screen.getByRole("button", { name: "Parts" });
    fireEvent.click(parts);
    const drawer = screen.getByRole("dialog", { name: "Parts" });
    await waitFor(() => expect(document.activeElement).toBe(row("@component")));
    fireEvent.keyDown(row("@component"), { key: "ArrowDown" });
    fireEvent.keyDown(drawer, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(parts));
    // The active entity stays; a diagnostic opens the properties at its field.
    fireEvent.click(screen.getByRole("button", { name: /DEFINITION_MISSING_UNIT/ }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute("data-field", "geometry.0.mesh.unit"));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Properties" }), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Properties" })));
    fireEvent.click(screen.getByRole("button", { name: "Parts" }));
    expect(selectedRow()).toBe("link1");
  });

  it("opens a definition file and a project ZIP, and refuses other files", async () => {
    render(<Designer />);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const definition = { ...example, id: "own_arm", name: "Own arm" };
    const file = (data: BlobPart, name: string) => {
      const f = new File([data], name);
      Object.defineProperty(f, "arrayBuffer", { value: () => new Response(data).arrayBuffer() });
      return f;
    };
    await act(async () => fireEvent.change(input, { target: { files: [file("not json", "x.json")] } }));
    expect(screen.getByRole("status")).toHaveTextContent(/neither JSON nor a project ZIP/);
    await act(async () => fireEvent.change(input, { target: { files: [file(JSON.stringify({ id: "x" }), "x.json")] } }));
    expect(screen.getByRole("status")).toHaveTextContent(/not a RobotDefinition/);
    await act(async () => fireEvent.change(input, { target: { files: [file(JSON.stringify(definition), "own.json")] } }));
    expect(screen.getByRole("heading", { name: "Own arm" })).toBeInTheDocument();

    const zip = new Uint8Array(await zipFiles({ "other.txt": "x" }).arrayBuffer());
    await act(async () => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file(zip, "p.zip")] } }));
    expect(screen.getByRole("status")).toHaveTextContent(/The project cannot be opened: the archive holds more than a project/);

    // The archive the server wrote (#294): its component at its revision, with its meshes.
    const project = Uint8Array.from(atob(cases.archive_base64), (c) => c.charCodeAt(0));
    await act(async () => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file(project, "demo.zip")] } }));
    expect(await screen.findByRole("heading", { name: "Two-link test arm" })).toBeInTheDocument();
    expect(document.querySelector(".designer-meta")).toHaveTextContent("two_link_arm · project Demo cell, revision 3 · files only, no agent connection · Saved");
    expect(screen.getByRole("status")).toHaveTextContent("Opened Two-link test arm, revision 3. It stays in this browser.");
    expect(screen.getByText(/link1\/body: no length unit/)).toBeInTheDocument();
  });
});

describe("opening a big project (#333)", () => {
  const project = () => Uint8Array.from(atob(cases.archive_base64), (c) => c.charCodeAt(0));
  afterEach(() => localStorage.clear());

  it("can be cancelled while it is read, and nothing changes", async () => {
    render(<Designer />);
    let release: (data: ArrayBuffer) => void = () => {};
    const slow = new File([project()], "big.zip");
    Object.defineProperty(slow, "arrayBuffer", { value: () => new Promise<ArrayBuffer>((resolve) => (release = resolve)) });
    await act(async () => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [slow] } }));
    expect(screen.getByText(/Opening big.zip: reading and checking its files/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => release(project().buffer as ArrayBuffer));
    expect(await screen.findByText("Opening big.zip was cancelled. Nothing changed.")).toBeInTheDocument();
    expect(screen.queryByText(/reading and checking its files/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Two-link test arm" })).toBeNull();
  });

  it("opens in the light view after a drawing that never finished, and can draw all again", async () => {
    localStorage.setItem("rdsa.designer.drawing", JSON.stringify({ id: "two_link_arm", bytes: 25, at: Date.now() }));
    render(<Designer />);
    const file = new File([project()], "demo.zip");
    Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(project().buffer) });
    await act(async () => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } }));
    expect(await screen.findByRole("heading", { name: "Two-link test arm" })).toBeInTheDocument();
    const view = document.querySelector(".designer-viewport")!;
    expect(view).toHaveAttribute("data-light-view", "on");
    expect(screen.getByText(/the tab closed before the drawing was done, most likely because it ran out of memory/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Draw all meshes" }));
    expect(view).toHaveAttribute("data-light-view", "off");
    expect(screen.getByRole("button", { name: /Light/ })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("an orientation given as a quaternion", () => {
  it("is shown as given and not offered as angles", () => {
    const d = structuredClone(example) as Record<string, unknown> & typeof example;
    (d.frames[2].transform as Record<string, unknown>) = { translation_m: [0.2, 0.03, 0.05], quaternion_xyzw: [0, 0.7071067811865476, 0, 0.7071067811865476] };
    sessionStorage.setItem("rdsa-designer", JSON.stringify({ version: 1, definition: d, baseline: JSON.stringify(d), revision: null, selection: "tool" }));
    render(<Designer />);
    expect(screen.getByText(/given as a quaternion; this page keeps it/)).toBeInTheDocument();
    expect(document.querySelector('[data-field^="transform.rpy_rad"]')).toBeNull();
    // Moving it keeps the quaternion exactly.
    const x = document.querySelector<HTMLInputElement>('[data-field="transform.translation_m.0"]')!;
    fireEvent.change(x, { target: { value: "0.3" } });
    fireEvent.keyDown(x, { key: "Enter" });
    expect(loadDraft()?.definition.frames?.[2].transform).toEqual({ translation_m: [0.3, 0.03, 0.05], quaternion_xyzw: [0, 0.7071067811865476, 0, 0.7071067811865476] });
    expect(screen.queryByText(/unsaved changes in this tab were restored/)).toBeNull();
  });
});

describe("placing joints and frames (#302)", () => {
  /** The example with a 0.2 x 0.2 x 0.02 m plate on the base, and a camera straight above it. */
  function plate(selection: string) {
    const d = structuredClone(example) as unknown as import("../robotDefinition").RobotDefinition;
    d.links![0].geometry = [{ id: "plate", role: "visual", shape: "box", size_m: [0.2, 0.2, 0.02] }];
    sessionStorage.setItem("rdsa-designer", JSON.stringify({ version: 1, definition: d, baseline: JSON.stringify(d), revision: null, selection }));
    render(<Designer />);
    const { camera, canvas } = stages[0];
    camera.position.set(0.03, 1, -0.04); // three.js y is ROS z; -z is ROS y
    camera.up.set(0, 0, -1);
    camera.lookAt(0.03, 0, -0.04);
    camera.updateMatrixWorld();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    return () => {
      fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100 });
      fireEvent.pointerUp(canvas, { clientX: 100, clientY: 100 });
    };
  }
  const frame = (id: string) => loadDraft()!.definition.frames!.find((f) => f.id === id)!;
  const joint = (id: string) => loadDraft()!.definition.joints!.find((j) => j.id === id)!;
  const round = (v: number[]) => v.map((x) => Number(x.toFixed(9)) + 0);

  it("picks an origin on the geometry as a preview, which Apply commits and undo takes back", () => {
    const click = plate("mount");
    fireEvent.click(screen.getByRole("button", { name: "Pick origin" }));
    expect(screen.getByText("Click the geometry where the origin goes.")).toBeInTheDocument();
    click();
    expect(screen.getByText(/^Preview.*not applied/i)).toBeInTheDocument();
    expect(round(frame("mount").transform!.translation_m)).toEqual([0, 0, 0]); // not yet
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(round(frame("mount").transform!.translation_m)).toEqual([0.03, 0.04, 0.01]);
    fireEvent.click(screen.getByRole("button", { name: /^Undo place/ }));
    expect(round(frame("mount").transform!.translation_m)).toEqual([0, 0, 0]);
  });

  it("cancels a picked origin, and takes an axis from a surface normal after Apply", () => {
    const click = plate("j1");
    fireEvent.click(screen.getByRole("button", { name: "Pick origin" }));
    click();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/^Preview.*not applied/i)).toBeNull();
    expect(joint("j1").origin!.translation_m).toEqual([0, 0, 0.1]);
    fireEvent.click(screen.getByRole("button", { name: "Axis from a surface" }));
    click();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(round(joint("j1").axis!)).toEqual([0, 0, 1]);
    fireEvent.click(screen.getByRole("button", { name: "Reverse axis" }));
    expect(round(joint("j1").axis!)).toEqual([0, 0, -1]);
  });

  it("refuses an axis from two points at the same place, with what to do", () => {
    const click = plate("j1");
    fireEvent.click(screen.getByRole("button", { name: "Axis from two points" }));
    click();
    expect(screen.getByText(/Click the second point/)).toBeInTheDocument();
    click();
    expect(screen.getByText(/DESIGNER_AXIS_DEGENERATE.*Pick two points farther apart/)).toBeInTheDocument();
    expect(joint("j1").axis).toEqual([0, 0, 1]);
  });

  it("saves the same transform from world and parent numbers, under a turned shoulder", () => {
    plate("tool");
    // Turn the shoulder 90 degrees about z first, in the joint's parent basis.
    fireEvent.click(row("j1"));
    const yaw = document.querySelector<HTMLInputElement>('[data-field="origin.rpy_rad.2"]')!;
    fireEvent.change(yaw, { target: { value: "90" } });
    fireEvent.keyDown(yaw, { key: "Enter" });
    fireEvent.click(row("tool"));
    const before = frame("tool").transform!;
    // In world axes the tool (0.2, 0.03, 0.05) in link1 is at (-0.03, 0.2, 0.15).
    fireEvent.click(screen.getByRole("radio", { name: "World" }));
    const x = document.querySelector<HTMLInputElement>('[data-field="transform.translation_m.0"]')!;
    const y = document.querySelector<HTMLInputElement>('[data-field="transform.translation_m.1"]')!;
    expect([x.value, y.value]).toEqual(["-0.03", "0.2"]);
    // Typing the same world x again changes nothing stored.
    fireEvent.change(x, { target: { value: "-0.030" } });
    fireEvent.keyDown(x, { key: "Enter" });
    expect(round(frame("tool").transform!.translation_m)).toEqual(round(before.translation_m));
    expect(round(frame("tool").transform!.rpy_rad!)).toEqual(round(before.rpy_rad!));
    // A world move of +0.1 in x is a move of -0.1 along link1's y.
    fireEvent.change(x, { target: { value: "0.07" } });
    fireEvent.keyDown(x, { key: "Enter" });
    expect(round(frame("tool").transform!.translation_m)).toEqual([0.2, -0.07, 0.05]);
    fireEvent.click(screen.getByRole("radio", { name: "Parent" }));
    expect(document.querySelector<HTMLInputElement>('[data-field="transform.translation_m.1"]')!.value).toBe("-0.07");
    // Local: a move along the tool's own x (its pitch of 90 degrees points it down -z of link1).
    fireEvent.click(screen.getByRole("radio", { name: "Local" }));
    const lx = document.querySelector<HTMLInputElement>('[data-field="transform.translation_m.0"]')!;
    expect(lx.value).toBe("0");
    fireEvent.change(lx, { target: { value: "0.01" } });
    fireEvent.keyDown(lx, { key: "Enter" });
    expect(round(frame("tool").transform!.translation_m)).toEqual([0.2, -0.07, 0.04]);
  });

  it("shows the subtree at its limits without changing the definition, and blocks a loop", () => {
    plate("j1");
    const before = JSON.stringify(loadDraft()!.definition);
    fireEvent.click(screen.getByRole("radio", { name: "Upper" }));
    expect(screen.getByText(/Shown with Shoulder at 180 deg; the definition is unchanged/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Lower" })).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: "Reference" }));
    expect(screen.queryByText(/Shown with Shoulder/)).toBeNull();
    expect(JSON.stringify(loadDraft()!.definition)).toBe(before);
    const parents = [...document.querySelector<HTMLSelectElement>('[data-field="parent"]')!.options].map((o) => o.value);
    expect(parents).toEqual(["base_link"]); // not link1, its own child
  });
});
