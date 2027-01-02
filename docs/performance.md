# Performance measurement (#333)

`tools/perf/` measures the RDSA service and the Robot Designer in a browser on generated
projects, so that budgets can be set from measurements before CI enforces them. It has no budgets yet. #333 sets them once there are
measurements from the reference low-memory machine.

## Fixtures

`python3 tools/perf/perf_fixtures.py LEVEL OUT` writes a project. The same level always gives the
same bytes, and `OUT/manifest.json` lists each file's SHA-256 and triangle count. Nothing is
committed.

| Level | Box faces split into | Repeated copies | Unique meshes | Triangles |
|---|---|---|---|---|
| small | 1 × 1 | 2 | 2 | 158 |
| medium | 20 × 20 | 8 | 4 | 76,862 |
| stress | 70 × 70 | 16 | 8 | 1,646,462 (81 MB) |

Every level holds:

- The #300 demo robot (`tools/demo_robot.py`). Its STL boxes keep their size and place and are
  only subdivided, so authoring, masses and checks behave as in the demo.
- `extra/repeated/`: byte-identical copies, the content to share between instances.
- `extra/unique/`: meshes that differ in one vertex.
- `extra/textured/`: an OBJ with an MTL and a PNG.
- `interrupted/base.stl`: a mesh cut in half, as an import that stopped part way.

Everything is synthetic and CC0-1.0.

## Measurements

```bash
python3 tools/perf/measure.py --level medium --samples 5 --cycles 20 --out perf-out
```

Each sample runs in a new process, so its peak resident memory (`ru_maxrss`) is its own. The
first sample is marked `cold` (a new process; the OS file cache is not dropped) and the rest
`warm`. `perf-out/perf-report.json` holds the machine profile and every sample. `perf-report.md`
is a table of median, 95th percentile and maximum.

| Scenario | What runs | Measures |
|---|---|---|
| `inventory` | `inspect_geometry` of the whole project | wall time, peak memory |
| `decode` | every mesh decoded, then the interrupted one | wall time, peak memory, refusal code (`MESH_MALFORMED`) |
| `author` | the #300 authoring and delivery through `rdsa.api.Client` | wall time, peak memory, time to the first resolved model |
| `cycles` | rounds of `open_draft` and `edit_draft` | memory retained after each round, its median growth, the first and last round's time |
| `cancel` | `inspect_geometry` of the whole project, cancelled 0.5 s in | time from the cancel to the refusal (`JOB_CANCELLED`), workers left (must be 0), memory after |

`inspect_geometry` decodes in a worker process (below), so `peak_rss_kib` is the larger of the
service's peak and its largest worker's, and both are reported (`service_peak_rss_kib`,
`worker_peak_rss_kib`).

`--budget FILE` takes JSON such as `{"author": {"peak_rss_kib": 400000}}` and exits 1 when a
median is over it. No budget file is in the repository.

## Leak detector

The `cycles` scenario uses `tracemalloc` after a garbage collection in each round. It fails
(exit 1) when the median growth from one round to the next, over the second half of the rounds,
is more than `--leak-tolerance` bytes. The default, 16 KiB, is a harness default, not a budget.

The median ignores a single step. A cache that fills once (1.9 MB, once, in the measurements
below) is reported as `largest_step_bytes` and does not fail the run. A least-squares slope
would have counted it as a leak. `--inject-leak` keeps 256 KiB per round on purpose.
`rdsa/test/test_perf_harness.py` checks that the injected leak fails and the clean run passes.
That test asserts no times, so it is not flaky on shared runners.

## Memory limits

`rdsa.memory_guard` runs `inspect_geometry` in a forked worker and watches it (Linux):

- The budget is `RDSA_MEMORY_LIMIT_MB` if set, else the control group's limit (cgroup v2
  `memory.max`, or v1 `memory.limit_in_bytes`, as Docker `--memory` sets it) less what the
  service holds and 128 MB of headroom, else none.
- A worker that grows past the budget, or is killed by the kernel's out-of-memory killer, or
  raises `MemoryError`, is stopped. The mesh it was reading is left out with a
  `MEMORY_LIMIT_REACHED` warning and a recovery action (simplify that mesh, split the folder,
  or give RDSA more memory), and the rest is read again without it, so the answer still lists
  every file. Byte-identical copies of a left-out mesh get `MESH_NOT_READ`. After 8 left-out
  meshes the inspection is refused with the same code. The service, its open drafts and its
  other jobs are untouched: before this, the kernel killed the whole service.
- A cancelled inspection kills the worker at once, which frees everything it held.
- Without fork (macOS, Windows) the step runs in the service as before.

The inventory also holds less: byte-identical files are decoded once, and a mesh's points and
triangles are dropped once it is measured, unless a definition will bind it.
`rdsa.geometry.inventory(..., low_memory=True)` drops those too and decodes a bound mesh again
when it binds it, one at a time. The answer is identical (`test_geometry.py` compares them).

## First measurements

These were measured in the cloud container on 2026-12-31: Linux x86_64, 4 CPUs, 16 GB, Python
3.13, rdsa from source, 5 samples each and 20 cycles. They describe this machine, not a budget.

| Scenario | Measure | small | medium |
|---|---|---|---|
| inventory | wall s | 0.41 | 0.77 |
| inventory | peak RSS MiB | 45 | 97 |
| decode | wall s | 0.14 | 0.20 |
| author | wall s | 0.64 | 0.84 |
| author | first resolved model s | 0.28 | 0.45 |
| author | peak RSS MiB | 52 | 60 |
| cycles | growth B per round | 1063 | 955 |
| cycles | first round s | 0.23 | 0.23 |
| cycles | last round s | 1.41 | 1.51 |

The `cycles` times include `tracemalloc`. Without it, one `open_draft` and `edit_draft` take
0.04 s at 6 revisions and about 0.9 s at 105 revisions. Each one reads and re-hashes every saved
revision, so the time grows with the project's history. This is issue #403.

## The Robot Designer in a browser

```bash
npm --prefix frontend run build
python3 tools/perf/browser.py --level medium --samples 3 --out perf-out [--chromium PATH]
```

`tools/perf/browser.py` authors the level's demo robot over MCP as in #300, adds every mesh it
names to the project as an embedded asset, and exports the project ZIP an agent hands to the
Designer. It serves `frontend/dist` from 127.0.0.1 and drives Chromium with Playwright; nothing
goes to the network. Each sample starts a new browser, opens `#/designer`, chooses the ZIP and
answers "Which component?" with the arm.

| Measure | What it is |
|---|---|
| `open_cold_s` | From choosing the ZIP to the parts tree and the 3D view with every readable mesh drawn (the viewport's `data-meshes-shown`), plus one painted frame. The first open in a new browser. |
| `open_warm_s` | The same, in the same page, after `--warmup` opens that are not counted |
| `select_ms` | A click on a row of the parts tree to the second animation frame after it: the first frame painted with the new selection |
| `heap_open_bytes`, `heap_selected_bytes` | The JavaScript heap after a forced garbage collection, after opening and after the clicks |
| `renderer_rss_bytes`, `gpu_rss_bytes` | Resident memory of the page's renderer and of the GPU process (Linux `/proc`). Mesh bytes are typed arrays and live there, not in the JavaScript heap. |
| `growth_bytes_per_cycle` | The leak detector of `measure.py` over the heap after each counted open |

The Designer's view draws STL and OBJ. The demo arm's two DAE links are listed as unreadable,
so the arm shows five meshes: the base and links 1 and 2 (subdivided STL boxes) and links 3 and
4 (OBJ, 12 triangles each). Memory on a graphics card is not readable from a page, so the report
says `gpu_memory: not_run`.

The heap grows by less on every open for about 60 opens while the page warms up (compiled code,
caches). Measured over 80 opens of the small project, the median step fell from 29 KB in the
first 20 to 0.5 KB in the last 20. Without the warm-up, 20 opens read as a leak of about 22 KB per
open. So 20 opens are discarded first by default. `--inject-leak` keeps 256 KiB per open in the
page as a plain array, which the heap counts; it is caught at about 269 KB per open.
`rdsa/test/test_perf_browser.py` checks the project, the counts and the report without a
browser and asserts no times.

### First browser measurements

Measured in the cloud container on 2026-12-31: Linux x86_64, 4 CPUs, 16 GB, Chromium 159 with
the SwiftShader software renderer, a 1440×900 page. Small and medium: 3 samples, 20 selections,
20 warm-up opens and 20 counted opens each. Stress: 2 samples, 10 selections, 10 and 10. With a
software renderer every frame is drawn by the CPU, so these times describe this machine only.

| Measure | small (60 triangles drawn) | medium (14,424) | stress (176,424) |
|---|---|---|---|
| ZIP size | 38.6 KB | 996 KB | 11.8 MB |
| open, cold, median s | 2.27 | 2.36 | 2.42 |
| open, warm, median s (p95) | 0.147 (0.180) | 0.164 (0.183) | 0.299 (0.336) |
| selection, median ms (p95) | 63.9 (77.3) | 67.0 (104.5) | 126.1 (154.1) |
| JS heap after the clicks, MB | 10.0 | 10.0 | 9.9 |
| renderer RSS, MB | 287 | 290 | 324 |
| GPU process RSS, MB | 223 | 227 | 263 |
| heap growth per open, median B | 7,388 | 3,564 | 7,378 |
| leak detector | pass | pass | pass |

Selection time doubled from medium to stress because a click rebuilt the whole scene and
`designerScene.ts` parsed every mesh's bytes again. That is fixed (#574), see below.

### Shared geometry, cancelling and the light view (#574)

- **Shared geometry.** `designerScene.ts` decodes each mesh file once and keeps the result by
  its bytes. An archive keeps one blob per digest, so every copy of a file is the same bytes.
  Every mesh drawn from those bytes, in every scene rebuilt after a click or an edit, shares one
  `BufferGeometry`. `releaseMeshes` frees it when the project's files change, and
  `disposeObject3D` leaves shared geometry alone.
- **Members as views.** `unzipFiles` returns stored members as views into the ZIP's bytes, not
  as copies.
- **Cancelling.** `openArchive` and `unzipFiles` take an `AbortSignal` and stop between files.
  While a file is opening, the Designer shows a note with a Cancel button. The note floats over
  the page, because a note in the layout would resize and redraw the 3D view on every open.
- **Light view.** This view draws each mesh as its bounding box and keeps only the box.
  - It turns on by itself when the mesh files are over 64 MB, or over 16 MB when
    `navigator.deviceMemory` is 2 GB or less.
  - It also turns on when the last drawing of the component never finished. Before the
    viewport draws meshes, it writes the component's id to localStorage (`drawGuard.ts`). It
    deletes the note two frames after the drawing is on screen. If the note is still there
    when the page comes back, the tab was killed while drawing, and the page says so.
  - The Light button turns it on or off.

`browser.py` now also reports `renderer_growth_bytes_per_cycle`, the median growth of the
renderer's resident memory from one counted open to the next. It is not a failure.

Here are the stress measurements in the cloud container: 2 samples, 10 selections, 20 warm-up
opens and 10 counted opens.

| Measure | before (master 68c815f) | after |
|---|---|---|
| open, warm, median s | 0.284 | 0.265 |
| selection, median ms (p95) | 127 (173) | 93 (120) |
| renderer growth per open, median | +113 KB | -70 KB |

## Not measured yet

These stay NOT_RUN until there is a harness for them:

- the catalog's 3D viewer, and memory on a real graphics card;
- how long a browser import takes to stop after Cancel (it stops between files; not timed);
- stale workers in the browser.

The numbers above belong to the cloud container, not to the reference low-memory machine. No CI
job enforces a budget yet.
