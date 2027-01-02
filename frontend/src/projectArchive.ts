/**
 * A project archive in the browser (#294): read the ZIP that rdsa/rdsa/project/archive.py writes
 * and check it the way the server does, before the page shows any of it. The website has no
 * server, so this is how a project made by an agent opens there, and how one made in the page
 * leaves it. docs/projects.md describes the layout.
 *
 * Checked here: member paths (no absolute path, no "..", no backslash, no repeat, also by case),
 * the top-level entries, the project version, each revision's files against the SHA-256 in its
 * revision.json, and each embedded asset's blob. A damaged revision is skipped with a warning and
 * the newest valid one opens, as on the server. Content digests (definition identities) are the
 * server's to compute; the page trusts them only through the file hashes it checked.
 */
import type { Diagnostic } from "./assemblySpec";
import type { RobotDefinition } from "./robotDefinition";
import { unzipFiles, zipNames } from "./zip";

export const SCHEMA = "rdsa.project";
export const REVISION_SCHEMA = "rdsa.project-revision";
export const MAJOR = 1;
const TOP = new Set(["project.json", "revisions", "blobs", "evidence"]);
const REVISION = /^revisions\/(r\d{6,})\/(.+)$/;

export interface AssetRecord {
  sha256: string;
  size: number;
  mode: "embedded" | "reference";
}

export interface RevisionRecord {
  number: number;
  parent: number | null;
  op: string;
  created: string;
  message: string;
  digest: string;
  content: {
    components: Record<string, string>;
    assembly: string | null;
    assets: Record<string, AssetRecord>;
  };
  locations?: Record<string, string>;
  files: Record<string, string>;
  [unknown: string]: unknown;
}

export interface OpenedArchive {
  manifest: Record<string, unknown>;
  head: RevisionRecord;
  history: number[];
  components: Record<string, RobotDefinition>;
  assembly: unknown;
  /** Bytes of embedded assets by logical path; reference assets are not in an archive. */
  embedded: Record<string, Uint8Array>;
  references: Record<string, string>;
  /** Evidence records by sequence (#314, #420), as the project wrote them; unreadable ones left out. */
  evidence: Record<string, unknown>[];
  diagnostics: Diagnostic[];
}

export class ArchiveError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(`${diagnostic.code}: ${diagnostic.message}`);
  }
}

function refuse(code: string, message: string, entity?: string): never {
  throw new ArchiveError({ code, severity: "error", message, entity: entity ?? null });
}

export async function sha256(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeName(name: string): string {
  if (name.endsWith("/")) return "";
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.includes("\\") || name.includes("\0"))
    refuse("ARCHIVE_UNSAFE_MEMBER", "a member path is absolute or malformed", name);
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) refuse("ARCHIVE_UNSAFE_MEMBER", "a member path leaves the folder", name);
  return parts.join("/");
}

const decoder = new TextDecoder();
const json = (data: Uint8Array): unknown => JSON.parse(decoder.decode(data));

async function readRevision(
  number: string,
  files: Record<string, Uint8Array>,
  signal?: AbortSignal,
): Promise<{ record: RevisionRecord; components: Record<string, RobotDefinition>; assembly: unknown }> {
  const prefix = `revisions/${number}/`;
  const raw = files[`${prefix}revision.json`];
  if (!raw) throw new Error("revision.json is missing");
  const record = json(raw) as RevisionRecord;
  if (record?.schema !== REVISION_SCHEMA || `r${String(record.number).padStart(6, "0")}` !== number)
    throw new Error("revision.json is not the record of this revision");
  const present = Object.keys(files)
    .filter((path) => path.startsWith(prefix) && path !== `${prefix}revision.json`)
    .map((path) => path.slice(prefix.length))
    .sort();
  const listed = Object.keys(record.files ?? {}).sort();
  if (present.join("\n") !== listed.join("\n")) throw new Error("its files differ from its record");
  const components: Record<string, RobotDefinition> = {};
  let assembly: unknown = null;
  for (const path of listed) {
    signal?.throwIfAborted();
    const data = files[prefix + path];
    if ((await sha256(data)) !== record.files[path]) throw new Error(`${path} changed after it was saved`);
    if (path.startsWith("components/")) {
      const definition = json(data) as RobotDefinition;
      components[definition.id] = definition;
    } else if (path === "assembly.json") assembly = json(data);
  }
  const ids = Object.keys(components).sort();
  if (ids.join("\n") !== Object.keys(record.content?.components ?? {}).sort().join("\n"))
    throw new Error("its components differ from its content");
  return { record, components, assembly };
}

/**
 * Open a project archive. Throws ArchiveError if no part of it can be trusted. With a signal, it
 * stops between files once the signal is aborted (#333) and throws the signal's reason.
 */
export async function openArchive(zip: Uint8Array, signal?: AbortSignal): Promise<OpenedArchive> {
  let names: string[];
  try {
    names = zipNames(zip);
  } catch {
    refuse("ARCHIVE_INVALID", "this is not a ZIP archive");
  }
  const seen = new Map<string, string>();
  for (const name of names) {
    const path = safeName(name);
    if (!path) continue;
    const key = path.toLowerCase();
    if (seen.has(key)) refuse("ARCHIVE_DUPLICATE_MEMBER", "two members write the same file", name);
    seen.set(key, name);
    if (!TOP.has(path.split("/")[0]))
      refuse("PROJECT_ARCHIVE_UNEXPECTED_MEMBER", "the archive holds more than a project", name);
  }
  const files: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(await unzipFiles(zip, signal))) {
    const path = safeName(name);
    if (path) files[path] = data;
  }
  if (!files["project.json"]) refuse("PROJECT_MANIFEST_INVALID", "project.json is missing");
  let manifest: Record<string, unknown>;
  try {
    manifest = json(files["project.json"]) as Record<string, unknown>;
  } catch {
    refuse("PROJECT_MANIFEST_INVALID", "project.json cannot be read", "project.json");
  }
  if (manifest?.schema !== SCHEMA)
    refuse("PROJECT_MANIFEST_INVALID", "project.json is not an RDSA project", "project.json");
  if (String(manifest.version ?? "").split(".")[0] !== String(MAJOR))
    throw new ArchiveError({
      code: "PROJECT_UNSUPPORTED_VERSION",
      severity: "error",
      message: `this page reads project version ${MAJOR}.x`,
      expected: `${MAJOR}.x`,
      observed: manifest.version,
      next_action: "Open it with an RDSA that reads this version.",
    });

  const numbers = [
    ...new Set(Object.keys(files).flatMap((path) => REVISION.exec(path)?.[1] ?? [])),
  ].sort();
  const diagnostics: Diagnostic[] = [];
  const valid: Awaited<ReturnType<typeof readRevision>>[] = [];
  for (const number of numbers) {
    try {
      valid.push(await readRevision(number, files, signal));
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      diagnostics.push({
        code: "PROJECT_REVISION_DAMAGED",
        severity: "warning",
        message: `revision ${number} is damaged: ${(error as Error).message}`,
        entity: `revisions/${number}`,
      });
    }
  }
  const head = valid[valid.length - 1];
  if (!head) refuse("PROJECT_NO_VALID_REVISION", "no revision of this project is readable");
  if (diagnostics.length && numbers[numbers.length - 1] !== `r${String(head.record.number).padStart(6, "0")}`)
    diagnostics.push({
      code: "PROJECT_RECOVERED",
      severity: "warning",
      message: `opened revision ${head.record.number}, the newest undamaged one`,
      observed: head.record.number,
    });
  const embedded: Record<string, Uint8Array> = {};
  const references: Record<string, string> = {};
  const assets: Record<string, AssetRecord> = head.record.content.assets;
  for (const [path, asset] of Object.entries(assets)) {
    signal?.throwIfAborted();
    if (asset.mode === "reference") {
      references[path] = head.record.locations?.[path] ?? "";
      continue;
    }
    const blob = files[`blobs/sha256/${asset.sha256}`];
    if (!blob || (await sha256(blob)) !== asset.sha256)
      refuse("PROJECT_ASSET_MISSING", "an embedded asset is missing or damaged", path);
    embedded[path] = blob;
  }
  const evidence: Record<string, unknown>[] = [];
  for (const path of Object.keys(files).filter((p) => /^evidence\/\d{8,}\.json$/.test(p)).sort()) {
    try {
      const record = json(files[path]) as Record<string, unknown>;
      if (record && typeof record === "object" && record.sequence === Number(path.slice(9, -5))) evidence.push(record);
      else throw new Error("not the record of this sequence");
    } catch {
      diagnostics.push({ code: "PROJECT_EVIDENCE_DAMAGED", severity: "warning", message: "an evidence record cannot be read", entity: path });
    }
  }
  return {
    manifest,
    head: head.record,
    history: valid.map((revision) => revision.record.number),
    components: head.components,
    assembly: head.assembly,
    embedded,
    references,
    evidence,
    diagnostics,
  };
}
