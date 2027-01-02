// A project archive in the browser, against the one rdsa/test/test_project.py exports (#294).
import { vi } from "vitest";
import cases from "./projectArchiveCases.json";
import { ArchiveError, openArchive } from "../projectArchive";
import { unzipFiles, zipFiles } from "../zip";

const archive = () => Uint8Array.from(atob(cases.archive_base64), (c) => c.charCodeAt(0));
const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

async function code(zip: Uint8Array): Promise<string> {
  try {
    await openArchive(zip);
  } catch (error) {
    return (error as ArchiveError).diagnostic.code;
  }
  return "opened";
}

describe("project archive (#294)", () => {
  it("opens the archive the server wrote, with the same revision and content", async () => {
    const opened = await openArchive(archive());
    expect(opened.head.number).toBe(cases.revision);
    expect(opened.head.digest).toBe(cases.digest);
    expect(Object.keys(opened.components).sort()).toEqual(cases.components);
    expect(Object.keys(opened.embedded).sort()).toEqual(cases.embedded);
    expect(opened.references).toEqual(cases.references);
    expect(opened.manifest.team_note).toBe(cases.team_note);
    expect(opened.diagnostics).toEqual([]);
    const arm = opened.components.two_link_arm as unknown as Record<string, unknown>;
    expect(arm.extensions).toEqual({ vendor_x: { stiffness_note: "kept as given", level: 3 } });
  });

  it("stops when its signal is aborted, with the signal's reason (#333)", async () => {
    const controller = new AbortController();
    controller.abort("cancelled");
    await expect(openArchive(archive(), controller.signal)).rejects.toBe("cancelled");
    await expect(unzipFiles(archive(), controller.signal)).rejects.toBe("cancelled");
    // Aborted while the revisions are checked: not reported as a damaged revision.
    const late = new AbortController();
    const files = await unzipFiles(archive());
    const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    let calls = 0;
    const spy = vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation((algorithm, data) => {
      if (++calls === 1) late.abort("cancelled");
      return digest(algorithm, data);
    });
    try {
      await expect(openArchive(await bytes(zipFiles(files)), late.signal)).rejects.toBe("cancelled");
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses repeated, unsafe and unexpected members before reading any", async () => {
    const project = encode({ schema: "rdsa.project", version: "1.0" });
    expect(
      await code(await bytes(zipFiles({ "project.json": project, "PROJECT.JSON": project }))),
    ).toBe("ARCHIVE_DUPLICATE_MEMBER");
    expect(await code(await bytes(zipFiles({ "../project.json": project })))).toBe(
      "ARCHIVE_UNSAFE_MEMBER",
    );
    expect(await code(await bytes(zipFiles({ "/etc/passwd": project })))).toBe(
      "ARCHIVE_UNSAFE_MEMBER",
    );
    expect(await code(await bytes(zipFiles({ "project.json": project, "run.sh": "x" })))).toBe(
      "PROJECT_ARCHIVE_UNEXPECTED_MEMBER",
    );
    expect(await code(new TextEncoder().encode("not a zip"))).toBe("ARCHIVE_INVALID");
  });

  it("refuses another major version and a project without a valid revision", async () => {
    const files = await unzipFiles(archive());
    files["project.json"] = encode({ schema: "rdsa.project", version: "2.0" });
    expect(await code(await bytes(zipFiles(files)))).toBe("PROJECT_UNSUPPORTED_VERSION");
    const only = await unzipFiles(archive());
    const component = Object.keys(only).find((path) => path.endsWith("two_link_arm.json"))!;
    only[component] = encode({ tampered: true });
    expect(await code(await bytes(zipFiles(only)))).toBe("PROJECT_NO_VALID_REVISION");
  });

  it("reads evidence records by sequence and reports damaged ones (#420)", async () => {
    const files = await unzipFiles(archive());
    files["evidence/00000002.json"] = encode({ sequence: 2, kind: "rdsa.datasheet-review", type: "document" });
    files["evidence/00000001.json"] = encode({ sequence: 1, kind: "rdsa.other" });
    files["evidence/00000003.json"] = encode({ sequence: 7 });
    files["evidence/00000004.json"] = new TextEncoder().encode("{not json");
    const opened = await openArchive(await bytes(zipFiles(files)));
    expect(opened.evidence.map((r) => r.sequence)).toEqual([1, 2]);
    expect(opened.diagnostics.filter((d) => d.code === "PROJECT_EVIDENCE_DAMAGED").map((d) => d.entity)).toEqual([
      "evidence/00000003.json",
      "evidence/00000004.json",
    ]);
  });

  it("refuses a damaged embedded asset", async () => {
    const files = await unzipFiles(archive());
    const blob = Object.keys(files).find((path) => path.startsWith("blobs/"))!;
    files[blob] = new TextEncoder().encode("other bytes");
    expect(await code(await bytes(zipFiles(files)))).toBe("PROJECT_ASSET_MISSING");
  });

  it("falls back to the newest undamaged revision", async () => {
    const files = await unzipFiles(archive());
    const head = `revisions/r${String(cases.revision).padStart(6, "0")}/`;
    const next = `revisions/r${String(cases.revision + 1).padStart(6, "0")}/`;
    for (const [path, data] of Object.entries({ ...files }))
      if (path.startsWith(head)) files[next + path.slice(head.length)] = data;
    files[`${next}revision.json`] = encode({ schema: "rdsa.project-revision", number: 99 });
    const opened = await openArchive(await bytes(zipFiles(files)));
    expect(opened.head.number).toBe(cases.revision);
    expect(opened.diagnostics.map((d) => d.code)).toEqual([
      "PROJECT_REVISION_DAMAGED",
      "PROJECT_RECOVERED",
    ]);
  });
});
