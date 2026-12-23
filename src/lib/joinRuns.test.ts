import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Dataset } from "./dataset";
import { parseGromacsEdr } from "./formats/gromacsEdr";
import { continuation, frameAxis, frameSpacing, joinDatasets, joinRuns, runName } from "./joinRuns";

/** A file of energies (kJ/mol) and a pressure (bar) over time (ps). */
function dataset(x: number[], columns: Record<string, number[]>, extra: Partial<Dataset> = {}): Dataset {
  return {
    engine: "GROMACS",
    title: "test",
    xName: "Time",
    xUnit: "ps",
    quantities: Object.entries(columns).map(([name, y]) => ({ name, unit: name === "Pressure" ? "bar" : "kJ/mol", x, y })),
    notes: [],
    ...extra,
  };
}

const range = (from: number, to: number, step = 1) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

/**
 * A piece of a run from `from` to `to` ps, one frame per ps. Three energies follow the time
 * (so that the same time means the same state) plus `seed`, which tells one run from another;
 * the pressure also depends on the piece, as it does after a restart.
 */
function piece(from: number, to: number, { seed = 0, restart = 0, step = 1 } = {}): Dataset {
  const x = range(from, to, step);
  return dataset(x, {
    Bond: x.map((t) => 100 + seed + Math.sin(t)),
    Potential: x.map((t) => -5000 + seed + 10 * Math.cos(t)),
    "Kinetic energy": x.map((t) => 900 + seed + 5 * Math.sin(2 * t)),
    Pressure: x.map((t) => 1 + seed + 40 * Math.sin(3 * t) + restart),
    "Lamb-System": x.map(() => 1),
  });
}

describe("frameAxis", () => {
  it("gives the x values all quantities share", () => {
    const d = piece(0, 4);
    expect(frameAxis(d)).toBe(d.quantities[0].x);
    // Equal values in separate arrays count as shared too.
    const copy = dataset([0, 1, 2], { A: [1, 2, 3] });
    copy.quantities.push({ name: "B", unit: "", x: [0, 1, 2], y: [4, 5, 6] });
    expect(frameAxis(copy)).toEqual([0, 1, 2]);
  });

  it("gives null when there is no such axis", () => {
    expect(frameAxis(dataset([], {}))).toBeNull();
    expect(frameAxis(dataset([0], { A: [1] }))).toBeNull();
    expect(frameAxis(dataset([0, 1, 1], { A: [1, 2, 3] }))).toBeNull();
    expect(frameAxis(dataset([0, 2, 1], { A: [1, 2, 3] }))).toBeNull();
    expect(frameAxis(dataset([0, NaN, 2], { A: [1, 2, 3] }))).toBeNull();
    expect(frameAxis(dataset([0, 1, 2], { A: [1, 2] }))).toBeNull();
    const other = dataset([0, 1, 2], { A: [1, 2, 3] });
    other.quantities.push({ name: "B", unit: "", x: [0, 1, 3], y: [4, 5, 6] });
    expect(frameAxis(other)).toBeNull();
  });
});

describe("frameSpacing", () => {
  it("is the median distance between frames", () => {
    expect(frameSpacing([0, 2, 4, 6])).toBe(2);
    // Missing frames and an odd last frame do not change it.
    expect(frameSpacing([0, 1, 2, 3, 10, 11, 11.2])).toBe(1);
  });
});

describe("continuation", () => {
  it("recognises the state a continued run starts from, whatever the pressure does", () => {
    expect(continuation(piece(0, 10), piece(10, 20, { restart: 25 }))).toBe("same state");
    // Restarted from a checkpoint before the end of the first file.
    expect(continuation(piece(0, 10), piece(6, 20, { restart: 25 }))).toBe("same state");
  });

  it("falls back on the clock when the states cannot be compared or differ", () => {
    // No frame in common: the second file starts one frame later.
    expect(continuation(piece(0, 10), piece(11, 20))).toBe("time");
    // A frame in common that holds another state: possible, as far as the clock goes.
    expect(continuation(piece(0, 10), piece(10, 20, { seed: 7 }))).toBe("time");
    // Restarted from a checkpoint after the job was killed: the first frame comes later and has drifted.
    expect(continuation(piece(0, 10), piece(6, 20, { seed: 7 }))).toBe("time");
    expect(continuation(piece(0, 10), piece(5.5, 20.5))).toBe("time");
  });

  it("does not take values that never change as evidence", () => {
    const a = dataset(range(0, 5), { Pressure: [3, 9, -4, 12, 5, 7], Box: [4, 4, 4, 4, 4, 4], Lambda: [1, 1, 1, 1, 1, 1] });
    const b = dataset(range(5, 10), { Pressure: [-20, 8, 1, 6, 2, 9], Box: [4, 4, 4, 4, 4, 4], Lambda: [1, 1, 1, 1, 1, 1] });
    expect(continuation(a, b)).toBe("time");
    // One changing quantity that agrees is all the evidence such a file can give.
    const c = dataset(range(5, 10), { Pressure: [7, 8, 1, 6, 2, 9], Box: [4, 4, 4, 4, 4, 4], Lambda: [1, 1, 1, 1, 1, 1] });
    expect(continuation(a, c)).toBe("same state");
  });

  it("refuses files that are not consecutive pieces of one run", () => {
    const a = piece(0, 10);
    expect(continuation(a, piece(0, 20))).toBeNull(); // starts at the same time: a replica
    expect(continuation(a, piece(2, 8))).toBeNull(); // ends before the first file does
    expect(continuation(a, piece(12, 20))).toBeNull(); // a gap of two frames
    expect(continuation(piece(10, 20), a)).toBeNull(); // the wrong way round
    expect(continuation(a, piece(10, 20, { step: 2 }))).toBeNull(); // another frame spacing
    expect(continuation(a, { ...piece(10, 20), engine: "NAMD" })).toBeNull();
    expect(continuation(a, { ...piece(10, 20), xName: "Step", xUnit: "" })).toBeNull(); // no time axis
    expect(continuation({ ...a, xUnit: "" }, { ...piece(10, 20), xUnit: "" })).toBeNull();
    const fewer = piece(10, 20);
    fewer.quantities.pop();
    expect(continuation(a, fewer)).toBeNull(); // other quantities
    const renamed = piece(10, 20);
    renamed.quantities[0] = { ...renamed.quantities[0], unit: "kcal/mol" };
    expect(continuation(a, renamed)).toBeNull(); // another unit
    expect(continuation(a, dataset([10], { Bond: [1] }))).toBeNull(); // a single frame
  });
});

describe("runName", () => {
  it.each([
    [["step5_1.edr", "step5_2.part0002.edr", "step5_10.part0010.edr"], "step5"],
    [["step5_1.edr", "step5_10.part0010.edr"], "step5"],
    [["chain.part0001.edr", "chain.part0002.edr", "chain.part0003.edr"], "chain"],
    [["prod_300K.edr", "prod_300K.part0002.edr"], "prod_300K"],
    [["md.log", "md.part0002.log"], "md"],
    [["run10_a.xvg", "run10_b.xvg"], "run10"],
    [["npt.edr", "md.edr"], "npt + 1 more"],
    [["a1.xvg", "a2.xvg", "a3.xvg"], "a1 + 2 more"],
  ])("%j → %s", (names, expected) => {
    expect(runName(names)).toBe(expected);
  });
});

describe("joinDatasets", () => {
  it("keeps the frame two files hold once, from the earlier file", () => {
    const a = piece(0, 4);
    const b = piece(4, 8, { restart: 25 });
    const joined = joinDatasets([{ name: "md.edr", dataset: a }, { name: "md.part0002.edr", dataset: b }]);
    const pressure = joined.quantities.find((q) => q.name === "Pressure")!;
    expect(pressure.x).toEqual(range(0, 8));
    expect(pressure.y).toEqual([...a.quantities[3].y, ...b.quantities[3].y.slice(1)]);
    expect(pressure.y[4]).not.toBe(b.quantities[3].y[0]);
    expect(joined.notes).toEqual([
      "2 files of one run are joined in time order: md.edr → md.part0002.edr. 1 frame that a file and its continuation both hold is kept once, from the earlier file.",
    ]);
    // One time axis for all quantities, and the files themselves are left as they were.
    expect(joined.quantities.every((q) => q.x === joined.quantities[0].x && q.y.length === 9)).toBe(true);
    expect(joined.quantities.map((q) => [q.name, q.unit])).toEqual(a.quantities.map((q) => [q.name, q.unit]));
    expect([a.quantities[0].x.length, b.quantities[0].x.length, a.quantities[3].y.length]).toEqual([5, 5, 5]);
    expect({ engine: joined.engine, title: joined.title, xName: joined.xName, xUnit: joined.xUnit }).toEqual({ engine: "GROMACS", title: "test", xName: "Time", xUnit: "ps" });
  });

  it("replaces what a file wrote after the time the next one restarts from", () => {
    const a = piece(0, 10);
    const b = piece(6, 12, { restart: 25 });
    const joined = joinDatasets([{ name: "a", dataset: a }, { name: "b", dataset: b }]);
    const pressure = joined.quantities[3];
    expect(pressure.x).toEqual(range(0, 12));
    expect(pressure.y).toEqual([...a.quantities[3].y.slice(0, 7), ...b.quantities[3].y.slice(1)]);
    // The first note describes the join; what was replaced is a note of its own, shown as a warning.
    expect(joined.notes).toEqual([
      "2 files of one run are joined in time order: a → b. 1 frame that a file and its continuation both hold is kept once, from the earlier file.",
      "4 frames written after the time the next file restarts from were replaced by that file's.",
    ]);
  });

  it("keeps every frame when the files share none, and a last frame within half a frame of the next start", () => {
    const joined = joinDatasets([{ name: "a", dataset: piece(0, 3) }, { name: "b", dataset: piece(4, 6) }]);
    expect(joined.quantities[0].x).toEqual(range(0, 6));
    expect(joined.notes).toEqual(["2 files of one run are joined in time order: a → b."]);

    // gmx eneconv writes a frame of the earlier file up to half a frame spacing after the next start.
    const odd = dataset([0, 1, 2, 2.4, 3.1], { A: [10, 11, 12, 12.4, 13.1] });
    const next = dataset([2, 3, 4], { A: [22, 23, 24] });
    const kept = joinDatasets([{ name: "a", dataset: odd }, { name: "b", dataset: next }]);
    expect(kept.quantities[0].x).toEqual([0, 1, 2, 2.4, 3, 4]);
    expect(kept.quantities[0].y).toEqual([10, 11, 12, 12.4, 23, 24]);
    expect(kept.notes).toEqual([
      "2 files of one run are joined in time order: a → b. 1 frame that a file and its continuation both hold is kept once, from the earlier file.",
      "1 frame written after the time the next file restarts from was replaced by that file's.",
    ]);
  });

  it("joins error bars, lists many files by the first and last, and passes on each file's notes", () => {
    const part = (from: number, notes: string[] = []): Dataset => {
      const x = range(from, from + 2);
      return { ...dataset(x, {}), quantities: [{ name: "Distance", unit: "nm", x, y: x.map((t) => t * 2), dy: x.map((t) => t / 10) }], notes };
    };
    const joined = joinDatasets([
      { name: "p1.xvg", dataset: part(0) },
      { name: "p2.xvg", dataset: part(2, ["1 line could not be read and was skipped."]) },
      { name: "p3.xvg", dataset: part(4) },
      { name: "p4.xvg", dataset: part(6, ["a note", "another"]) },
    ]);
    expect(joined.quantities[0].x).toEqual(range(0, 8));
    expect(joined.quantities[0].y).toEqual(range(0, 8).map((t) => t * 2));
    expect(joined.quantities[0].dy).toEqual(range(0, 8).map((t) => t / 10));
    expect(joined.notes).toEqual([
      "4 files of one run are joined in time order: p1.xvg → … → p4.xvg. 3 frames that a file and its continuation both hold are kept once, from the earlier file.",
      "p2.xvg: 1 line could not be read and was skipped.",
      "p4.xvg: a note",
      "p4.xvg: another",
    ]);
  });
});

describe("joinRuns", () => {
  const names = (runs: ReturnType<typeof joinRuns>) => runs.map((r) => [r.name, r.parts, r.indexes]);

  it("joins the pieces of a run in time order, wherever they are in the list, and leaves other files as they are", () => {
    const other = piece(0, 30, { seed: 3 });
    const table = dataset([1, 2, 3], { RMSF: [0.1, 0.2, 0.1] }, { xName: "Residue", xUnit: "" });
    const files = [
      { name: "other.edr", dataset: other },
      { name: "md.part0003.edr", dataset: piece(20, 30, { restart: -8 }) },
      { name: "rmsf.xvg", dataset: table },
      { name: "md.edr", dataset: piece(0, 10) },
      { name: "md.part0002.edr", dataset: piece(10, 20, { restart: 25 }) },
    ];
    const runs = joinRuns(files);
    expect(names(runs)).toEqual([
      ["other.edr", ["other.edr"], [0]],
      ["md", ["md.edr", "md.part0002.edr", "md.part0003.edr"], [3, 4, 1]],
      ["rmsf.xvg", ["rmsf.xvg"], [2]],
    ]);
    expect(runs[0].dataset).toBe(other);
    expect(runs[2].dataset).toBe(table);
    expect(runs[1].dataset.quantities[0].x).toEqual(range(0, 30));
    expect(runs[1].dataset.notes[0]).toBe(
      "3 files of one run are joined in time order: md.edr → md.part0002.edr → md.part0003.edr. 2 frames that a file and its continuation both hold are kept once, from the earlier file.",
    );
  });

  it("tells replicas apart by the state each piece starts from", () => {
    const runs = joinRuns([
      { name: "rep1_1.edr", dataset: piece(0, 10, { seed: 1 }) },
      { name: "rep2_1.edr", dataset: piece(0, 10, { seed: 2 }) },
      { name: "rep2_2.edr", dataset: piece(10, 20, { seed: 2 }) },
      { name: "rep1_2.edr", dataset: piece(10, 20, { seed: 1 }) },
    ]);
    expect(names(runs)).toEqual([
      ["rep1", ["rep1_1.edr", "rep1_2.edr"], [0, 3]],
      ["rep2", ["rep2_1.edr", "rep2_2.edr"], [1, 2]],
    ]);
  });

  it("joins a run restarted before the end of its first file, unless that file could belong to several runs", () => {
    // The second file starts at 6 ps from a checkpoint; its frames no longer match the first file's.
    const first = { name: "md.edr", dataset: piece(0, 10, { seed: 1 }) };
    const restarted = { name: "md.part0002.edr", dataset: piece(6, 20, { seed: 1.5 }) };
    const [run, ...rest] = joinRuns([first, restarted]);
    expect(rest).toEqual([]);
    expect(run.parts).toEqual(["md.edr", "md.part0002.edr"]);
    expect(run.dataset.quantities[0].x).toEqual(range(0, 20));
    expect(run.dataset.quantities[0].y).toEqual([...first.dataset.quantities[0].y.slice(0, 7), ...restarted.dataset.quantities[0].y.slice(1)]);
    // With a replica that covers the same time, the clock cannot say whose restart it is.
    const replica = { name: "rep2.edr", dataset: piece(0, 10, { seed: 2 }) };
    expect(names(joinRuns([first, restarted, replica]))).toEqual([
      ["md.edr", ["md.edr"], [0]],
      ["md.part0002.edr", ["md.part0002.edr"], [1]],
      ["rep2.edr", ["rep2.edr"], [2]],
    ]);
  });

  it("joins nothing when the clock alone leaves a choice", () => {
    // Two files could follow the first, and neither starts from its last state.
    const twoNext = [
      { name: "a.edr", dataset: piece(0, 10) },
      { name: "b.edr", dataset: piece(11, 20, { seed: 1 }) },
      { name: "c.edr", dataset: piece(11, 20, { seed: 2 }) },
    ];
    expect(names(joinRuns(twoNext))).toEqual(twoNext.map((f, i) => [f.name, [f.name], [i]]));
    // Two files could come before the last.
    const twoBefore = [
      { name: "a.edr", dataset: piece(0, 10, { seed: 1 }) },
      { name: "b.edr", dataset: piece(0.5, 10.5, { seed: 2 }) },
      { name: "c.edr", dataset: piece(11, 20) },
    ];
    expect(names(joinRuns(twoBefore))).toEqual(twoBefore.map((f, i) => [f.name, [f.name], [i]]));
    // The same continuation given twice.
    const twice = [
      { name: "a.edr", dataset: piece(0, 10) },
      { name: "b.edr", dataset: piece(10, 20) },
      { name: "b copy.edr", dataset: piece(10, 20) },
    ];
    expect(names(joinRuns(twice))).toEqual(twice.map((f, i) => [f.name, [f.name], [i]]));
  });

  it("gives back what it was given when there is nothing to join", () => {
    expect(joinRuns([])).toEqual([]);
    const one = { name: "md.edr", dataset: piece(0, 10) };
    expect(joinRuns([one])).toEqual([{ name: "md.edr", dataset: one.dataset, parts: ["md.edr"], indexes: [0] }]);
  });
});

describe("a GROMACS run written in three parts (mdrun -noappend)", () => {
  const sample = (name: string) => readFileSync(new URL(`../../public/samples/${name}`, import.meta.url));
  const parts = ["gmx_run.part0003.edr", "gmx_run.part0001.edr", "gmx_run.part0002.edr"].map((name) => ({ name, dataset: parseGromacsEdr(sample(name)) }));

  it("joins to the same frames and values as gmx eneconv writes", () => {
    const runs = joinRuns(parts);
    expect(runs.map((r) => [r.name, r.parts, r.indexes])).toEqual([["gmx_run", ["gmx_run.part0001.edr", "gmx_run.part0002.edr", "gmx_run.part0003.edr"], [1, 2, 0]]]);
    const joined = runs[0].dataset;
    // gmx eneconv -f run.part0001.edr run.part0002.edr run.part0003.edr (GROMACS 2024.5)
    const reference = parseGromacsEdr(readFileSync(new URL("./__fixtures__/gromacs_eneconv_joined.edr", import.meta.url)));
    expect(parts.map((p) => p.dataset.quantities[0].x.length)).toEqual([21, 21, 21]);
    expect(joined.quantities).toHaveLength(39);
    expect(reference.quantities).toHaveLength(39);
    // Time in ps: 0 to 6 ps, a frame every 0.1 ps, the two shared frames (2 and 4 ps) once.
    expect(joined.quantities[0].x).toHaveLength(61);
    expect(joined.quantities[0].x).toEqual(reference.quantities[0].x);
    let compared = 0;
    joined.quantities.forEach((q, k) => {
      expect([q.name, q.unit]).toEqual([reference.quantities[k].name, reference.quantities[k].unit]);
      q.y.forEach((v, i) => {
        compared++;
        if (!Object.is(v, reference.quantities[k].y[i])) throw new Error(`${q.name} differs at ${q.x[i]} ps: ${v} vs ${reference.quantities[k].y[i]}`);
      });
    });
    expect(compared).toBe(39 * 61);
    expect(joined.notes).toEqual([
      "3 files of one run are joined in time order: gmx_run.part0001.edr → gmx_run.part0002.edr → gmx_run.part0003.edr. 2 frames that a file and its continuation both hold are kept once, from the earlier file.",
    ]);
  });
});
