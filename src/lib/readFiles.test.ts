import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { binaryHint, MAX_QUANTITIES, readFiles } from "./readFiles";
import { readFilesAsync } from "./readFilesClient";
import { analyzeDataset, loadFile } from "./workspace";

const sample = (name: string) => ({ name, text: readFileSync(new URL(`../../public/samples/${name}`, import.meta.url), "utf8") });

describe("readFiles", () => {
  it("parses and analyses each file", () => {
    const [r] = readFiles([sample("namd_equil.log")]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dataset.engine).toBe("NAMD");
    expect(r.analysis.summaries).toHaveLength(r.dataset.quantities.length);
  });

  it("turns files without data and per-atom output into error results", () => {
    const wide = Array.from({ length: MAX_QUANTITIES + 2 }, (_, i) => i).join(" ");
    const results = readFiles([
      { name: "notes.txt", text: "just words\nno numbers here\n" },
      { name: "forces.xvg", text: `${wide}\n${wide}\n` },
    ]);
    expect(results).toEqual([
      { ok: false, name: "notes.txt", error: "no data recognised" },
      { ok: false, name: "forces.xvg", error: `${MAX_QUANTITIES + 1} columns (per-atom output)` },
    ]);
  });
});

describe("binaryHint", () => {
  it("says what to drop instead of a binary GROMACS energy file", () => {
    expect(binaryHint("ener.edr")).toBe("binary GROMACS energy file; drop the run's md.log instead, or convert it with gmx energy -f ener.edr -o energy.xvg");
  });

  it("names the other binary GROMACS files, whatever the letter case", () => {
    expect(binaryHint("traj_comp.XTC")).toBe("binary GROMACS file (.xtc); MDLens reads the text output, such as md.log and .xvg");
    for (const name of ["a.trr", "a.tng", "topol.tpr", "state.cpt"]) expect(binaryHint(name)).toMatch(/^binary GROMACS file/);
  });

  it("has nothing to say about text output", () => {
    for (const name of ["md.log", "energy.xvg", "prod.mdout", "COLVAR", "notes.edr.txt"]) expect(binaryHint(name)).toBeNull();
  });

  it("is the reason readFiles gives, without parsing the file", () => {
    expect(readFiles([{ name: "ener.edr", text: "" }])).toEqual([
      { ok: false, name: "ener.edr", error: "binary GROMACS energy file; drop the run's md.log instead, or convert it with gmx energy -f ener.edr -o energy.xvg" },
    ]);
  });
});

describe("the GROMACS run log sample", () => {
  it("loads as GROMACS with its temperature analysed", () => {
    const [r] = readFiles([sample("gmx_md.log")]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dataset.engine).toBe("GROMACS");
    const i = r.dataset.quantities.findIndex((c) => c.name === "Temperature");
    // The run starts at 200 K and is coupled to 300 K: the production mean is 300 K within a few SE.
    expect(Math.abs(r.analysis.summaries[i].mean - 300)).toBeLessThan(5);
    expect(r.analysis.summaries[i].from).toBeGreaterThan(0);
  });
});

describe("readFilesAsync", () => {
  it("falls back to the main thread where Web Workers do not exist", async () => {
    expect(typeof Worker).toBe("undefined");
    const [r] = await readFilesAsync([sample("charmm_dyn.out")]);
    expect(r.ok && r.dataset.engine).toBe("CHARMM");
  });
});

describe("analyzeDataset", () => {
  it("is what loadFile uses when no analysis is passed in", () => {
    const [r] = readFiles([sample("prod.mdout")]);
    if (!r.ok) throw new Error("sample failed");
    const viaLoad = loadFile("a", "prod.mdout", r.dataset, "#000");
    expect(viaLoad.summaries).toEqual(analyzeDataset(r.dataset).summaries);
    expect(loadFile("a", "prod.mdout", r.dataset, "#000", r.analysis).summaries).toEqual(viaLoad.summaries);
  });
});
