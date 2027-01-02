#!/usr/bin/env python3
"""The browser half of the #333 measurements: the Robot Designer in Chromium on the projects of
tools/perf/perf_fixtures.py.

    npm --prefix frontend run build
    python3 tools/perf/browser.py [--level small|medium|stress] [--samples N] [--selections S]
                                  [--warmup W] [--cycles K] [--inject-leak]
                                  [--dist frontend/dist] [--out DIR] [--chromium PATH]

The level's fixture is authored over MCP as in #300 (tests/acceptance/authored_robot.py). Every
mesh the definition names is then added to the project as an embedded asset and the project is
exported as a ZIP, the file an agent hands to the Designer. The built frontend is served from
127.0.0.1 by this process; nothing goes to the network.

Each sample starts a new browser. In it:

- `open_cold_s`: from choosing the ZIP, through the "Which component?" answer (the arm), to
  the parts tree and the 3D view with every mesh of the arm the view can read drawn (the
  viewport's `data-meshes-shown`), and the next painted frame.
- `select_ms`: `--selections` clicks on parts of the tree, each from the click to the second
  animation frame after it, which is the first frame painted with the new selection.
- `heap_open_bytes`, `heap_selected_bytes`: the JavaScript heap after a forced garbage
  collection (Chrome DevTools Protocol), after opening and after the clicks; `dom_nodes`.
- `renderer_rss_bytes`, `gpu_rss_bytes`: resident memory of the page's renderer and of the GPU
  process after the clicks (Linux /proc). Mesh bytes and decoded geometry live there, not in the
  JavaScript heap.
- `open_warm_s` and the leak check: the same ZIP opened `--warmup` times, not counted, then
  `--cycles` times in the same page. The heap after each counted open, after garbage
  collection, goes through the median-step detector of measure.py (`growth`). Without the
  warm-up the heap grows by less on every open for some 60 opens (code compiled, caches
  filled) and a short run reads that as a leak. `--inject-leak` keeps 256 KiB per cycle in
  the page on purpose, to prove that it is caught.

Memory on a graphics card is not readable from a page, so `gpu_memory` is reported as not_run;
the GPU process's resident memory stands in for it only with a software renderer. With a
software renderer (SwiftShader, as on CI machines and in containers) the times include CPU
rasterisation, so compare them only on the same declared host. There are no budgets yet;
OUT/perf-browser.json and .md hold the machine, the browser, the renderer, every sample and
the median, 95th percentile and maximum of each measure. Exit 1 when the leak detector fires.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(HERE), str(ROOT / "rdsa")]

import measure  # noqa: E402

LEAK_BYTES = 256 * 1024
# The software renderer of a CI machine is slow, and the stress level is large.
TIMEOUT_MS = 600_000
# The fixture folder that holds each authored component's files.
FOLDERS = {"demo_arm": "arm", "demo_jaws": "gripper"}
# The component the Designer opens: the arm, which holds most of the triangles.
COMPONENT = "demo_arm"

NEXT_FRAME = "() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))"
# Ready: a tree with rows, and a 3D view that drew every mesh it can read; the rest (DAE) are
# listed as missing, and no more than those.
READY = """([shown, unreadable]) => {
  const view = document.querySelector('section[aria-label="3D view"]');
  return !!view && !!document.querySelector('[role="treeitem"]')
    && Number(view.dataset.meshesShown) === shown
    && Number(view.dataset.meshesMissing) === unreadable;
}"""
SELECT = """async (id) => {
  const row = document.querySelector(`[role="treeitem"][data-id="${CSS.escape(id)}"]`);
  const start = performance.now();
  row.click();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return [performance.now() - start, row.getAttribute("aria-selected") === "true"];
}"""
RENDERER = """() => {
  const gl = document.createElement("canvas").getContext("webgl");
  if (!gl) return "none";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}"""
# Numbers in a plain array live in the JavaScript heap; a typed array's bytes would not.
LEAK = f"""() => {{
  const kept = Array.from({{ length: {LEAK_BYTES // 8} }}, (_, i) => i + 0.5);
  (window.__rdsaPerfLeak ||= []).push(kept);
}}"""


def project(level: str, temp: Path) -> tuple[Path, dict[str, Any], list[int]]:
    """The level's project as a ZIP with embedded meshes, its fixture manifest, and how many
    meshes of COMPONENT the Designer's view draws (STL and OBJ) and lists as unreadable (DAE)."""
    import perf_fixtures
    from rdsa.project.archive import export_archive
    from rdsa.project.store import ProjectStore
    from rdsa.workspace.roots import Workspace

    fixture, work = temp / "fixture", temp / "work"
    manifest = perf_fixtures.write(level, fixture)
    work.mkdir()
    measure._author(fixture, work, {})
    store = ProjectStore(Workspace(fixture, work))
    head = store.open("demo").head
    # [drawn, not readable by the view, triangles drawn]: the view draws STL and OBJ and lists a
    # DAE as missing.
    revision, drawable = head.number, [0, 0, 0]
    for component, definition in sorted(head.components.items()):
        paths = sorted({g.mesh.path for link in definition.links for g in link.geometry
                        if g.shape == "mesh" and g.mesh is not None and g.mesh.path})
        for path in paths:
            revision = store.add_asset("demo", revision, path,
                                       f"{FOLDERS[component]}/{path}").revision.number
        if component == COMPONENT:
            for link in definition.links:
                for g in link.geometry:
                    # The view's default layers show visual geometry only.
                    if g.shape == "mesh" and g.mesh is not None and g.role != "collision":
                        drawn = str(g.mesh.path).endswith((".stl", ".obj"))
                        drawable[0 if drawn else 1] += 1
                        if drawn:
                            source = f"{FOLDERS[component]}/{g.mesh.path}"
                            drawable[2] += manifest["triangles"][source]
    name = export_archive(store, "demo", "demo-perf.zip").name
    return work / name, manifest, drawable


def serve(dist: Path) -> tuple[http.server.ThreadingHTTPServer, str]:
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args: Any) -> None:
            pass

    handler = functools.partial(Quiet, directory=str(dist))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/"


def metrics(cdp: Any, system: Any) -> dict[str, Any]:
    cdp.send("HeapProfiler.collectGarbage")
    found = {m["name"]: m["value"] for m in cdp.send("Performance.getMetrics")["metrics"]}
    return {"heap_bytes": found["JSHeapUsedSize"], "dom_nodes": found["Nodes"],
            **processes(system)}


def processes(system: Any) -> dict[str, int | None]:
    """Resident memory of the browser's renderer and GPU processes, in bytes, from Linux's
    /proc; None elsewhere. Mesh bytes held as typed arrays and decoded geometry are outside the
    JavaScript heap, so these are the figures that see them. With a software renderer the GPU
    process holds the buffers a graphics card would."""
    rss: dict[str, int | None] = {"renderer_rss_bytes": None, "gpu_rss_bytes": None}
    for process in system.send("SystemInfo.getProcessInfo")["processInfo"]:
        key = {"renderer": "renderer_rss_bytes", "GPU": "gpu_rss_bytes"}.get(process["type"])
        status = Path(f"/proc/{process['id']}/status")
        if key is None or not status.is_file():
            continue
        for line in status.read_text().splitlines():
            if line.startswith("VmRSS:"):
                rss[key] = (rss[key] or 0) + int(line.split()[1]) * 1024
    return rss


def open_zip(page: Any, archive: Path, drawable: list[int]) -> float:
    """Seconds from choosing the file to the first painted frame with every mesh drawn."""
    chooser = page.locator('input[type="file"][accept*=".zip"]').first
    start = time.perf_counter()
    chooser.set_input_files(str(archive))
    # The project holds two components, so the page asks which; the answer is at once.
    page.get_by_role("dialog").get_by_role("button", name=COMPONENT, exact=True).click(
        timeout=TIMEOUT_MS)
    page.wait_for_function(READY, arg=drawable, timeout=TIMEOUT_MS, polling="raf")
    page.evaluate(NEXT_FRAME)
    return time.perf_counter() - start


def sample(browser: Any, url: str, archive: Path, drawable: list[int], selections: int,
           warmup: int, cycles: int, inject_leak: bool) -> dict[str, Any]:
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    cdp = context.new_cdp_session(page)
    cdp.send("Performance.enable")
    system = browser.new_browser_cdp_session()
    page.goto(url + "#/designer")
    page.locator('input[type="file"][accept*=".zip"]').first.wait_for(state="attached")
    opened = open_zip(page, archive, drawable)
    after_open = metrics(cdp, system)
    rows = page.eval_on_selector_all('[role="treeitem"]', "rows => rows.map(r => r.dataset.id)")
    times, missed = [], 0
    for k in range(selections):
        # Every row in turn, so each click changes the selection.
        elapsed, selected = page.evaluate(SELECT, rows[k % len(rows)])
        times.append(elapsed)
        missed += not selected
    after_select = metrics(cdp, system)
    # Opens that are not counted: the heap grows while the page warms up (compiled code, inline
    # caches) by less each time, and would read as a leak over a few cycles.
    for _ in range(warmup):
        open_zip(page, archive, drawable)
    warm, heaps, resident = [], [], []
    for _ in range(cycles):
        if inject_leak:
            page.evaluate(LEAK)
        warm.append(open_zip(page, archive, drawable))
        after = metrics(cdp, system)
        heaps.append(int(after["heap_bytes"]))
        if after["renderer_rss_bytes"] is not None:
            resident.append(int(after["renderer_rss_bytes"]))
    context.close()
    return {"open_cold_s": opened, "select_ms": times, "selections_missed": missed,
            "heap_open_bytes": after_open["heap_bytes"],
            "heap_selected_bytes": after_select["heap_bytes"],
            "renderer_rss_bytes": after_select["renderer_rss_bytes"],
            "gpu_rss_bytes": after_select["gpu_rss_bytes"],
            "dom_nodes": after_select["dom_nodes"], "rows": len(rows), "open_warm_s": warm,
            "heap_cycles_bytes": heaps, "growth_bytes_per_cycle": measure.growth(heaps),
            # Mesh bytes and decoded geometry live outside the heap: the renderer's resident
            # memory over the same opens shows whether they are let go (#333). Not a failure.
            "renderer_cycles_bytes": resident,
            "renderer_growth_bytes_per_cycle":
                measure.growth(resident) if len(resident) > 1 else None,
            "page_errors": errors}


def run(level: str, samples: int, selections: int, warmup: int, cycles: int, inject_leak: bool,
        dist: Path, out: Path, leak_tolerance: float = measure.LEAK_TOLERANCE,
        chromium: str | None = None) -> dict[str, Any]:
    from playwright.sync_api import sync_playwright

    if not (dist / "index.html").is_file():
        raise SystemExit(f"{dist} has no index.html: run `npm --prefix frontend run build`")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rdsa-perf-browser-") as temp:
        archive, manifest, drawable = project(level, Path(temp))
        server, url = serve(dist)
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path=chromium,
                                           args=["--enable-precise-memory-info"])
                probe = browser.new_page()
                renderer = probe.evaluate(RENDERER)
                probe.close()
                runs = [sample(browser, url, archive, drawable, selections, warmup, cycles,
                               inject_leak)
                        for _ in range(samples)]
                version = browser.version
                browser.close()
        finally:
            server.shutdown()
        size = archive.stat().st_size
    flat = [t for r in runs for t in r["select_ms"]]
    measures = {
        "open_cold_s": measure.summary([r["open_cold_s"] for r in runs]),
        "open_warm_s": measure.summary([t for r in runs for t in r["open_warm_s"]] or [0.0]),
        "select_ms": measure.summary(flat or [0.0]),
        "heap_open_bytes": measure.summary([r["heap_open_bytes"] for r in runs]),
        "heap_selected_bytes": measure.summary([r["heap_selected_bytes"] for r in runs]),
        "dom_nodes": measure.summary([r["dom_nodes"] for r in runs]),
        **{key: measure.summary([r[key] for r in runs]) for key in
           ("renderer_rss_bytes", "gpu_rss_bytes") if all(r[key] is not None for r in runs)},
        "growth_bytes_per_cycle": measure.summary([r["growth_bytes_per_cycle"] for r in runs]),
        **({"renderer_growth_bytes_per_cycle": measure.summary(
            [r["renderer_growth_bytes_per_cycle"] for r in runs])}
           if all(r.get("renderer_growth_bytes_per_cycle") is not None for r in runs) else {}),
    }
    failures = []
    worst = measures["growth_bytes_per_cycle"]["max"]
    if cycles >= 2 and worst > leak_tolerance:
        failures.append(f"cycles: the heap retained grows {worst:.0f} B per open, over the "
                        f"tolerance of {leak_tolerance:.0f} B")
    for k, r in enumerate(runs):
        if r["selections_missed"]:
            failures.append(f"sample {k}: {r['selections_missed']} clicks selected nothing")
        if r["page_errors"]:
            failures.append(f"sample {k}: page errors: {r['page_errors'][:3]}")
    report = {
        "schema_version": "rdsa.perf-browser/1", "level": level, "machine": measure.machine(),
        "browser": {"name": "chromium", "version": version, "renderer": renderer,
                    "viewport": [1440, 900]},
        "fixture": {"total_triangles": manifest["total_triangles"],
                    "params": manifest["params"], "zip_bytes": size,
                    "component": COMPONENT, "meshes_drawn": drawable[0],
                    "meshes_unreadable": drawable[1], "triangles_drawn": drawable[2]},
        "settings": {"samples": samples, "selections": selections, "warmup": warmup,
                     "cycles": cycles,
                     "inject_leak": inject_leak, "leak_tolerance_bytes": leak_tolerance},
        "gpu_memory": "not_run", "measures": measures, "samples": runs, "failures": failures}
    (out / "perf-browser.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "perf-browser.md").write_text(table(report))
    return report


def table(report: dict[str, Any]) -> str:
    m, b, f = report["machine"], report["browser"], report["fixture"]
    lines = [f"# RDSA Robot Designer in a browser, level {report['level']}", "",
             f"{m['platform']}, {m['cpus']} CPUs, {m['memory_kib']} KiB memory. Chromium "
             f"{b['version']}, renderer {b['renderer']}, {b['viewport'][0]}x{b['viewport'][1]}. "
             f"Project: {f['total_triangles']} triangles in the fixture, ZIP {f['zip_bytes']} B; "
             f"{f['component']} open with {f['meshes_drawn']} meshes drawn "
             f"({f['triangles_drawn']} triangles) and "
             f"{f['meshes_unreadable']} DAE listed as unreadable. GPU memory: "
             f"{report['gpu_memory']}.", "",
             "| Measure | n | Median | p95 | Max |", "|---|---|---|---|---|"]
    for key, s in report["measures"].items():
        lines.append(f"| {key} | {s['n']} | {s['median']:.4g} | {s['p95']:.4g} | "
                     f"{s['max']:.4g} |")
    lines += ["", "Failures: " + ("; ".join(report["failures"]) or "none"), ""]
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--level", default="small", choices=("small", "medium", "stress"))
    parser.add_argument("--samples", type=int, default=3)
    parser.add_argument("--selections", type=int, default=20)
    parser.add_argument("--warmup", type=int, default=20)
    parser.add_argument("--cycles", type=int, default=20)
    parser.add_argument("--leak-tolerance", type=float, default=measure.LEAK_TOLERANCE)
    parser.add_argument("--inject-leak", action="store_true")
    parser.add_argument("--dist", type=Path, default=ROOT / "frontend" / "dist")
    parser.add_argument("--out", type=Path, default=Path("perf-out"))
    parser.add_argument("--chromium", help="a Chromium binary other than Playwright's own")
    args = parser.parse_args(argv)
    report = run(args.level, args.samples, args.selections, args.warmup, args.cycles,
                 args.inject_leak,
                 args.dist, args.out, args.leak_tolerance, args.chromium)
    print(table(report))
    return 1 if report["failures"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
