import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { binaryHint, MAX_QUANTITIES, readFiles, skippedNotice, toFileInput } from "./readFiles";
import { readFilesAsync } from "./readFilesClient";
import { analyzeDataset, loadFile } from "./workspace";

const sample = (name: string) => ({ name, text: readFileSync(new URL(`../../public/samples/${name}`, import.meta.url), "utf8") });
const sampleBytes = (name: string) => new Uint8Array(readFileSync(new URL(`../../public/samples/${name}`, import.meta.url)));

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

describe("readFiles: empty files", () => {
  it("says a file is empty instead of 'no data recognised'", () => {
    expect(
      readFiles([
        { name: "empty.xvg", text: "" },
        { name: "blank.log", text: "  \n\n" },
      ]),
    ).toEqual([
      { ok: false, name: "empty.xvg", error: "the file is empty" },
      { ok: false, name: "blank.log", error: "the file is empty" },
    ]);
  });

  it("still names a binary file for what it is", () => {
    expect(readFiles([{ name: "traj.xtc", text: "" }])[0]).toMatchObject({ ok: false, error: expect.stringContaining("binary GROMACS file (.xtc)") });
  });
});

describe("skippedNotice", () => {
  const skipped = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i + 1}.txt`, error: "no data recognised" }));

  it("is empty when nothing was skipped and one sentence for one file", () => {
    expect(skippedNotice([])).toBe("");
    expect(skippedNotice(skipped(1))).toBe("Skipped f1.txt: no data recognised");
  });

  it("lists several files one per line and counts the rest", () => {
    expect(skippedNotice(skipped(3))).toBe("Skipped 3 files\nf1.txt: no data recognised\nf2.txt: no data recognised\nf3.txt: no data recognised");
    expect(skippedNotice(skipped(7)).split("\n")).toEqual([
      "Skipped 7 files",
      "f1.txt: no data recognised",
      "f2.txt: no data recognised",
      "f3.txt: no data recognised",
      "f4.txt: no data recognised",
      "… and 3 more",
    ]);
    expect(skippedNotice(skipped(7), 2).split("\n")).toHaveLength(4);
  });
});

describe("readFiles: files of one run", () => {
  // A GROMACS run written in three parts of 2 ps (mdrun -noappend), a frame every 0.1 ps.
  const part = (n: number) => ({ name: `gmx_run.part000${n}.edr`, text: "", bytes: sampleBytes(`gmx_run.part000${n}.edr`).slice().buffer as ArrayBuffer });

  it("joins them into one result in the place of the first, analysed as one series", () => {
    const results = readFiles([part(3), sample("namd_equil.log"), { name: "notes.txt", text: "just words\n" }, part(1), part(2)]);
    expect(results.map((r) => [r.ok, r.name])).toEqual([
      [true, "gmx_run"],
      [true, "namd_equil.log"],
      [false, "notes.txt"],
    ]);
    const [run, namd] = results;
    if (!run.ok || !namd.ok) throw new Error("expected two files with data");
    // Where the parts are in the list that was given, in time order.
    expect(run.parts).toEqual([3, 4, 0]);
    expect(namd.parts).toBeUndefined();
    expect(run.dataset.quantities).toHaveLength(39);
    const time = run.dataset.quantities[0].x;
    expect([time.length, time[0], time[time.length - 1]]).toEqual([61, 0, 6]); // ps
    expect(run.analysis.notes[0]).toBe(
      "3 files of one run are joined in time order: gmx_run.part0001.edr → gmx_run.part0002.edr → gmx_run.part0003.edr. 2 frames that a file and its continuation both hold are kept once, from the earlier file.",
    );
    // The statistics are those of the joined series, not of one part.
    expect(run.analysis.summaries).toEqual(analyzeDataset(run.dataset).summaries);
    const alone = readFiles([part(1)])[0];
    if (!alone.ok) throw new Error("part 1 failed");
    expect(alone.name).toBe("gmx_run.part0001.edr");
    expect(alone.dataset.quantities[0].x).toHaveLength(21);
    expect(run.analysis.summaries[0].n).toBeGreaterThan(alone.analysis.summaries[0].n);
  });

  it("keeps one result per file when asked to", () => {
    const results = readFiles([part(2), part(1), part(3)], { join: false });
    expect(results.map((r) => [r.ok, r.name, r.ok && r.parts, r.ok && r.dataset.quantities[0].x.length])).toEqual([
      [true, "gmx_run.part0002.edr", undefined, 21],
      [true, "gmx_run.part0001.edr", undefined, 21],
      [true, "gmx_run.part0003.edr", undefined, 21],
    ]);
  });

  it("does not join a part with a file of another kind from the same run", () => {
    // The energy file and the log of one run hold the same times but not the same quantities.
    const results = readFiles([{ name: "gmx_ener.edr", text: "", bytes: sampleBytes("gmx_ener.edr").slice().buffer as ArrayBuffer }, sample("gmx_md.log")]);
    expect(results.map((r) => [r.ok, r.name, r.ok && r.parts])).toEqual([
      [true, "gmx_ener.edr", undefined],
      [true, "gmx_md.log", undefined],
    ]);
  });
});

describe("binaryHint", () => {
  it("says that an energy file is read from its bytes", () => {
    expect(binaryHint("ener.edr")).toBe("binary GROMACS energy file; it is read from its bytes, which were not given");
  });

  it("names the other binary GROMACS files, whatever the letter case", () => {
    expect(binaryHint("traj_comp.XTC")).toBe("binary GROMACS file (.xtc); MDLens reads the energy file (.edr) and the text output, such as md.log and .xvg");
    for (const name of ["a.trr", "a.tng", "topol.tpr", "state.cpt"]) expect(binaryHint(name)).toMatch(/^binary GROMACS file/);
  });

  it("has nothing to say about text output", () => {
    for (const name of ["md.log", "energy.xvg", "prod.mdout", "COLVAR", "notes.edr.txt"]) expect(binaryHint(name)).toBeNull();
  });

  it("is the reason readFiles gives, without parsing the file", () => {
    expect(readFiles([
      { name: "ener.edr", text: "" },
      { name: "traj.trr", text: "" },
    ])).toEqual([
      { ok: false, name: "ener.edr", error: "binary GROMACS energy file; it is read from its bytes, which were not given" },
      { ok: false, name: "traj.trr", error: "binary GROMACS file (.trr); MDLens reads the energy file (.edr) and the text output, such as md.log and .xvg" },
    ]);
  });
});

describe("toFileInput", () => {
  it("takes the bytes of an energy file, whatever it is called", async () => {
    const bytes = sampleBytes("gmx_ener.edr");
    for (const name of ["ener.edr", "ENER.EDR", "backup_of_run7"]) {
      const input = await toFileInput(name, new Blob([bytes]));
      expect(input.name).toBe(name);
      expect(input.text).toBe("");
      expect(Buffer.from(input.bytes!).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  it("takes the bytes of a file named .edr even when it is not one, so that the reader can say so", async () => {
    const input = await toFileInput("notes.edr", new Blob(["just words"]));
    expect(input.bytes?.byteLength).toBe(10);
    expect(readFiles([input])).toEqual([
      { ok: false, name: "notes.edr", error: "could not be read (no GROMACS energy-file header (files from before GROMACS 4.0 have none and are not supported))" },
    ]);
  });

  it("reads nothing of another binary file and the text of the rest", async () => {
    expect(await toFileInput("traj_comp.xtc", new Blob([new Uint8Array(1000)]))).toEqual({ name: "traj_comp.xtc", text: "" });
    expect(await toFileInput("energy.xvg", new Blob(["0 1\n1 2\n"]))).toEqual({ name: "energy.xvg", text: "0 1\n1 2\n" });
    expect(await toFileInput("empty.log", new Blob([]))).toEqual({ name: "empty.log", text: "" });
  });
});

describe("the GROMACS energy file sample", () => {
  it("loads from its bytes with box, volume and density analysed", async () => {
    const [r] = readFiles([await toFileInput("gmx_ener.edr", new Blob([sampleBytes("gmx_ener.edr")]))]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dataset.engine).toBe("GROMACS");
    expect(r.dataset.quantities).toHaveLength(39);
    expect(r.analysis.summaries).toHaveLength(39);
    const mean = (name: string) => r.analysis.summaries[r.dataset.quantities.findIndex((c) => c.name === name)].mean;
    // 392 SPC water molecules coupled to 300 K and 1 bar: about 974 kg/m³ in a 2.29 nm box.
    expect(Math.abs(mean("Temperature") - 300)).toBeLessThan(5);
    expect(mean("Density")).toBeGreaterThan(950);
    expect(mean("Density")).toBeLessThan(1000);
    expect(mean("Box X") ** 3).toBeCloseTo(mean("Volume"), 1);
  });

  it("says why an energy file without frames gives nothing", () => {
    const names = sampleBytes("gmx_ener.edr").slice(0, 920);
    expect(readFiles([{ name: "ener.edr", text: "", bytes: names.buffer }])).toEqual([
      { ok: false, name: "ener.edr", error: "could not be read (it lists 39 energy terms but holds no frame yet)" },
    ]);
    expect(readFiles([{ name: "ener.edr", text: "", bytes: new ArrayBuffer(0) }])).toEqual([{ ok: false, name: "ener.edr", error: "the file is empty" }]);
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

  it("passes the options on", async () => {
    const part = (n: number) => ({ name: `gmx_run.part000${n}.edr`, text: "", bytes: sampleBytes(`gmx_run.part000${n}.edr`).slice().buffer as ArrayBuffer });
    expect((await readFilesAsync([part(1), part(2)])).map((r) => r.name)).toEqual(["gmx_run"]);
    expect((await readFilesAsync([part(1), part(2)], { join: false })).map((r) => r.name)).toEqual(["gmx_run.part0001.edr", "gmx_run.part0002.edr"]);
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
