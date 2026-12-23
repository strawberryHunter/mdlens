import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { edrTerm, isGromacsEdr, parseGromacsEdr, readEdr } from "./gromacsEdr";
import { parseGromacsLog } from "./gromacsLog";

/** Writes XDR (big-endian) the way GROMACS does, for cases that no small run produces. */
class Xdr {
  private bytes: number[] = [];

  private put(size: number, write: (view: DataView) => void): this {
    const view = new DataView(new ArrayBuffer(size));
    write(view);
    this.bytes.push(...new Uint8Array(view.buffer));
    return this;
  }

  int = (v: number) => this.put(4, (d) => d.setInt32(0, v));
  int64 = (v: number) => this.put(8, (d) => d.setBigInt64(0, BigInt(v)));
  float = (v: number) => this.put(4, (d) => d.setFloat32(0, v));
  double = (v: number) => this.put(8, (d) => d.setFloat64(0, v));

  text(s: string): this {
    const utf8 = new TextEncoder().encode(s);
    this.int(utf8.length);
    this.bytes.push(...utf8);
    while (this.bytes.length % 4) this.bytes.push(0);
    return this;
  }

  done = () => new Uint8Array(this.bytes);
}

const INT = 0;
const FLOAT = 1;
const DOUBLE = 2;
const INT64 = 3;
const CHAR = 4;
const STRING = 5;

interface Frame {
  step: number;
  time: number;
  values: number[];
  /** mdrun kept sums: every value is followed by its average and its sum. */
  sums?: boolean;
  /** Blocks, each a list of parts. Before version 4 a block is one part of reals, whatever type is given here. */
  blocks?: { type: number; items: (number | string)[] }[][];
  /** Distance restraints of a file before version 4: stored twice, as time averages and as instantaneous values. */
  disre?: number[];
}

/** An energy file as GROMACS writes it; `version` 2 to 4 gives the layouts of GROMACS 4.0. */
function edrBytes(terms: [name: string, unit: string][], frames: Frame[], opts: { double?: boolean; version?: number } = {}): Uint8Array {
  const version = opts.version ?? 5;
  const x = new Xdr().int(-55555).int(version).int(terms.length);
  for (const [name, unit] of terms) x.text(name).text(unit);
  const real = (v: number) => (opts.double ? x.double(v) : x.float(v));
  for (const f of frames) {
    real(-2e10);
    x.int(-7777777).int(version).double(f.time).int64(f.step).int(f.sums ? 10 : 0);
    if (version >= 3) x.int64(10);
    if (version >= 5) x.double(0.002);
    x.int(f.values.length).int(version < 4 ? (f.disre?.length ?? 0) : 0).int(f.blocks?.length ?? 0);
    for (const block of f.blocks ?? []) {
      if (version < 4) {
        x.int(block[0].items.length);
        continue;
      }
      x.int(6).int(block.length);
      for (const part of block) x.int(part.type).int(part.items.length);
    }
    x.int(f.values.length * (opts.double ? 8 : 4) * 4).int(0).int(0);
    for (const v of f.values) {
      real(v);
      // Decoys: an average and a sum that must never be read as the value.
      if (f.sums) real(v + 1000), real(v * 10);
    }
    if (version < 4) for (const v of [...(f.disre ?? []), ...(f.disre ?? [])]) real(v);
    for (const block of f.blocks ?? [])
      for (const part of block)
        for (const item of part.items) {
          if (version < 4) real(item as number);
          else if (part.type === INT || part.type === CHAR) x.int(item as number);
          else if (part.type === FLOAT) x.float(item as number);
          else if (part.type === DOUBLE) x.double(item as number);
          else if (part.type === INT64) x.int64(item as number);
          else x.int(new TextEncoder().encode(item as string).length + 1).text(item as string);
        }
  }
  return x.done();
}

const TERMS: [string, string][] = [
  ["Potential", "kJ/mol"],
  ["Kinetic En.", "kJ/mol"],
  ["Temperature", "K"],
];
const frame = (step: number, extra: Partial<Frame> = {}): Frame => ({ step, time: step * 0.002, values: [-100 - step, 50 + step, 300], ...extra });

describe("isGromacsEdr", () => {
  it("knows an energy file by its first four bytes", () => {
    expect(isGromacsEdr(edrBytes(TERMS, []))).toBe(true);
    expect(isGromacsEdr(new Uint8Array([0xff, 0xff, 0x26, 0xfd]))).toBe(true);
  });

  it("is false for text, for other binary files and for fewer than four bytes", () => {
    expect(isGromacsEdr(new TextEncoder().encode("# gmx energy\n@ title"))).toBe(false);
    expect(isGromacsEdr(new Uint8Array([0, 0, 0x07, 0xc9]))).toBe(false);
    expect(isGromacsEdr(new Uint8Array([0xff, 0xff]))).toBe(false);
  });

  it("looks at the bytes it was given, not at the start of their buffer", () => {
    const padded = new Uint8Array([1, 2, 3, 4, 0xff, 0xff, 0x26, 0xfd]);
    expect(isGromacsEdr(padded.subarray(4))).toBe(true);
    expect(isGromacsEdr(padded)).toBe(false);
  });
});

describe("edrTerm", () => {
  it.each([
    ["Potential", "kJ/mol", "Potential energy", "kJ/mol"],
    ["Kinetic En.", "kJ/mol", "Kinetic energy", "kJ/mol"],
    ["LJ (SR)", "kJ/mol", "LJ (SR)", "kJ/mol"],
    ["Pres. DC (bar)", "bar", "Pres. DC", "bar"],
    ["Pressure", "bar", "Pressure", "bar"],
    ["Box-X", "nm", "Box X", "nm"],
    ["Volume", "nm^3", "Volume", "nm³"],
    ["Density", "kg/m^3", "Density", "kg/m³"],
    ["Constr. rmsd", "", "Constr. rmsd", ""],
    ["#Surf*SurfTen", "bar nm", "#Surf*SurfTen", "bar nm"],
  ])("%s in %s", (name, unit, shownName, shownUnit) => {
    expect(edrTerm({ name, unit })).toEqual({ name: shownName, unit: shownUnit });
  });
});

describe("readEdr", () => {
  it("reads names, units, steps, times and the instantaneous value of every term", () => {
    const edr = readEdr(edrBytes(TERMS, [frame(0), frame(50, { sums: true }), frame(100)]));
    expect(edr.double).toBe(false);
    expect(edr.terms).toEqual([
      { name: "Potential", unit: "kJ/mol" },
      { name: "Kinetic En.", unit: "kJ/mol" },
      { name: "Temperature", unit: "K" },
    ]);
    expect(edr.steps).toEqual([0, 50, 100]);
    expect(edr.times).toEqual([0, 0.1, 0.2]);
    // The middle frame also stores averages and sums; they are not the values.
    expect(edr.values).toEqual([
      [-100, -150, -200],
      [50, 100, 150],
      [300, 300, 300],
    ]);
    expect(edr).toMatchObject({ framesWithoutTerms: 0, blocks: 0, cutOffBytes: 0, skipped: [] });
  });

  it.each([2, 3, 4])("reads the frame layout of version %i, in single and double precision", (version) => {
    const blocks = [[{ type: FLOAT, items: [1.5, 2.5, 3.5] }], [{ type: FLOAT, items: [9] }]];
    const frames = [frame(0, { blocks }), frame(50, { sums: true, blocks, disre: [0.31, 0.42] }), frame(100, { disre: [0.3, 0.4] }), frame(150)];
    for (const double of [false, true]) {
      const edr = readEdr(edrBytes(TERMS, frames, { version, double }));
      expect(edr.double).toBe(double);
      expect(edr.steps).toEqual([0, 50, 100, 150]);
      expect(edr.times).toEqual([0, 0.1, 0.2, 0.3]);
      expect(edr.values).toEqual([
        [-100, -150, -200, -250],
        [50, 100, 150, 200],
        [300, 300, 300, 300],
      ]);
      // Before version 4 the distance restraints are one more block.
      expect(edr.blocks).toBe(version < 4 ? 6 : 4);
      expect(edr).toMatchObject({ cutOffBytes: 0, skipped: [] });
    }
  });

  it("keeps group names that are not ASCII", () => {
    const edr = readEdr(edrBytes([["T-단백질", "K"], ["T-Protéine", "K"]], [{ step: 0, time: 0, values: [300, 301] }]));
    expect(edr.terms.map((t) => t.name)).toEqual(["T-단백질", "T-Protéine"]);
    expect(edr.values).toEqual([[300], [301]]);
  });

  it("reads a double-precision file without losing digits", () => {
    const v = -12345.678901234567;
    const edr = readEdr(edrBytes(TERMS, [{ step: 7, time: 0.014, values: [v, 1 / 3, 300], sums: true }], { double: true }));
    expect(edr.double).toBe(true);
    expect(edr.values.map((c) => c[0])).toEqual([v, 1 / 3, 300]);
    expect(edr.steps).toEqual([7]);
  });

  it("stores a single-precision value as the nearest float, as the file does", () => {
    const edr = readEdr(edrBytes(TERMS, [{ step: 0, time: 0, values: [0.1, 0.2, 0.3] }]));
    expect(edr.values.map((c) => c[0])).toEqual([Math.fround(0.1), Math.fround(0.2), Math.fround(0.3)]);
  });

  it("steps over blocks of every data type and still finds the next frame", () => {
    const blocks = [
      [
        { type: DOUBLE, items: [1.5, 2.5, 3.5] },
        { type: INT, items: [1, 2] },
      ],
      [
        { type: FLOAT, items: [0.5] },
        { type: INT64, items: [2 ** 40, 7] },
        { type: CHAR, items: [65, 66, 67] },
        { type: STRING, items: ["state", "ab"] },
      ],
    ];
    const edr = readEdr(edrBytes(TERMS, [frame(0, { blocks }), frame(50, { blocks, sums: true }), frame(100)]));
    expect(edr.steps).toEqual([0, 50, 100]);
    expect(edr.values[0]).toEqual([-100, -150, -200]);
    expect(edr.blocks).toBe(4);
    expect(edr.skipped).toEqual([]);
    expect(edr.cutOffBytes).toBe(0);
  });

  it("counts frames that hold blocks but no energy terms, and keeps the others", () => {
    const only = { step: 25, time: 0.05, values: [], blocks: [[{ type: DOUBLE, items: [1, 2] }]] };
    const edr = readEdr(edrBytes(TERMS, [frame(0), only, frame(50)]));
    expect(edr.steps).toEqual([0, 50]);
    expect(edr.framesWithoutTerms).toBe(1);
    expect(edr.blocks).toBe(1);
  });

  it("keeps the complete frames of a file that ends inside a frame", () => {
    const whole = edrBytes(TERMS, [frame(0), frame(50), frame(100)]);
    const two = edrBytes(TERMS, [frame(0), frame(50)]).length;
    for (const cut of [two + 1, two + 30, whole.length - 1]) {
      const edr = readEdr(whole.subarray(0, cut));
      expect(edr.steps).toEqual([0, 50]);
      expect(edr.cutOffBytes).toBe(cut - two);
      expect(edr.skipped).toEqual([]);
    }
  });

  it("counts bytes at the end that are not a frame", () => {
    const good = edrBytes(TERMS, [frame(0), frame(50)]);
    const junk = new Uint8Array(40).fill(0x41);
    const edr = readEdr(new Uint8Array([...good, ...junk]));
    expect(edr.steps).toEqual([0, 50]);
    expect(edr.skipped).toEqual([{ afterFrame: 2, bytes: 40 }]);
    expect(edr.cutOffBytes).toBe(0);
  });

  it("skips a hole of zeros and half a frame, as a crash leaves, and reads the frames after it", () => {
    const names = edrBytes(TERMS, []).length;
    const before = edrBytes(TERMS, [frame(0), frame(50)]);
    const after = edrBytes(TERMS, [frame(400), frame(450), frame(500)]).subarray(names);
    const halfFrame = edrBytes(TERMS, [frame(350)]).subarray(names + 30);
    for (const double of [false, true]) {
      const n = edrBytes(TERMS, [], { double }).length;
      const b = edrBytes(TERMS, [frame(0), frame(50)], { double });
      const a = edrBytes(TERMS, [frame(400), frame(450), frame(500)], { double }).subarray(n);
      const half = edrBytes(TERMS, [frame(350)], { double }).subarray(n + 30);
      const edr = readEdr(new Uint8Array([...b, ...new Uint8Array(4096), ...half, ...a]));
      expect(edr.double).toBe(double);
      expect(edr.steps).toEqual([0, 50, 400, 450, 500]);
      expect(edr.values[0]).toEqual([-100, -150, -500, -550, -600]);
      expect(edr.skipped).toEqual([{ afterFrame: 2, bytes: 4096 + half.length }]);
      expect(edr.cutOffBytes).toBe(0);
    }
    // Two holes are two stretches; a cut-off frame after them is still told apart.
    const twice = new Uint8Array([...before, ...new Uint8Array(100), ...after, ...halfFrame, ...after.subarray(0, after.length - 7)]);
    const edr = readEdr(twice);
    expect(edr.steps).toEqual([0, 50, 400, 450, 500, 400, 450]);
    expect(edr.skipped).toEqual([
      { afterFrame: 2, bytes: 100 },
      { afterFrame: 5, bytes: halfFrame.length },
    ]);
    expect(edr.cutOffBytes).toBe(after.length / 3 - 7);
  });

  it("finds the precision from a later frame when the first one is damaged", () => {
    for (const double of [false, true]) {
      const bytes = edrBytes(TERMS, [frame(0), frame(50), frame(100)], { double });
      const names = edrBytes(TERMS, [], { double }).length;
      bytes.fill(0, names, names + 16);
      const edr = readEdr(bytes);
      expect(edr.double).toBe(double);
      expect(edr.steps).toEqual([50, 100]);
      expect(edr.skipped).toEqual([{ afterFrame: 0, bytes: (bytes.length - names) / 3 }]);
    }
  });

  it("does not trust a frame with another number of terms", () => {
    const names = edrBytes(TERMS, []).length;
    const other = edrBytes(TERMS, [{ step: 50, time: 0.1, values: [1, 2] }]).subarray(names);
    const edr = readEdr(new Uint8Array([...edrBytes(TERMS, [frame(0)]), ...other, ...edrBytes(TERMS, [frame(100)]).subarray(names)]));
    expect(edr.steps).toEqual([0, 100]);
    expect(edr.skipped).toEqual([{ afterFrame: 1, bytes: other.length }]);
  });

  it("reads from a view into a larger buffer, as Node's file reads are", () => {
    const bytes = edrBytes(TERMS, [frame(0), frame(50)]);
    const big = new Uint8Array(bytes.length + 16);
    big.set(bytes, 8);
    expect(readEdr(big.subarray(8, 8 + bytes.length)).steps).toEqual([0, 50]);
    expect(readEdr(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer).steps).toEqual([0, 50]);
  });

  it("refuses what is not an energy file it knows, saying why", () => {
    expect(() => readEdr(new TextEncoder().encode("@ title energies\n1 2 3\n"))).toThrow(/no GROMACS energy-file header/);
    expect(() => readEdr(edrBytes(TERMS, [], { version: 1 }))).toThrow("energy file version 1 is not supported (GROMACS 4.0 and later write 2 to 5)");
    expect(() => readEdr(edrBytes(TERMS, [], { version: 6 }))).toThrow("energy file version 6 is newer than the version 5 this reader knows");
    expect(() => readEdr(edrBytes(TERMS, []).subarray(0, 30))).toThrow("the file ends inside its list of energy terms");
    expect(() => readEdr(new Uint8Array([0xff, 0xff]))).toThrow("the file ends inside its list of energy terms");
    expect(() => readEdr(new Uint8Array(0))).toThrow("the file is empty");
    expect(() => readEdr(new Xdr().int(-55555).int(5).int(2).int(100_000).done())).toThrow("the list of energy terms is damaged (a text of 100000 bytes)");
  });
});

describe("parseGromacsEdr", () => {
  it("gives every term with the file's unit against time in ps", () => {
    const d = parseGromacsEdr(edrBytes([...TERMS, ["Pres. DC (bar)", "bar"], ["Volume", "nm^3"]], [0, 50, 100].map((s) => ({ step: s, time: s * 0.002, values: [-100, 50, 300, -1.5, 27 + s] }))));
    expect(d).toMatchObject({ engine: "GROMACS", title: "GROMACS energy file", xName: "Time", xUnit: "ps", notes: [] });
    expect(d.quantities.map((q) => [q.name, q.unit])).toEqual([
      ["Potential energy", "kJ/mol"],
      ["Kinetic energy", "kJ/mol"],
      ["Temperature", "K"],
      ["Pres. DC", "bar"],
      ["Volume", "nm³"],
    ]);
    expect(d.quantities[4].x).toEqual([0, 0.1, 0.2]);
    expect(d.quantities[4].y).toEqual([27, 77, 127]);
  });

  it("plots a minimisation against the step", () => {
    const terms: [string, string][] = [
      ["Potential", "kJ/mol"],
      ["Pressure", "bar"],
    ];
    const d = parseGromacsEdr(edrBytes(terms, [0, 1, 2, 4].map((s) => ({ step: s, time: s, values: [-10 * s, 1] }))));
    expect(d).toMatchObject({ title: "GROMACS minimisation energies", xName: "Step", xUnit: "" });
    expect(d.quantities[0].x).toEqual([0, 1, 2, 4]);
  });

  it("does not take a dynamics run for a minimisation because step and time agree once", () => {
    const d = parseGromacsEdr(edrBytes(TERMS, [{ step: 0, time: 0, values: [-100, 50, 300] }]));
    expect(d.xName).toBe("Time");
  });

  it("keeps the later copy of frames a continued run wrote again", () => {
    const d = parseGromacsEdr(edrBytes(TERMS, [0, 50, 100, 150, 100, 150, 200].map((s, i) => ({ step: s, time: s * 0.002, values: [i, 50, 300] }))));
    expect(d.quantities[0].x).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(d.quantities[0].y).toEqual([0, 1, 4, 5, 6]);
    expect(d.notes).toEqual(["2 frames written before a restart were replaced by the continued run."]);
  });

  it("shows nan and inf as gaps and counts them", () => {
    const d = parseGromacsEdr(edrBytes(TERMS, [frame(0), { step: 50, time: 0.1, values: [NaN, Infinity, 300] }, frame(100)]));
    expect(d.quantities[0].y).toEqual([-100, NaN, -200]);
    expect(d.quantities[1].y).toEqual([50, NaN, 150]);
    expect(d.notes).toEqual(["2 values are not a number (nan or inf); they are shown as gaps."]);
  });

  it("reports a cut-off end, unreadable bytes and frames without terms", () => {
    const whole = edrBytes(TERMS, [frame(0), { step: 25, time: 0.05, values: [], blocks: [[{ type: INT, items: [1] }]] }, frame(50), frame(100)]);
    const cut = parseGromacsEdr(whole.subarray(0, whole.length - 5));
    expect(cut.quantities[0].x).toEqual([0, 0.1]);
    expect(cut.notes).toEqual([
      "1 energy frame at the end is cut off (the run stopped while writing it, or is still running) and was left out.",
      "1 frame holds only free-energy or restraint data and no energy terms; it is not shown.",
    ]);
    const names = edrBytes(TERMS, []).length;
    const more = edrBytes(TERMS, [frame(150)]).subarray(names);
    const junk = parseGromacsEdr(new Uint8Array([...whole, ...new Uint8Array(1234), ...more]));
    expect(junk.quantities[0].x).toEqual([0, 0.1, 0.2, 0.3]);
    expect(junk.notes[0]).toBe("1,234 bytes are not readable energy frames (damage, such as the hole a crash leaves) and were skipped; they follow frame 4.");
    const twice = parseGromacsEdr(new Uint8Array([...whole, ...new Uint8Array(1000), ...more, ...new Uint8Array(500)]));
    expect(twice.notes[0]).toBe("1,500 bytes in 2 stretches are not readable energy frames (damage, such as the hole a crash leaves) and were skipped; the first follows frame 4.");
  });

  it("says why a file without a usable frame gives nothing", () => {
    const names = edrBytes(TERMS, []);
    expect(() => parseGromacsEdr(names)).toThrow("it lists 3 energy terms but holds no frame yet");
    expect(() => parseGromacsEdr(edrBytes(TERMS, [frame(0)]).subarray(0, names.length + 20))).toThrow("the file ends inside its first energy frame");
    expect(() => parseGromacsEdr(new Uint8Array([...names, ...new Uint8Array(64)]))).toThrow("no readable energy frame in the 64 bytes after the list of terms");
    expect(() => parseGromacsEdr(edrBytes(TERMS, [{ step: 0, time: 0, values: [], blocks: [[{ type: INT, items: [1] }]] }]))).toThrow("its 1 frame holds no energy terms");
  });
});

describe("the sample energy file against gmx energy", () => {
  const sample = readFileSync(new URL("../../../public/samples/gmx_ener.edr", import.meta.url));
  // Written by `gmx energy -dp` from the same file (validation/gromacs_log/README.md).
  const legends: string[] = [];
  const rows: number[][] = [];
  for (const line of readFileSync(new URL("../__fixtures__/gromacs_ener_dp.xvg", import.meta.url), "utf8").split("\n")) {
    const legend = line.match(/^@\s*s\d+\s+legend\s+"(.*)"\s*$/);
    if (legend) legends.push(legend[1]);
    else if (line.trim() && !/^[#@]/.test(line)) rows.push(line.trim().split(/\s+/).map(Number));
  }

  it("has the same terms and frames", () => {
    const edr = readEdr(sample);
    expect(edr.terms.map((t) => t.name)).toEqual(legends);
    expect(edr.terms).toHaveLength(39);
    expect(edr.steps).toHaveLength(501);
    expect(rows).toHaveLength(501);
    expect(edr.steps[500]).toBe(25000);
    expect(edr).toMatchObject({ double: false, framesWithoutTerms: 0, blocks: 0, cutOffBytes: 0, skipped: [] });
  });

  it("has the same value in every frame of every term, to the twelve decimals gmx energy prints", () => {
    const edr = readEdr(sample);
    let compared = 0;
    const differ: string[] = [];
    edr.terms.forEach((term, t) => {
      rows.forEach((row, i) => {
        compared++;
        const ref = row[t + 1];
        if (Math.abs(edr.values[t][i] - ref) > 5.1e-13 + 2.3e-16 * Math.abs(ref)) differ.push(`${term.name} frame ${i}: ${edr.values[t][i]} vs ${ref}`);
      });
    });
    expect(differ).toEqual([]);
    expect(compared).toBe(39 * 501);
    rows.forEach((row, i) => expect(edr.times[i]).toBeCloseTo(row[0], 6));
  });

  it("is a dynamics run in ps with box, volume and density, in the file's units", () => {
    const d = parseGromacsEdr(sample);
    expect(d).toMatchObject({ engine: "GROMACS", xName: "Time", xUnit: "ps", notes: [] });
    expect(d.quantities).toHaveLength(39);
    const unit = Object.fromEntries(d.quantities.map((q) => [q.name, q.unit]));
    expect(unit).toMatchObject({ "Box X": "nm", Volume: "nm³", Density: "kg/m³", Temperature: "K", Pressure: "bar", "Pres. DC": "bar", "Potential energy": "kJ/mol", "Lamb-System": "" });
    expect(d.quantities[0].x[500]).toBe(50);
    // 392 water molecules of 18.015 g/mol: density (kg/m³) × volume (nm³) is their mass, 11,726.5 in these units.
    const density = d.quantities.find((q) => q.name === "Density")!;
    const volume = d.quantities.find((q) => q.name === "Volume")!;
    density.y.forEach((rho, i) => expect(rho * volume.y[i]).toBeCloseTo((392 * 18.0154 * 1e27) / 6.02214076e26, 1));
  });

  it("agrees with the run log of the same run, to the six digits the log prints", () => {
    const log = parseGromacsLog(readFileSync(new URL("../../../public/samples/gmx_md.log", import.meta.url), "utf8"));
    const edr = parseGromacsEdr(sample);
    let compared = 0;
    for (const q of log.quantities) {
      const e = edr.quantities.find((c) => c.name === q.name && c.unit === q.unit);
      expect(e, `${q.name} (${q.unit}) from the log is in the energy file under the same name`).toBeDefined();
      // The log prints the time with five decimals; the energy file holds the double.
      q.x.forEach((t, i) => expect(e!.x[i]).toBeCloseTo(t, 5));
      q.y.forEach((v, i) => {
        compared++;
        expect(Math.abs(v - e!.y[i])).toBeLessThanOrEqual(5.01e-6 * Math.abs(e!.y[i]) + 1e-12);
      });
    }
    expect(compared).toBe(log.quantities.length * 501);
    expect(log.quantities.length).toBeGreaterThanOrEqual(11);
  });
});
