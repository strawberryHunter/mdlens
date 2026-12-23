import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSavedSettings } from "./settings";

describe("parseSavedSettings", () => {
  it("returns the defaults when nothing is saved", () => {
    expect(parseSavedSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it("merges saved values, including nested units, over the defaults", () => {
    const s = parseSavedSettings(JSON.stringify({ fontPt: 10, units: { energy: "kcal/mol" } }));
    expect(s.fontPt).toBe(10);
    expect(s.units).toEqual({ ...DEFAULT_SETTINGS.units, energy: "kcal/mol" });
    expect(s.widthIn).toBe(DEFAULT_SETTINGS.widthIn);
  });

  it("follows the run length for the time unit unless a unit was chosen by hand", () => {
    // Settings saved before the automatic unit existed hold a time unit but no choice about it.
    expect(parseSavedSettings(JSON.stringify({ units: { time: "ns" } })).timeAuto).toBe(true);
    const chosen = parseSavedSettings(JSON.stringify({ timeAuto: false, units: { time: "ps" } }));
    expect([chosen.timeAuto, chosen.units.time]).toEqual([false, "ps"]);
  });

  it("throws on text that is not JSON, so the caller can report it", () => {
    expect(() => parseSavedSettings("{not json")).toThrow();
  });
});
