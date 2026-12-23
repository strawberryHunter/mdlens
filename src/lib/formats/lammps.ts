import { columnsToQuantities, joinSegments, type Column, type Dataset } from "../dataset";

interface UnitSystem {
  time: string;
  energy: string;
  pressure: string;
  length: string;
  density: string;
  temperature: string;
  /** Default timestep, in `time` units. */
  dt: number;
}

// https://docs.lammps.org/units.html
const SYSTEMS: Record<string, UnitSystem> = {
  real: { time: "fs", energy: "kcal/mol", pressure: "atm", length: "Å", density: "g/cm³", temperature: "K", dt: 1 },
  metal: { time: "ps", energy: "eV", pressure: "bar", length: "Å", density: "g/cm³", temperature: "K", dt: 0.001 },
  si: { time: "s", energy: "J", pressure: "Pa", length: "m", density: "kg/m³", temperature: "K", dt: 1e-8 },
  cgs: { time: "s", energy: "erg", pressure: "dyne/cm²", length: "cm", density: "g/cm³", temperature: "K", dt: 1e-8 },
  electron: { time: "fs", energy: "Hartree", pressure: "Pa", length: "Bohr", density: "", temperature: "K", dt: 0.001 },
  micro: { time: "\u00b5s", energy: "pg·\u00b5m²/\u00b5s²", pressure: "pg/(\u00b5m·\u00b5s²)", length: "\u00b5m", density: "pg/\u00b5m³", temperature: "K", dt: 2 },
  nano: { time: "ns", energy: "ag·nm²/ns²", pressure: "ag/(nm·ns²)", length: "nm", density: "ag/nm³", temperature: "K", dt: 0.00045 },
  lj: { time: "τ", energy: "", pressure: "", length: "", density: "", temperature: "", dt: 0.005 },
};

const cube = (length: string) => (length ? `${length}³` : "");

function quantityFor(key: string, u: UnitSystem): [string, string] {
  const energy: Record<string, string> = {
    PotEng: "Potential energy",
    KinEng: "Kinetic energy",
    TotEng: "Total energy",
    Enthalpy: "Enthalpy",
    Econserve: "Conserved energy",
    Ecouple: "Coupling energy",
    E_pair: "Pair energy",
    E_mol: "Molecular energy",
    E_bond: "Bond",
    E_angle: "Angle",
    E_dihed: "Dihedral",
    E_impro: "Improper",
    E_vdwl: "van der Waals",
    E_coul: "Coulomb",
    E_long: "Long-range Coulomb",
    E_tail: "Tail correction",
  };
  if (key in energy) return [energy[key], u.energy];
  if (key === "Temp") return ["Temperature", u.temperature];
  if (key === "Press") return ["Pressure", u.pressure];
  if (/^P[xyz]{2}$/.test(key)) return [`Pressure ${key.slice(1)}`, u.pressure];
  if (key === "Volume") return ["Volume", cube(u.length)];
  if (key === "Density") return ["Density", u.density];
  if (/^L[xyz]$/.test(key)) return [`Box ${key[1].toUpperCase()}`, u.length];
  if (/^[xyz](lo|hi)$/.test(key)) return [key, u.length];
  if (key === "CPU") return ["CPU time", "s"];
  return [key, ""];
}

const NOT_QUANTITIES = new Set(["Step", "Time", "Elapsed", "Elaplong"]);

function readRow(line: string, width: number): number[] | null {
  const cells = line.trim().split(/\s+/);
  if (cells.length !== width) return null;
  const values = cells.map((c) => (/^[-+]?(nan|inf)$/i.test(c) ? NaN : Number(c)));
  return values.some((v, i) => Number.isNaN(v) && !/nan|inf/i.test(cells[i])) ? null : values;
}

/** Column names of one-line thermo output: a step or time column, and no number among them. */
function isHeader(cells: string[]): boolean {
  return cells.length >= 2 && (cells.includes("Step") || cells.includes("Time")) && cells.every((c) => Number.isNaN(Number(c)));
}

// thermo_style multi: "------------ Step      50 ----- CPU =     6.946771 (sec) -------------"
const MULTI = /^-{2,}\s*Step\s+(\d+)\s+-{2,}\s*CPU\s*=\s*(\S+)\s*\(sec\)\s*-{2,}$/;
const PAIR = /(\S+)\s*=\s*(\S+)/g;
// thermo_style yaml: "keywords: [Step, Temp, ]", "data:", "  - [0, 1.44, ]" … "..."
const YAML_KEYS = /^keywords:\s*\[(.*)\]$/;
const YAML_ROW = /^-\s*\[(.*)\]$/;
// A run ends with "Loop time of …"; an error, or the banner of a new LAMMPS start, cuts it short.
const ENDS_RUN = /^(Loop time of|ERROR|LAMMPS \()/;

type Style = "line" | "multi" | "yaml";

/** The thermo output that starts at line `i`, if one does. */
function blockAt(lines: string[], i: number): { style: Style; header: string[] } | null {
  const line = lines[i].trim();
  if (MULTI.test(line)) return { style: "multi", header: [] };
  const yaml = line.match(YAML_KEYS);
  if (yaml) {
    const header = yaml[1]
      .split(",")
      .map((k) => k.trim().replace(/^(['"])(.*)\1$/, "$2"))
      .filter(Boolean);
    return header.length ? { style: "yaml", header } : null;
  }
  const cells = line.split(/\s+/);
  if (!isHeader(cells)) return null;
  // The names are followed by a row of as many numbers; warnings can come in between.
  for (let j = i + 1; j < lines.length; j++) {
    if (!lines[j].trim() || /^\s*WARNING/.test(lines[j])) continue;
    return readRow(lines[j], cells.length) ? { style: "line", header: cells } : null;
  }
  return null;
}

interface Read {
  header: string[];
  rows: number[][];
  /** Index of the line that ended the output. */
  next: number;
  warnings: number;
  /** Lines between the rows that are neither thermo output nor warnings (SHAKE stats, fix print …). */
  other: number;
  example: string;
}

/** Reads the thermo output of one run. Other output between its rows is stepped over, as LAMMPS' own log reader does. */
function readBlock(lines: string[], start: number, found: { style: Style; header: string[] }): Read {
  const rows: number[][] = [];
  const frames: Map<string, number>[] = [];
  let warnings = 0;
  let other = 0;
  let example = "";
  let j = found.style === "multi" ? start : start + 1;
  for (; j < lines.length; j++) {
    const line = lines[j].trim();
    if (!line) continue;
    if (found.style === "line") {
      const row = readRow(line, found.header.length);
      if (row) {
        rows.push(row);
        continue;
      }
    } else if (found.style === "yaml") {
      if (line === "data:") continue;
      if (line === "...") {
        j++;
        break;
      }
      const cells = line.match(YAML_ROW)?.[1].split(",").map((c) => c.trim()).filter(Boolean);
      const row = cells && readRow(cells.join(" "), found.header.length);
      if (row) {
        rows.push(row);
        continue;
      }
    } else {
      const frame = line.match(MULTI);
      if (frame) {
        frames.push(new Map([["Step", Number(frame[1])], ["CPU", Number(frame[2])]]));
        continue;
      }
      const pairs = [...line.matchAll(PAIR)].map(([, key, value]) => [key, readRow(value, 1)?.[0]] as const);
      if (pairs.length && !line.replace(PAIR, "").trim() && pairs.every(([, value]) => value !== undefined)) {
        for (const [key, value] of pairs) frames[frames.length - 1].set(key, value!);
        continue;
      }
    }
    if (ENDS_RUN.test(line) || blockAt(lines, j)) break;
    if (/^WARNING/.test(line)) warnings++;
    else {
      other++;
      example ||= line;
    }
  }
  if (found.style !== "multi") return { header: found.header, rows, next: j, warnings, other, example };
  const header: string[] = [];
  for (const frame of frames) for (const key of frame.keys()) if (!header.includes(key)) header.push(key);
  // A frame with nothing but its step line is the cut-off end of a log.
  for (const frame of frames) if (frame.size > 2) rows.push(header.map((key) => frame.get(key) ?? NaN));
  return { header, rows, next: j, warnings, other, example };
}

/** log.lammps: thermo output in the one-line, multi-line and yaml styles; several runs are merged. */
export function parseLammpsLog(text: string): Dataset {
  const lines = text.split(/\r?\n/);
  let style = "lj";
  let dt: number | null = null;
  // `dt` is the timestep in force when the run started, null when none was set.
  const blocks: { header: string[]; rows: number[][]; dt: number | null; style: string }[] = [];
  const notes: string[] = [];
  let warnings = 0;
  let other = 0;
  let example = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^units\s+(\w+)/))) {
      style = m[1];
      continue;
    }
    if ((m = line.match(/^timestep\s+([\d.eE+-]+)/))) {
      dt = Number(m[1]);
      continue;
    }

    const found = blockAt(lines, i);
    if (!found) continue;
    const read = readBlock(lines, i, found);
    if (!read.rows.length) continue;
    blocks.push({ header: read.header, rows: read.rows, dt, style });
    warnings += read.warnings;
    other += read.other;
    example ||= read.example;
    const j = read.next;
    // A run normally ends with "Loop time of …"; anything else means it stopped early.
    if (lines.slice(j).every((l) => !l.trim())) {
      notes.push(`The log ends inside run ${blocks.length} (still running, or truncated).`);
    } else if (!/^\s*Loop time of/.test(lines[j])) {
      notes.push(`Run ${blocks.length} stopped before finishing: "${lines[j].trim().slice(0, 80)}"`);
    }
    i = j - 1;
  }

  const u = SYSTEMS[style] ?? SYSTEMS.lj;
  const styles = [...new Set(blocks.map((b) => b.style))];
  if (styles.length > 1) notes.push(`The log holds runs in more than one units style (${styles.join(", ")}); all are labelled in ${style} units.`);
  if (!SYSTEMS[style]) notes.push(`Units style "${style}" is not supported; values are shown without units.`);
  if (warnings) notes.push(`${warnings} WARNING line${warnings === 1 ? "" : "s"} inside thermo output ${warnings === 1 ? "was" : "were"} skipped.`);
  if (other) {
    notes.push(`${other} line${other === 1 ? "" : "s"} of other output between thermo rows ${other === 1 ? "was" : "were"} skipped (the first: "${example.slice(0, 60)}").`);
  }

  // Merge runs. LAMMPS repeats the last step of a run as the first step of the next.
  const keys: string[] = [];
  const records: Map<string, number>[] = [];
  const blockOf: number[] = [];
  let lastStep: number | undefined;
  blocks.forEach(({ header, rows }, b) => {
    for (const h of header) if (!keys.includes(h)) keys.push(h);
    const stepIndex = header.indexOf("Step");
    rows.forEach((row, r) => {
      if (r === 0 && stepIndex >= 0 && row[stepIndex] === lastStep) return;
      records.push(new Map(header.map((h, k) => [h, row[k]])));
      blockOf.push(b);
    });
    if (stepIndex >= 0) lastStep = rows[rows.length - 1][stepIndex];
  });

  let x: number[];
  let xName = "Time";
  if (keys.includes("Time")) {
    x = records.map((r) => r.get("Time") ?? NaN);
  } else if (keys.includes("Step")) {
    if (blocks.some((b) => b.dt === null)) notes.push(`timestep not found; assumed the ${style} default of ${u.dt} ${u.time}.`);
    const dts = blocks.map((b) => b.dt ?? u.dt);
    if (dts.every((d) => d === dts[0])) {
      x = records.map((r) => (r.get("Step") ?? NaN) * dts[0]);
    } else {
      // LAMMPS keeps its clock when the timestep changes: a run goes on from the time the run
      // before it ended at, in steps of its own timestep.
      x = [];
      let current = -1;
      let firstStep = NaN;
      let base = 0;
      let last = 0;
      records.forEach((r, k) => {
        const b = blockOf[k];
        if (b !== current) {
          firstStep = blocks[b].rows[0][blocks[b].header.indexOf("Step")];
          base = current < 0 ? firstStep * dts[b] : last;
          current = b;
        }
        const t = base + ((r.get("Step") ?? NaN) - firstStep) * dts[b];
        if (Number.isFinite(t)) last = t;
        x.push(t);
      });
      notes.push(`The timestep changes between runs (${[...new Set(dts)].join(", ")} ${u.time}); the time of each run is counted on from the end of the run before it.`);
    }
  } else {
    x = records.map((_, i) => i);
    xName = "Frame";
  }
  if (joinSegments(x) > 1) notes.push("The step counter was reset between runs; runs are joined end to end.");

  const columns: Column[] = keys
    .filter((k) => !NOT_QUANTITIES.has(k))
    .map((k) => {
      const [name, unit] = quantityFor(k, u);
      return { name, unit, values: records.map((r) => r.get(k) ?? NaN) };
    });

  return {
    engine: "LAMMPS",
    title: `LAMMPS thermo (${style} units)`,
    xName,
    xUnit: xName === "Time" ? u.time : "",
    quantities: columnsToQuantities(x, columns),
    notes,
  };
}
