/**
 * Robot Designer (#301): author one component, link by link, beside Catalog and Assembly
 * Builder. The tree, the 3D view, the inspector and the diagnostics select one entity by its id,
 * so that a click on a diagnostic shows the row, the object and the field it is about. Every
 * edit is a step of undo, which restores the graph and the selection. It all runs in the page:
 * docs/designer.md lists what needs the local service.
 */
import {
  AlertTriangle,
  Axis3d,
  Box,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  GitCompare,
  Link2,
  ListTree,
  Package,
  PanelRight,
  Pencil,
  Plus,
  Redo2,
  Save,
  ScanSearch,
  Sparkles,
  Trash2,
  Undo2,
  X,
  Bug,
  Download,
  Home,
  Activity,
  BookOpen,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Dialog } from "./DesignerDialog";
import { AgentQuestions, IncomingDialog, MissingFiles, RelinkDialog, type Incoming } from "./DesignerExchange";
import { aperture, checkPhysical, gripperOf, keepPrior, revertOverride, withStatus } from "./physical";
import {
  checkRelink,
  ExchangeError,
  makeChange,
  missingAssets,
  originOf,
  rebase,
  resolve,
  withSource,
  type MissingAsset,
  type ProjectOrigin,
  type Relink,
} from "./draftExchange";
import { useAxisCandidates } from "./DesignerAxisCandidates";
import { DesignerInspector, show, unitOf, type Units } from "./DesignerInspector";
import {
  addFrame,
  addLink,
  applyDelete,
  canSave,
  commit,
  COMPONENT,
  diagnose,
  duplicate,
  findEntity,
  FRAME_ROLES,
  freeId,
  getField,
  JOINT_TYPES,
  labelOf,
  planDelete,
  provenanceKey,
  redo,
  references,
  rename,
  rows,
  select,
  setField,
  start,
  targetOf,
  undo,
  type DeletePlan,
  type Finding,
  type History,
} from "./designerModel";
import exampleJson from "./designerExample.json";
import { loadDraft, saveDraft } from "./designerSession";
import { DesignerPlayground, type Trail } from "./DesignerPlayground";
import { ReportDialog, SampleList } from "./DesignerStart";
import { sampleMotion } from "./samples";
import { DesignerViewport, type PickHit } from "./DesignerViewport";
import type { PickMode } from "./DesignerPlacement";
import { axisBetween, axisFrom, PlacementError, placedField, pointInParent, poseOf, shownPose, stored, toStored, type Basis } from "./frameEdit";
import type { Vector3 } from "./robotDefinition";
import type * as THREE from "three";
import { ArchiveError, openArchive } from "./projectArchive";
import { readReview, type Review as DatasheetReview } from "./datasheetReview";
import { DesignerDatasheet } from "./DesignerDatasheet";
import { Compare } from "./Compare";
import { PROFILES, SCHEMA, type RobotDefinition } from "./robotDefinition";

/** Which operations need the local RDSA service: the page does the rest on its own. */
export const RUNS_WHERE: { what: string; where: string }[] = [
  { what: "Open, edit, undo, check and save a definition file", where: "This page, also on the website without a service" },
  { what: "Open a project ZIP and see its meshes", where: "This page" },
  { what: "Play a trajectory, check limits and conditioning (Playground)", where: "This page; collision checks need the local service" },
  { what: "Answer a draft's questions and write a change file for the agent", where: "This page, with no connection to the agent" },
  { what: "Apply a change file to a draft, refusing one made on an old revision", where: "Local service or an MCP client (apply_draft_change)" },
  { what: "Approve a draft and use it in Assembly Builder", where: "Local service or an MCP client (finalize_draft)" },
  { what: "Save into a project folder with revisions", where: "Local service (rdsa project, #294)" },
  { what: "Build a ROS 2 package, run simulators and Robot Doctor runtime checks", where: "Local service or an MCP client" },
];

/** The two-link fixture of #292, the same file as schemas/examples (a test keeps them equal). */
const example = exampleJson as unknown as RobotDefinition;

const NARROW = "(max-width: 900px)";
const useNarrow = () => {
  const [query] = useState(() => (typeof window.matchMedia === "function" ? window.matchMedia(NARROW) : null));
  const [narrow, setNarrow] = useState(!!query?.matches);
  useEffect(() => {
    if (!query) return;
    const change = () => setNarrow(query.matches);
    query.addEventListener?.("change", change);
    return () => query.removeEventListener?.("change", change);
  }, [query]);
  return narrow;
};

const KIND_ICON = { component: Package, link: Box, joint: Axis3d, frame: Crosshair } as const;
const KIND_NAME = { component: "component", link: "link", joint: "joint", frame: "frame" } as const;
const LEVELS: { level: Finding["level"]; title: string }[] = [
  { level: "blocker", title: "Blocks saving" },
  { level: "question", title: "Needed for the profile" },
  { level: "advisory", title: "Advisory" },
];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface DrawerProps {
  id: string;
  title: string;
  narrow: boolean;
  open: boolean;
  onClose: () => void;
  className: string;
  children: ReactNode;
}

/** A side panel; on a narrow screen a drawer that the toolbar opens. */
function Panel({ id, title, narrow, open, onClose, className, children }: DrawerProps) {
  if (narrow && !open) return null;
  return (
    <aside
      id={id}
      className={`${className}${narrow ? " drawer" : ""}`}
      aria-label={title}
      {...(narrow && { role: "dialog", "aria-modal": false })}
      onKeyDown={(e) => {
        if (narrow && e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {narrow && (
        <div className="drawer-bar">
          <h3>{title}</h3>
          <button type="button" className="button small icon" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}>
            <X aria-hidden />
          </button>
        </div>
      )}
      {children}
    </aside>
  );
}

/** What is selected once an entity is deleted: the link it hung from. */
function afterDelete(d: RobotDefinition, id: string): string {
  const found = findEntity(d, id);
  if (found?.kind === "frame") return found.item.link;
  if (found?.kind === "joint") return found.item.parent;
  return (d.joints ?? []).find((j) => j.child === id)?.parent ?? COMPONENT;
}

/**
 * A file being opened (#333): a big project takes seconds to check, and can be cancelled. Kept
 * outside the Designer's state, so that showing the note does not render the whole page again.
 */
const CANCELLED = "cancelled";
type Opening = { name: string; controller: AbortController } | null;
let opening: Opening = null;
const listeners = new Set<() => void>();
const setOpeningNow = (next: Opening) => {
  opening = next;
  for (const listener of listeners) listener();
};
function startOpening(name: string): AbortController {
  opening?.controller.abort(); // another file replaces it, without a message
  const controller = new AbortController();
  setOpeningNow({ name, controller });
  return controller;
}
function endOpening(controller: AbortController) {
  if (opening?.controller === controller) setOpeningNow(null);
}
/** Floating over a project, so that it does not move the 3D view (a resize redraws it). */
function OpeningNote({ floating = false }: { floating?: boolean }) {
  const now = useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => opening,
  );
  if (!now) return null;
  return (
    <p className={`notice designer-opening${floating ? " floating" : ""}`} role="status">
      Opening {now.name}: reading and checking its files.{" "}
      <button type="button" className="button small" onClick={() => now.controller.abort(CANCELLED)}>
        Cancel
      </button>
    </p>
  );
}

type Opened = { definition: RobotDefinition; revision: number | null; meshes: Map<string, Uint8Array>; note?: string; origin?: ProjectOrigin; review?: DatasheetReview };

async function readFile(file: File, profile: string, signal?: AbortSignal): Promise<Opened[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const archive = await openArchive(bytes, signal);
    const meshes = new Map(Object.entries(archive.embedded));
    const note = archive.diagnostics.map((d) => d.message).join(" ");
    const review = readReview(archive.evidence);
    return Object.values(archive.components)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((definition) => ({ definition, revision: archive.head.number, meshes, note, origin: originOf(archive, definition.id, profile), review }));
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("This file is neither JSON nor a project ZIP. A YAML definition opens after `python3 -m rdsa.contracts.definition` writes it as JSON.");
  }
  const d = data as RobotDefinition;
  if (typeof d !== "object" || d === null || d.schema !== SCHEMA || typeof d.id !== "string")
    throw new Error(`This JSON is not a RobotDefinition (its schema is not ${SCHEMA}).`);
  return [{ definition: d, revision: null, meshes: new Map() }];
}

export function Designer({ compare = false, onCompare }: { compare?: boolean; onCompare?: (on: boolean) => void } = {}) {
  const [restored] = useState(loadDraft);
  const [history, setHistory] = useState<History | null>(() =>
    restored ? (restored.history ? { ...restored.history, present: { ...restored.history.present, selection: restored.selection } } : start(restored.definition, restored.selection)) : null,
  );
  const [baseline, setBaseline] = useState<string | null>(restored?.baseline ?? null);
  const [revision, setRevision] = useState<number | null>(restored?.revision ?? null);
  // The draft project this came from (#304): what a change file is made against.
  const [origin, setOrigin] = useState<ProjectOrigin | null>(restored?.project ?? null);
  const [incoming, setIncoming] = useState<(Incoming & { opened: Opened }) | null>(null);
  const [mergeError, setMergeError] = useState("");
  const [relinked, setRelinked] = useState<Record<string, Relink["status"]>>({});
  const [relinking, setRelinking] = useState<{ asset: MissingAsset; result: Relink; bytes: Uint8Array } | null>(null);
  const [meshes, setMeshes] = useState<Map<string, Uint8Array>>(() => new Map());
  const [notice, setNotice] = useState<string>(() =>
    restored && restored.baseline !== JSON.stringify(restored.definition) ? "Your unsaved changes in this tab were restored." : "",
  );
  const [profile, setProfile] = useState("urdf");
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [isolated, setIsolated] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DeletePlan | null>(null);
  const [adding, setAdding] = useState<null | { what: "link" | "frame"; on: string }>(null);
  const [choosing, setChoosing] = useState<Opened[] | null>(null);
  // Opening something else, or starting over, while there are unsaved changes (#332): asked first.
  const [replacing, setReplacing] = useState<{ next: Opened | null } | null>(null);
  const [reporting, setReporting] = useState(false);
  const [preview, setPreview] = useState<{ field: string; value: unknown } | null>(null);
  const [units, setUnits] = useState<Units>({ length: "m", angle: "deg" });
  const [drawer, setDrawer] = useState<null | "tree" | "inspector">(null);
  const [focusField, setFocusField] = useState<string | null>(null);
  // Placing joints and frames (#302): view and picking state, none of it in the definition.
  const [basis, setBasis] = useState<Basis>("parent");
  const [picking, setPicking] = useState<PickMode | null>(null);
  const [firstPoint, setFirstPoint] = useState<Vector3 | null>(null);
  const [shownAt, setShownAt] = useState<number | null>(null);
  // The gripper at a command (#303): view only, the definition keeps its reference pose.
  const [gripperCommand, setGripperCommand] = useState<number | null>(null);
  const [handles, setHandles] = useState(false);
  // The playground (#305): its pose and trail, drawn by the viewport while it is open.
  const [playground, setPlayground] = useState(false);
  const [datasheet, setDatasheet] = useState<DatasheetReview | null>(null);
  const [showDatasheet, setShowDatasheet] = useState(false);
  const [played, setPlayed] = useState<{ values: Record<string, number>; note: string | null } | null>(null);
  const [trail, setTrail] = useState<Trail | null>(null);
  const onPlayPose = useCallback((values: Record<string, number> | null, note: string | null) => setPlayed(values ? { values, note } : null), []);
  const narrow = useNarrow();
  const fileInput = useRef<HTMLInputElement>(null);
  const treeButton = useRef<HTMLButtonElement>(null);
  const inspectorButton = useRef<HTMLButtonElement>(null);
  const treeRef = useRef<HTMLUListElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);

  const d = history?.present.definition ?? null;
  const selected = history?.present.selection ?? COMPONENT;
  // A pick, a shown pose and handles belong to the entity they were started on.
  const [placingFor, setPlacingFor] = useState(selected);
  if (placingFor !== selected) {
    setPlacingFor(selected);
    setPicking(null);
    setFirstPoint(null);
    setShownAt(null);
    setHandles(false);
  }
  const dirty = !!d && JSON.stringify(d) !== baseline;
  // Mass and inertia the page can check (#303) are advisory: they never block saving a draft.
  const findings = useMemo(
    () => (d ? [...diagnose(d, profile), ...checkPhysical(d).map((x) => ({ ...x, level: "advisory" as const, target: targetOf(d, x.path) }))] : []),
    [d, profile],
  );
  const baselineDefinition = useMemo(() => (baseline ? (JSON.parse(baseline) as RobotDefinition) : null), [baseline]);
  const previewDefinition = useMemo(() => {
    if (!d || !preview) return null;
    try {
      return setField(d, selected, preview.field, preview.value);
    } catch {
      return null;
    }
  }, [d, preview, selected]);

  const axes = useAxisCandidates(d ?? null, selected, (label, next) => change(label, () => ({ definition: next })));
  // The draft is kept in this tab as it changes, and as the page goes.
  useEffect(() => {
    saveDraft(d && history ? { definition: d, baseline, revision, selection: selected, history, project: origin } : null);
  }, [d, baseline, revision, selected, history, origin]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const open = (o: Opened, force = false) => {
    // Another revision of the draft I am changing: nothing of mine goes without a choice.
    const mine = origin && d && JSON.stringify(d) !== origin.base;
    if (!force && mine && o.origin && o.origin.projectId === origin.projectId && o.origin.component === origin.component) {
      const base = JSON.parse(origin.base) as RobotDefinition;
      if (o.origin.revision > origin.revision) {
        try {
          setIncoming({ kind: "newer", origin: o.origin, theirs: o.definition, result: rebase(origin.component, base, d, o.definition), opened: o });
        } catch (e) {
          setNotice(e instanceof ExchangeError ? `${e.diagnostic.code}: ${e.diagnostic.message}. ${e.diagnostic.next_action ?? ""}` : (e as Error).message);
        }
      } else setIncoming({ kind: "older", origin: o.origin, theirs: o.definition, opened: o });
      return;
    }
    if (!force && d && JSON.stringify(d) !== baseline) {
      setReplacing({ next: o });
      return;
    }
    const json = JSON.stringify(o.definition);
    setHistory(start(o.definition));
    setBaseline(json);
    setRevision(o.revision);
    setOrigin(o.origin ?? null);
    setDatasheet(o.review && o.review.sequence ? o.review : null);
    setShowDatasheet(false);
    setRelinked({});
    setMeshes(o.meshes);
    setHidden(new Set());
    setIsolated(null);
    setPreview(null);
    setNotice(
      `Opened ${o.definition.name || o.definition.id}${o.revision != null ? `, revision ${o.revision}` : ""}. It stays in this browser.${o.note ? ` ${o.note}` : ""}`,
    );
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const controller = startOpening(file.name);
    try {
      const found = await readFile(file, profile, controller.signal);
      controller.signal.throwIfAborted();
      if (!found.length) setNotice("This project holds no component yet.");
      else if (found.length === 1) open(found[0]);
      else setChoosing(found);
    } catch (e) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === CANCELLED) setNotice(`Opening ${file.name} was cancelled. Nothing changed.`);
      } else setNotice(e instanceof ArchiveError ? `The project cannot be opened: ${e.diagnostic.message}.` : (e as Error).message);
    } finally {
      endOpening(controller);
    }
  };


  const change = useCallback((label: string, make: (d: RobotDefinition) => { definition: RobotDefinition; selected?: string }) => {
    setHistory((h) => {
      if (!h) return h;
      try {
        const out = make(h.present.definition);
        return commit(h, out.definition, out.selected ?? h.present.selection, label);
      } catch (e) {
        setNotice((e as Error).message);
        return h;
      }
    });
    setPreview(null);
  }, []);

  const choose = useCallback((id: string) => setHistory((h) => (h ? select(h, id) : h)), []);

  const applyPreview = () => {
    if (!preview || !d) return;
    const { field, value } = preview;
    change(`place ${labelOf(d, selected)} ${field}`, (now) => ({ definition: setField(now, selected, field, value) }));
    setHandles(false);
  };
  const cancelPreview = () => {
    setPreview(null);
    setFirstPoint(null);
    setPicking(null);
  };

  const placementFailed = (e: unknown) => {
    if (e instanceof PlacementError) setNotice(`${e.diagnostic.code}: ${e.diagnostic.message}. ${e.diagnostic.next_action ?? ""}`);
    else throw e;
  };

  /** A click on the geometry while picking: an origin, the points of an axis, or a normal. */
  const onPick = (hit: PickHit) => {
    if (!d || !picking) return;
    const field = placedField(d, selected);
    if (!field) return;
    try {
      if (picking === "origin") {
        const at = pointInParent(d, selected, hit.point);
        setPreview({ field, value: { ...(stored(d, selected) ?? {}), translation_m: at } });
        setPicking(null);
      } else if (picking === "axis") {
        if (!firstPoint) {
          setFirstPoint(hit.point);
          setNotice(`First point at (${hit.point.join(", ")}) m. Click the second point.`);
          return;
        }
        setPreview({ field: "axis", value: axisFrom(d, selected, axisBetween(firstPoint, hit.point)) });
        setFirstPoint(null);
        setPicking(null);
      } else if (hit.normal) {
        setPreview({ field: "axis", value: axisFrom(d, selected, hit.normal) });
        setPicking(null);
      }
    } catch (e) {
      setFirstPoint(null);
      placementFailed(e);
    }
  };

  /** A drag of the 3D handles: the new pose in the root's frame, converted into the parent's. */
  const onHandleMove = (rootPose: THREE.Matrix4) => {
    if (!d) return;
    const field = placedField(d, selected);
    if (!field) return;
    try {
      setPreview({ field, value: toStored(d, selected, "world", poseOf(rootPose)) });
    } catch (e) {
      placementFailed(e);
    }
  };

  /** The numbers of a previewed pose, in the basis and units the inspector shows. */
  const previewText = (): string | null => {
    if (!preview || !previewDefinition || !d) return null;
    const field = placedField(d, selected);
    if (preview.field === "axis") {
      const a = preview.value as number[];
      return `Preview: axis (${a.map((v) => Number(v.toPrecision(6))).join(", ")}), not applied.`;
    }
    if (!field || !preview.field.startsWith(field)) return null;
    const pose = shownPose(previewDefinition, selected, basis === "local" ? "parent" : basis);
    if (!pose) return null;
    const len = pose.translation_m.map((v) => show(v, "length", units)).join(", ");
    const ang = pose.rpy_rad.map((v) => show(v, "angle", units)).join(", ");
    return `Preview in ${basis === "local" ? "parent" : basis} axes: position (${len}) ${units.length}, roll, pitch, yaw (${ang}) ${units.angle}. Not applied.`;
  };

  const save = () => {
    if (!d) return;
    if (!canSave(findings)) {
      setNotice("Fix the problems under Blocks saving first.");
      return;
    }
    const text = `${JSON.stringify(d, null, 2)}\n`;
    download(`${d.id}.json`, text);
    setBaseline(JSON.stringify(d));
    setNotice(`Saved ${d.id}.json to your downloads. Nothing was sent anywhere.`);
  };

  /** Back to the samples. Unsaved changes are never dropped without a choice (#332). */
  const startOver = (force = false) => {
    if (!force && dirty) {
      setReplacing({ next: null });
      return;
    }
    setHistory(null);
    setBaseline(null);
    setRevision(null);
    setOrigin(null);
    setRelinked({});
    setMeshes(new Map());
    setNotice("");
  };
  /** The draft as it is, even with problems that block saving: so nothing is lost. */
  const keepCopy = () => {
    if (!d) return;
    download(`${d.id}-unsaved.json`, `${JSON.stringify(d, null, 2)}\n`);
    setNotice(`Saved ${d.id}-unsaved.json to your downloads, as it is. Nothing was sent anywhere.`);
  };

  // Handing the draft back to the agent (#304) ------------------------------------------------
  const exportChange = async () => {
    if (!d || !origin) return;
    if (!canSave(findings)) {
      setNotice("Fix the problems under Blocks saving first.");
      return;
    }
    try {
      const file = await makeChange(origin, d, profile);
      const name = `${origin.projectId}-r${origin.revision}-change.json`;
      download(name, `${JSON.stringify(file, null, 2)}\n`);
      setNotice(
        `Saved ${name}: ${file.edits.length} ${file.edits.length === 1 ? "edit" : "edits"} on revision ${origin.revision}, ${file.answers.length} ${file.answers.length === 1 ? "answer" : "answers"}. Put it in the agent's input folder and ask it to run apply_draft_change. Nothing was sent anywhere.`,
      );
    } catch (e) {
      setNotice(e instanceof ExchangeError ? `${e.diagnostic.message}. ${e.diagnostic.next_action ?? ""}` : (e as Error).message);
    }
  };

  const takeIncoming = (choices: Record<string, "mine" | "theirs"> | null) => {
    if (!incoming) return;
    const { opened } = incoming;
    // Resolve before anything of mine is replaced (#455): a merge that fails keeps my work, my
    // undo history and the dialog with my choices, and says why in the dialog.
    let merged: RobotDefinition | null = null;
    if (choices && incoming.kind === "newer") {
      try {
        merged = resolve(incoming.origin.component, incoming.result, choices);
      } catch (e) {
        setMergeError(e instanceof ExchangeError ? `${e.diagnostic.message}. ${e.diagnostic.next_action ?? ""}` : (e as Error).message);
        return;
      }
    }
    setIncoming(null);
    setMergeError("");
    open(opened, true);
    if (merged) {
      const result = merged;
      setHistory((h) => (h ? commit(h, result, h.present.selection, `changes made again on revision ${incoming.origin.revision}`) : h));
      setNotice(`Opened revision ${incoming.origin.revision} with your changes made again on it. Undo shows it without them.`);
    }
  };

  const relink = async (asset: MissingAsset, file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await checkRelink(asset, bytes);
    if (result.status === "match") takeRelinked(asset, bytes, result);
    else setRelinking({ asset, result, bytes });
  };
  const takeRelinked = (asset: MissingAsset, bytes: Uint8Array, result: Relink) => {
    setMeshes((m) => new Map(m).set(asset.path, bytes));
    setRelinked((r) => ({ ...r, [asset.path]: result.status }));
    setRelinking(null);
    setNotice(`${asset.path} is drawn from the file you picked. It stays in this page.`);
  };

  const doUndo = () => setHistory((h) => (h ? undo(h) : h));
  const doRedo = () => setHistory((h) => (h ? redo(h) : h));

  // Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y and Ctrl+S anywhere on the page while the Designer is open;
  // in a text field, Ctrl+Z stays the field's own undo.
  const keys = useRef({ save, doUndo, doRedo, cancel: () => {} });
  keys.current = { save, doUndo, doRedo, cancel: cancelPreview };
  useEffect(() => {
    const onKeys = (e: globalThis.KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.("input, select, textarea");
      if (e.key === "Escape" && !typing && !e.defaultPrevented) keys.current.cancel();
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        keys.current.save();
      } else if (!typing && key === "z") {
        e.preventDefault();
        if (e.shiftKey) keys.current.doRedo();
        else keys.current.doUndo();
      } else if (!typing && key === "y") {
        e.preventDefault();
        keys.current.doRedo();
      }
    };
    window.addEventListener("keydown", onKeys);
    return () => window.removeEventListener("keydown", onKeys);
  }, []);

  // A field that a diagnostic asked for: focused once the inspector shows the entity.
  useEffect(() => {
    if (!focusField) return;
    const panel = inspectorRef.current;
    if (!panel) return;
    const input =
      panel.querySelector<HTMLElement>(`[data-field="${focusField}"]`) ??
      panel.querySelector<HTMLElement>(`[data-field^="${focusField}."]`) ??
      panel.querySelector<HTMLElement>("[data-field]");
    input?.focus();
    setFocusField(null);
  }, [focusField, selected, drawer]);

  const reveal = (f: Finding) => {
    if (!f.target) return;
    choose(f.target.id);
    if (narrow) setDrawer("inspector");
    setFocusField(f.target.field || "*");
  };

  const closeDrawer = () => {
    const back = drawer === "tree" ? treeButton : inspectorButton;
    setDrawer(null);
    setTimeout(() => back.current?.focus());
  };
  // Opening a drawer puts focus on what is selected in it.
  useEffect(() => {
    if (focusField) return; // a diagnostic asked for a field: that one
    if (drawer === "tree") treeRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    if (drawer === "inspector") inspectorRef.current?.querySelector<HTMLElement>("[data-field]")?.focus();
    // Only when a drawer opens, not when a field is asked for meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawer]);

  // A project of several components asks which to open, on the start screen too (#426).
  const chooser = choosing && (
      <Dialog title="Which component?" onClose={() => setChoosing(null)} actions={<button type="button" className="button" onClick={() => setChoosing(null)}>Cancel</button>}>
        <ul className="delete-list">
          {choosing.map((o) => (
            <li key={o.definition.id}>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setChoosing(null);
                  open(o);
                }}
              >
                {o.definition.name || o.definition.id}
              </button>{" "}
              <code>{o.definition.id}</code>
            </li>
          ))}
        </ul>
      </Dialog>
  );

  // Compare two revisions (#313): a mode of the Designer, with its own files.
  if (compare && onCompare) return <Compare onClose={() => onCompare(false)} />;

  if (!d || !history) {
    return (
      <div className="designer designer-empty">
        <div className="designer-welcome">
          <h2>Robot Designer</h2>
          <p>
            Author a robot, gripper or fixture from its links, joints and frames, with every value traced to its source.
            Nothing leaves this browser unless you save a file.
          </p>
          <div className="button-row">
            <button type="button" className="button primary" onClick={() => open({ definition: example, revision: null, meshes: new Map() })}>
              <Sparkles aria-hidden /> Start from the two-link example
            </button>
            <button type="button" className="button" onClick={() => fileInput.current?.click()}>
              <FolderOpen aria-hidden /> Open a definition or project
            </button>
            {onCompare && (
              <button type="button" className="button" onClick={() => onCompare(true)}>
                <GitCompare aria-hidden /> Compare two revisions
              </button>
            )}
          </div>
          <OpeningNote />
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          <SampleList onOpen={(sample) => open({ definition: sample.definition, revision: null, meshes: new Map(), note: `${sample.known.fix}` })} />
          <input ref={fileInput} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={(e) => void onFile(e.target.files?.[0]).then(() => (e.target.value = ""))} />
        </div>
        {chooser}
      </div>
    );
  }

  const treeRows = rows(d);
  const blocked = new Map<string, number>();
  for (const f of findings) if (f.target && f.level !== "advisory") blocked.set(f.target.id, (blocked.get(f.target.id) ?? 0) + 1);
  const kindOf = (id: string) => (id === COMPONENT ? "component" : (findEntity(d, id)?.kind ?? "component"));
  const linkFor = (id: string): string | null => {
    const found = findEntity(d, id);
    if (!found) return d.root ?? null;
    if (found.kind === "link") return id;
    if (found.kind === "frame") return found.item.link;
    return found.item.child;
  };
  const toggleHidden = (id: string) =>
    setHidden((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const askDelete = (id: string) => setDeleting(planDelete(d, id));

  const onTreeKey = (e: KeyboardEvent, index: number) => {
    const row = treeRows[index];
    const move = (to: number) => {
      const target = treeRows[Math.max(0, Math.min(treeRows.length - 1, to))];
      choose(target.id);
      setTimeout(() => treeRef.current?.querySelector<HTMLElement>(`[data-id="${target.id}"]`)?.focus());
    };
    if (e.key === "ArrowDown") move(index + 1);
    else if (e.key === "ArrowUp") move(index - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(treeRows.length - 1);
    else if (e.key === "F2" && row.id !== COMPONENT) setRenaming(row.id);
    else if (e.key === "Delete" && row.id !== COMPONENT) askDelete(row.id);
    else if (e.key === "Enter") {
      if (narrow) {
        setDrawer("inspector");
      } else setFocusField("*");
    } else return;
    e.preventDefault();
  };

  const selectedKind = kindOf(selected);
  const travelQ = (() => {
    const found = findEntity(d, selected);
    return found?.kind === "joint" && found.item.type === "prismatic" ? "length" : "angle";
  })();
  const undoLabel = history.past.length ? `Undo ${history.present.label}` : "Nothing to undo";
  const redoLabel = history.future.length ? `Redo ${history.future[0].label}` : "Nothing to redo";
  const blockers = findings.filter((f) => f.level === "blocker").length;
  const missing = missingAssets(d, meshes, origin?.assets);

  const tree = (
    <Panel id="designer-tree" title="Parts" narrow={narrow} open={drawer === "tree"} onClose={closeDrawer} className="designer-tree">
      <div className="tree-tools" role="toolbar" aria-label="Edit parts">
        <button type="button" className="button small" onClick={() => setAdding({ what: "link", on: linkFor(selected) ?? "" })} disabled={!linkFor(selected)}>
          <Plus aria-hidden /> Link
        </button>
        <button type="button" className="button small" onClick={() => setAdding({ what: "frame", on: linkFor(selected) ?? "" })} disabled={!linkFor(selected)}>
          <Crosshair aria-hidden /> Frame
        </button>
        <button type="button" className="button small icon" title="Rename (F2)" aria-label="Rename" disabled={selected === COMPONENT} onClick={() => setRenaming(selected)}>
          <Pencil aria-hidden />
        </button>
        <button
          type="button"
          className="button small icon"
          title="Duplicate"
          aria-label="Duplicate"
          disabled={selected === COMPONENT || selected === d.root}
          onClick={() => change(`duplicate ${labelOf(d, selected)}`, (now) => duplicate(now, selected))}
        >
          <Copy aria-hidden />
        </button>
        <button type="button" className="button small icon" title={hidden.has(selected) ? "Show" : "Hide"} aria-label={hidden.has(selected) ? "Show" : "Hide"} aria-pressed={hidden.has(selected)} disabled={selected === COMPONENT} onClick={() => toggleHidden(selected)}>
          {hidden.has(selected) ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
        </button>
        <button
          type="button"
          className="button small icon"
          title={isolated ? "Show all" : "Isolate"}
          aria-label={isolated ? "Show all" : "Isolate"}
          aria-pressed={!!isolated}
          disabled={selected === COMPONENT && !isolated}
          onClick={() => setIsolated((now) => (now ? null : selected))}
        >
          <ScanSearch aria-hidden />
        </button>
        <button type="button" className="button small icon" title="Delete (Delete)" aria-label="Delete" disabled={selected === COMPONENT} onClick={() => askDelete(selected)}>
          <Trash2 aria-hidden />
        </button>
      </div>
      <ul className="tree" role="tree" aria-label="Parts of the component" ref={treeRef}>
        {treeRows.map((row, index) => {
          const Icon = KIND_ICON[row.kind];
          const label = labelOf(d, row.id);
          const refs = row.id === COMPONENT ? [] : references(d, row.id).filter((r) => r.field !== "child");
          const issues = blocked.get(row.id) ?? 0;
          const isSel = row.id === selected;
          return (
            <li
              key={row.id}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-selected={isSel}
              data-id={row.id}
              tabIndex={isSel ? 0 : -1}
              className={`tree-row${isSel ? " selected" : ""}${hidden.has(row.id) ? " is-hidden" : ""}`}
              style={{ paddingLeft: `${8 + row.depth * 14}px` }}
              onClick={() => {
                choose(row.id);
                if (narrow) closeDrawer();
              }}
              onKeyDown={(e) => onTreeKey(e, index)}
            >
              <Icon aria-hidden />
              <span className="sr-only">{KIND_NAME[row.kind]} </span>
              {renaming === row.id ? (
                <input
                  className="tree-rename"
                  aria-label={`New name for ${row.id}`}
                  defaultValue={label === row.id ? "" : label}
                  autoFocus
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      const value = (e.target as HTMLInputElement).value;
                      setRenaming(null);
                      change(`rename ${row.id}`, (now) => ({ definition: rename(now, row.id, value) }));
                      setTimeout(() => treeRef.current?.querySelector<HTMLElement>(`[data-id="${row.id}"]`)?.focus());
                    }
                    if (e.key === "Escape") {
                      setRenaming(null);
                      setTimeout(() => treeRef.current?.querySelector<HTMLElement>(`[data-id="${row.id}"]`)?.focus());
                    }
                  }}
                  onBlur={() => setRenaming(null)}
                />
              ) : (
                <span className="tree-label">
                  {label}
                  {label !== row.id && row.id !== COMPONENT && <code className="tree-id">{row.id}</code>}
                </span>
              )}
              <span className="tree-badges">
                {hidden.has(row.id) && (
                  <span className="badge" title="Hidden in the 3D view">
                    <EyeOff aria-hidden />
                    <span className="sr-only">hidden</span>
                  </span>
                )}
                {refs.length > 0 && (
                  <span className="badge" title={`Referenced by ${refs.map((r) => r.id).join(", ")}`}>
                    <Link2 aria-hidden />
                    {refs.length}
                    <span className="sr-only"> references</span>
                  </span>
                )}
                {row.detached && <span className="badge warn">detached</span>}
                {issues > 0 && (
                  <span className="badge warn" title={`${issues} open ${issues === 1 ? "question" : "questions"}`}>
                    <AlertTriangle aria-hidden />
                    {issues}
                    <span className="sr-only"> open {issues === 1 ? "question" : "questions"}</span>
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );

  return (
    <div className={`designer${playground ? " with-playground" : ""}${showDatasheet && datasheet && origin ? " with-datasheet" : ""}`}>
      <div className="designer-bar">
        <div className="designer-title">
          <h2>{d.name || d.id}</h2>
          <span className="designer-meta">
            <code>{d.id}</code> ·{" "}
            {origin ? `project ${origin.title || origin.projectId}, revision ${origin.revision} · files only, no agent connection` : revision != null ? `revision ${revision}` : "not in a project"} ·{" "}
            {dirty ? <strong className="unsaved">Unsaved changes</strong> : <span>Saved</span>}
          </span>
        </div>
        <div className="button-row" role="toolbar" aria-label="Designer">
          {narrow && (
            <>
              <button ref={treeButton} type="button" className="button small" aria-expanded={drawer === "tree"} aria-controls="designer-tree" onClick={() => setDrawer("tree")}>
                <ListTree aria-hidden /> Parts
              </button>
              <button ref={inspectorButton} type="button" className="button small" aria-expanded={drawer === "inspector"} aria-controls="designer-inspector" onClick={() => setDrawer("inspector")}>
                <PanelRight aria-hidden /> Properties
              </button>
            </>
          )}
          <button type="button" className="button small" onClick={doUndo} disabled={!history.past.length} title={`${undoLabel} (Ctrl+Z)`} aria-label={undoLabel}>
            <Undo2 aria-hidden /> Undo
          </button>
          <button type="button" className="button small" onClick={doRedo} disabled={!history.future.length} title={`${redoLabel} (Ctrl+Shift+Z)`} aria-label={redoLabel}>
            <Redo2 aria-hidden /> Redo
          </button>
          <label className="designer-profile">
            Check for{" "}
            <select value={profile} onChange={(e) => setProfile(e.target.value)}>
              {Object.keys(PROFILES).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="button small" onClick={() => startOver()} title="Back to the samples; unsaved changes are asked about first">
            <Home aria-hidden /> Start over
          </button>
          <button type="button" className="button small" onClick={() => fileInput.current?.click()}>
            <FolderOpen aria-hidden /> Open
          </button>
          {onCompare && (
            <button type="button" className="button small" onClick={() => onCompare(true)} title="Compare two URDF revisions in 3D and as numbers">
              <GitCompare aria-hidden /> Compare
            </button>
          )}
          <button type="button" className="button small primary" onClick={save} disabled={!!blockers} title={blockers ? "Fix the problems under Blocks saving first" : "Save the definition as a JSON file (Ctrl+S)"}>
            <Save aria-hidden /> Save
          </button>
          {origin && (
            <button
              type="button"
              className="button small"
              onClick={() => void exportChange()}
              disabled={!!blockers}
              title={`Write the changes since revision ${origin.revision} as a file for the agent's apply_draft_change`}
            >
              <FileUp aria-hidden /> Export change
            </button>
          )}
          {origin && datasheet && (
            <button
              type="button"
              className="button small"
              aria-pressed={showDatasheet}
              onClick={() => {
                setShowDatasheet((on) => !on);
                setPlayground(false);
              }}
              title="Review the cited datasheet and table values of this project"
            >
              <BookOpen aria-hidden /> Datasheet
            </button>
          )}
          <button type="button" className="button small" aria-pressed={playground} onClick={() => {
            setPlayground((on) => !on);
            setShowDatasheet(false);
          }} title="Play a trajectory: limits, conditioning and a TCP trail against time">
            <Activity aria-hidden /> Playground
          </button>
          <input ref={fileInput} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={(e) => void onFile(e.target.files?.[0]).then(() => (e.target.value = ""))} />
        </div>
      </div>
      <OpeningNote floating />
      {notice && (
        <p className="designer-notice" role="status">
          {notice}
        </p>
      )}
      <div className="designer-main">
        {tree}
        <DesignerViewport
          definition={d}
          preview={axes.preview?.definition ?? previewDefinition}
          selected={selected}
          hidden={hidden}
          isolated={isolated}
          meshes={meshes}
          onSelect={choose}
          labelOf={(id) => labelOf(d, id)}
          values={axes.preview ? axes.preview.values : played ? played.values : gripperCommand !== null ? aperture(d, gripperCommand).values : shownAt !== null ? { [selected]: shownAt } : null}
          trail={playground ? trail : null}
          picking={!!picking}
          onPick={onPick}
          handles={handles}
          onHandleMove={onHandleMove}
          onApply={axes.preview ? undefined : applyPreview}
          onCancel={axes.preview ? axes.stop : cancelPreview}
          axisLines={axes.lines}
          previewNote={
            axes.preview
              ? axes.preview.note
              : played
                ? played.note
              : preview
              ? previewText()
              : shownAt !== null
                ? `Shown with ${labelOf(d, selected)} at ${show(shownAt, travelQ, units)} ${unitOf(travelQ, units)}; the definition is unchanged.`
                : gripperCommand !== null
                  ? `Shown with the gripper at ${show(gripperCommand, gripperOf(d)?.kind === "angle" ? "angle" : "length", units)} ${unitOf(gripperOf(d)?.kind === "angle" ? "angle" : "length", units)}; the definition is unchanged.`
                  : null
          }
        />
        <Panel id="designer-inspector" title="Properties" narrow={narrow} open={drawer === "inspector"} onClose={closeDrawer} className="designer-inspector">
          <div ref={inspectorRef as RefObject<HTMLDivElement>}>
            <DesignerInspector
              definition={d}
              baseline={baselineDefinition}
              selected={selected}
              units={units}
              onUnits={setUnits}
              onSelect={choose}
              onPreview={(field, value) => setPreview(value === null ? null : { field, value })}
              axes={axes.panel}
              placement={{
                basis,
                onBasis: setBasis,
                picking,
                onPick: (mode) => {
                  setPicking(mode);
                  setFirstPoint(null);
                },
                shownAt,
                onShowAt: setShownAt,
                handles,
                onHandles: setHandles,
              }}
              onCommit={(field, value) =>
                change(`edit ${selectedKind === "component" ? "component" : labelOf(d, selected)} ${field.split(".").slice(0, 2).join(" ")}`, (now) => {
                  const next = setField(now, selected, field, value);
                  // A sourced value a user replaces is kept beside, so it can be put back (#303).
                  const found = findEntity(now, selected);
                  if (!found) return { definition: next };
                  const key = provenanceKey(found.kind, selected, field);
                  return { definition: keepPrior(now, next, key, getField(found.item, key.split(".").slice(2).join("."))) };
                })
              }
              physical={{
                onStatus: (key, status) => change("status of a value", (now) => ({ definition: withStatus(now, key, status) })),
                onRevert: (key) =>
                  change("put back a sourced value", (now) => {
                    const [collection, id, ...rest] = key.split(".");
                    void collection;
                    return { definition: revertOverride(now, key, (x, v) => setField(x, id, rest.join("."), v)) };
                  }),
                command: gripperCommand,
                onCommand: setGripperCommand,
              }}
            />
          </div>
        </Panel>
      </div>
      {playground && (
        <DesignerPlayground
          definition={d}
          units={units}
          labelOf={(id) => labelOf(d, id)}
          onSelect={choose}
          onPose={onPlayPose}
          onTrail={setTrail}
          onClose={() => setPlayground(false)}
          sampleMotion={sampleMotion(d.id)}
        />
      )}
      {showDatasheet && datasheet && origin && (
        <DesignerDatasheet
          review={datasheet}
          projectId={origin.projectId}
          component={origin.component}
          revision={origin.revision}
          onWrite={(name, text, count) => {
            download(name, text);
            setNotice(`Saved ${name}: ${count} ${count === 1 ? "decision" : "decisions"} on revision ${origin.revision}. Put it in the agent's input folder and ask it to run apply_datasheet_decisions; it checks each one again. Nothing was sent anywhere.`);
          }}
          onClose={() => setShowDatasheet(false)}
        />
      )}
      <section className="designer-diagnostics" aria-label="Diagnostics">
        <h3>
          Diagnostics <span className="designer-meta">for the {profile} profile</span>
        </h3>
        <div className="diagnostic-groups">
          {LEVELS.map(({ level, title }) => {
            const items = findings.filter((f) => f.level === level);
            if (!items.length) return null;
            return (
              <div key={level} className={`diagnostic-group ${level}`}>
                <h4>
                  {title} ({items.length})
                </h4>
                <ul>
                  {items.map((f, i) => (
                    <li key={`${f.code}-${f.path}-${i}`}>
                      <button type="button" className="diagnostic" onClick={() => reveal(f)} disabled={!f.target}>
                        <span className="diagnostic-code">{f.code}</span>
                        <span>
                          {f.target && f.target.id !== COMPONENT && <strong>{labelOf(d, f.target.id)}: </strong>}
                          {f.message}
                        </span>
                        {f.next_action && <span className="diagnostic-next">{f.next_action}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {origin && (
            <AgentQuestions
              origin={origin}
              d={d}
              profile={profile}
              onReveal={(q) => {
                const target = targetOf(d, q.at);
                if (target) reveal({ code: q.code, severity: "info", message: q.message, level: "question", target });
              }}
              onSource={(key, source) => change("source of an answer", (now) => ({ definition: withSource(now, key, source) }))}
            />
          )}
          <MissingFiles missing={missing} relinked={relinked} onPick={(asset, file) => void relink(asset, file)} />
          {!findings.length && <p className="diagnostic-ok">Nothing is missing for the {profile} profile, as far as this page can check.</p>}
          <div className="diagnostic-group unavailable">
            <h4>Not run here</h4>
            <p>
              <span className="diagnostic-code">NOT_RUN</span> Building, simulating and runtime checks need the local RDSA service or an MCP client. A clean check here
              is no claim that the robot loads or moves correctly.
            </p>
            <button type="button" className="button small" onClick={() => setReporting(true)}>
              <Bug aria-hidden /> Report a problem
            </button>
          </div>
        </div>
        <details className="designer-runs-where">
          <summary>What runs where</summary>
          <table>
            <thead>
              <tr>
                <th scope="col">Operation</th>
                <th scope="col">Runs in</th>
              </tr>
            </thead>
            <tbody>
              {RUNS_WHERE.map((r) => (
                <tr key={r.what}>
                  <td>{r.what}</td>
                  <td>{r.where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>

      {deleting && (
        <Dialog
          title={deleting.blocked ? `${labelOf(d, deleting.id)} cannot be deleted` : `Delete ${labelOf(d, deleting.id)}?`}
          onClose={() => setDeleting(null)}
          actions={
            <>
              <button type="button" className="button" onClick={() => setDeleting(null)}>
                {deleting.blocked ? "Close" : "Cancel"}
              </button>
              {!deleting.blocked && (
                <button
                  type="button"
                  className="button primary danger"
                  onClick={() => {
                    const plan = deleting;
                    setDeleting(null);
                    setIsolated(null);
                    change(`delete ${labelOf(d, plan.id)}`, (now) => ({ definition: applyDelete(now, plan), selected: afterDelete(now, plan.id) }));
                  }}
                >
                  Delete {deleting.remove.length} {deleting.remove.length === 1 ? "item" : "items"}
                </button>
              )}
            </>
          }
        >
          {deleting.blocked ? (
            <p>{deleting.blocked}</p>
          ) : (
            <>
              <p>These go with it. Undo brings them back.</p>
              <ul className="delete-list">
                {deleting.remove.map((id) => (
                  <li key={id}>
                    {KIND_NAME[kindOf(id)]} <strong>{labelOf(d, id)}</strong> <code>{id}</code>
                  </li>
                ))}
              </ul>
              {deleting.change.length > 0 && (
                <>
                  <p>These stay, but change:</p>
                  <ul className="delete-list">
                    {deleting.change.map((c) => (
                      <li key={c.id}>
                        <strong>{labelOf(d, c.id)}</strong> {c.what}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </Dialog>
      )}

      {adding && <AddDialog d={d} adding={adding} onClose={() => setAdding(null)} onAdd={(label, make) => change(label, make)} />}

      {incoming && origin && (
        <IncomingDialog
          incoming={incoming}
          current={origin}
          error={mergeError}
          onMerge={(choices) => takeIncoming(choices)}
          onReplace={() => takeIncoming(null)}
          onClose={() => {
            setIncoming(null);
            setMergeError("");
          }}
        />
      )}
      {relinking && (
        <RelinkDialog asset={relinking.asset} result={relinking.result} onUse={() => takeRelinked(relinking.asset, relinking.bytes, relinking.result)} onClose={() => setRelinking(null)} />
      )}

      {replacing && (
        <Dialog
          title={replacing.next ? `Open ${replacing.next.definition.name || replacing.next.definition.id}?` : "Start over?"}
          onClose={() => setReplacing(null)}
          actions={
            <>
              <button type="button" className="button" onClick={keepCopy}>
                <Download aria-hidden /> Download {d.id} as it is
              </button>
              <button
                type="button"
                className="button danger"
                onClick={() => {
                  const next = replacing.next;
                  setReplacing(null);
                  if (next) open(next, true);
                  else startOver(true);
                }}
              >
                {replacing.next ? "Open without my changes" : "Start over without my changes"}
              </button>
              <button type="button" className="button primary" onClick={() => setReplacing(null)}>
                Keep editing
              </button>
            </>
          }
        >
          <p>
            {d.name || d.id} has unsaved changes. They are not kept {replacing.next ? "when another component opens" : "when you go back to the samples"}. Download them first to
            keep a copy, even with problems that block saving.
          </p>
        </Dialog>
      )}
      {reporting && (
        <ReportDialog
          definition={d}
          findings={findings}
          onClose={() => setReporting(false)}
          onSave={(text) => {
            download("rdsa-problem-report.json", text);
            setReporting(false);
            setNotice("Saved rdsa-problem-report.json to your downloads. Nothing was sent anywhere.");
          }}
        />
      )}
      {chooser}
    </div>
  );
}

function AddDialog({
  d,
  adding,
  onClose,
  onAdd,
}: {
  d: RobotDefinition;
  adding: { what: "link" | "frame"; on: string };
  onClose: () => void;
  onAdd: (label: string, make: (d: RobotDefinition) => { definition: RobotDefinition; selected: string }) => void;
}) {
  const [id, setId] = useState(() => freeId(d, adding.what === "link" ? "link" : "tcp"));
  const [type, setType] = useState("");
  const [role, setRole] = useState("tcp");
  const valid = /^[a-z][a-z0-9_]*$/.test(id) && !findEntity(d, id) && (adding.what === "frame" || !!type);
  const add = () => {
    if (!valid) return;
    onClose();
    if (adding.what === "link") onAdd(`add link ${id}`, (now) => addLink(now, adding.on, { id, type }));
    else onAdd(`add frame ${id}`, (now) => addFrame(now, adding.on, role, id));
  };
  return (
    <Dialog
      title={adding.what === "link" ? `Add a link below ${labelOf(d, adding.on)}` : `Add a frame on ${labelOf(d, adding.on)}`}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button primary" disabled={!valid} onClick={add}>
            Add
          </button>
        </>
      }
    >
      <form
        className="designer-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label className="field">
          <span className="field-label">Id</span>
          <input value={id} onChange={(e) => setId(e.target.value)} aria-invalid={!valid && !!id} />
          <span className="field-meta">Lower case letters, digits and _. It never changes after this.</span>
        </label>
        {adding.what === "link" ? (
          <label className="field">
            <span className="field-label">Joint to {labelOf(d, adding.on)}</span>
            <select value={type} onChange={(e) => setType(e.target.value)} required>
              <option value="">Choose a joint type</option>
              {JOINT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <span className="field-meta">Its origin, axis and limits stay unknown until you give them.</span>
          </label>
        ) : (
          <label className="field">
            <span className="field-label">Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {FRAME_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <span className="field-meta">Its transform stays unknown until you give it.</span>
          </label>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
