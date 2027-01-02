/**
 * A tab that runs out of memory while it draws a project is killed by the browser, and the page
 * cannot say why (#333). So the viewport notes, before it draws a project's meshes, what it is
 * drawing, and forgets it two frames after the drawing is on screen. A note that is still there
 * when the page comes back means the last drawing never finished: that project then opens in the
 * light view (meshes as boxes), and the page says what happened.
 *
 * The note is kept in localStorage, as a reload after a crash may come in a new tab. It names
 * only the component's id and a byte count, and is ignored after a day.
 */
const KEY = "rdsa.designer.drawing";
const STALE_MS = 24 * 60 * 60 * 1000;

/** Above this many bytes of mesh files a project opens in the light view. */
export const LIGHT_VIEW_BYTES = 64 * 1024 * 1024;
/** The same on a device that says it has at most 2 GB of memory (navigator.deviceMemory). */
export const LIGHT_VIEW_BYTES_SMALL = 16 * 1024 * 1024;

export interface Drawing {
  id: string;
  bytes: number;
  at: number;
}

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function lightViewBytes(memory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory): number {
  return typeof memory === "number" && memory <= 2 ? LIGHT_VIEW_BYTES_SMALL : LIGHT_VIEW_BYTES;
}

export function markDrawing(id: string, bytes: number, storage = store(), now = Date.now()): void {
  try {
    storage?.setItem(KEY, JSON.stringify({ id, bytes, at: now }));
  } catch {
    // A full or blocked storage only loses the note.
  }
}

export function drawn(storage = store()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // As above.
  }
}

/** The drawing that did not finish the last time, if any. */
export function unfinishedDrawing(storage = store(), now = Date.now()): Drawing | null {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? "null");
    if (!raw || typeof raw.id !== "string" || typeof raw.at !== "number" || now - raw.at > STALE_MS) return null;
    return { id: raw.id, bytes: Number(raw.bytes) || 0, at: raw.at };
  } catch {
    return null;
  }
}
