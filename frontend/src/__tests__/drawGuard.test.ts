// The note that tells a tab killed while drawing to open the project light next time (#333).
import { describe, expect, it } from "vitest";
import { drawn, LIGHT_VIEW_BYTES, LIGHT_VIEW_BYTES_SMALL, lightViewBytes, markDrawing, unfinishedDrawing } from "../drawGuard";

function memory(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (k) => items.get(k) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (k) => void items.delete(k),
    setItem: (k, v) => void items.set(k, String(v)),
  };
}

describe("draw guard (#333)", () => {
  it("remembers a drawing until it is on screen, for a day", () => {
    const storage = memory();
    expect(unfinishedDrawing(storage)).toBeNull();
    markDrawing("demo_arm", 12_000_000, storage, 1000);
    expect(unfinishedDrawing(storage, 2000)).toEqual({ id: "demo_arm", bytes: 12_000_000, at: 1000 });
    expect(unfinishedDrawing(storage, 1000 + 25 * 3600 * 1000)).toBeNull();
    drawn(storage);
    expect(unfinishedDrawing(storage, 2000)).toBeNull();
    storage.setItem("rdsa.designer.drawing", "{broken");
    expect(unfinishedDrawing(storage)).toBeNull();
  });

  it("opens light above a size that is smaller on a small device", () => {
    expect(lightViewBytes(undefined)).toBe(LIGHT_VIEW_BYTES);
    expect(lightViewBytes(8)).toBe(LIGHT_VIEW_BYTES);
    expect(lightViewBytes(2)).toBe(LIGHT_VIEW_BYTES_SMALL);
  });
});
