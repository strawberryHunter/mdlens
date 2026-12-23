import { columnsToQuantities, joinSegments, type Column, type Dataset } from "../dataset";

const KCAL = "kcal/mol";

const NAMES: Record<string, [string, string]> = {
  "TEMP(K)": ["Temperature", "K"],
  PRESS: ["Pressure", "bar"],
  Etot: ["Total energy", KCAL],
  EKtot: ["Kinetic energy", KCAL],
  EPtot: ["Potential energy", KCAL],
  BOND: ["Bond", KCAL],
  ANGLE: ["Angle", KCAL],
  DIHED: ["Dihedral", KCAL],
  // Terms of a CHARMM force field run in AMBER.
  UB: ["Urey–Bradley", KCAL],
  IMP: ["Improper", KCAL],
  "1-4 NB": ["1-4 van der Waals", KCAL],
  "1-4 EEL": ["1-4 electrostatic", KCAL],
  VDWAALS: ["van der Waals", KCAL],
  EELEC: ["Electrostatic", KCAL],
  EHBOND: ["H-bond", KCAL],
  RESTRAINT: ["Restraint", KCAL],
  "EAMBER (non-restraint)": ["Energy (non-restraint)", KCAL],
  EKCMT: ["Kinetic energy (COM)", KCAL],
  VIRIAL: ["Virial", KCAL],
  VOLUME: ["Volume", "Å³"],
  Density: ["Density", "g/cm³"],
  // Thermodynamic integration: dV/dλ, the integrand of the free-energy estimate.
  "DV/DL": ["dV/dλ", KCAL],
};

const PAIR = /([A-Za-z0-9][A-Za-z0-9()/_ -]*?)\s*=\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|\*+|NaN)/g;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * AMBER mdout (sander/pmemd MD). Each frame is a block of `KEY = value` pairs starting at
 * `NSTEP =`. The averages and fluctuations blocks at the end are skipped. In TI runs every
 * step is printed once per TI region; region 1 is read.
 */
export function parseAmberMdout(text: string): Dataset {
  const frames: Map<string, number>[] = [];
  const order: string[] = [];
  let current: Map<string, number> | null = null;
  let skipNext = false;
  let region = 1;
  let otherRegionFrames = 0;
  let overflows = 0;
  let nans = 0;

  for (const line of text.split(/\r?\n/)) {
    if (/A V E R A G E S|F L U C T U A T I O N S/.test(line)) {
      skipNext = true;
      current = null;
      continue;
    }
    const regionMark = line.match(/^\|\s*TI region\s+(\d+)\s*$/);
    if (regionMark) {
      region = Number(regionMark[1]);
      continue;
    }
    if (/^\s*-{20,}\s*$/.test(line)) {
      current = null;
      continue;
    }
    if (/\bNSTEP\s*=/.test(line) && /TIME\(PS\)/.test(line)) {
      if (skipNext) {
        skipNext = false;
        current = null;
        continue;
      }
      if (region !== 1) {
        otherRegionFrames++;
        current = null;
        continue;
      }
      current = new Map();
      frames.push(current);
    }
    if (!current) continue;
    for (const [, key, value] of line.matchAll(PAIR)) {
      const k = key.trim();
      // Fortran prints ***** when a value does not fit its field.
      const overflow = /^\*+$/.test(value);
      if (overflow) overflows++;
      if (value === "NaN") nans++;
      current.set(k, overflow ? NaN : Number(value));
      if (!order.includes(k)) order.push(k);
    }
  }

  const x = frames.map((f) => f.get("TIME(PS)") ?? NaN);
  const columns: Column[] = order
    .filter((k) => k !== "NSTEP" && k !== "TIME(PS)")
    .map((k) => {
      const [name, unit] = NAMES[k] ?? [k, KCAL];
      return { name, unit, values: frames.map((f) => f.get(k) ?? NaN) };
    });

  const notes: string[] = [];
  if (otherRegionFrames) {
    notes.push(`TI output: region 1 is shown; ${otherRegionFrames} ${plural(otherRegionFrames, "frame", "frames")} from other TI regions ${plural(otherRegionFrames, "was", "were")} skipped.`);
  }
  if (overflows) {
    notes.push(`${overflows} ${plural(overflows, "value", "values")} printed as ***** (field overflow) ${plural(overflows, "is", "are")} shown as missing.`);
  }
  if (nans) notes.push(`${nans} ${plural(nans, "value is", "values are")} NaN.`);

  return {
    engine: "AMBER",
    title: "AMBER mdout",
    xName: "Time",
    xUnit: "ps",
    quantities: columnsToQuantities(x, columns),
    notes,
  };
}

// Names that differ in the output of a minimisation.
const MIN_NAMES: Record<string, [string, string]> = {
  ENERGY: ["Potential energy", KCAL],
  RMS: ["RMS gradient", "kcal/mol/Å"],
  GMAX: ["Largest gradient", "kcal/mol/Å"],
  EEL: ["Electrostatic", KCAL],
  HBOND: ["H-bond", KCAL],
  "1-4 VDW": ["1-4 van der Waals", KCAL],
  EAMBER: ["Energy (non-restraint)", KCAL],
};

export const AMBER_MIN_HEADER = /^\s*NSTEP\s+ENERGY\s+RMS\s+GMAX\s+NAME\s+NUMBER\s*$/m;
const STARTS_WITH_PAIR = /^\s*[A-Za-z0-9][A-Za-z0-9()/_ -]*?\s*=/;

/**
 * AMBER mdout of a minimisation (imin = 1). Every printed step is a line of names
 * (NSTEP ENERGY RMS GMAX NAME NUMBER) with the values below it and then the energy terms as
 * `KEY = value` pairs. The x axis is the step. The atom with the largest gradient (NAME, NUMBER)
 * is not a series and is left out, and so is the FINAL RESULTS block, which repeats the last step.
 */
export function parseAmberMin(text: string): Dataset {
  const lines = text.split(/\r?\n/);
  const frames: Map<string, number>[] = [];
  const order: string[] = [];
  let current: Map<string, number> | null = null;
  let final = false;
  let pairsSeen = false;
  let overflows = 0;
  const set = (key: string, value: string) => {
    const overflow = /^\*+$/.test(value);
    if (overflow) overflows++;
    current!.set(key, overflow ? NaN : Number(value));
    if (!order.includes(key)) order.push(key);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/FINAL RESULTS/.test(line)) {
      final = true;
      current = null;
      continue;
    }
    if (AMBER_MIN_HEADER.test(line)) {
      const cells = (lines[++i] ?? "").trim().split(/\s+/);
      current = null;
      if (final || cells.length < 4) continue;
      current = new Map();
      frames.push(current);
      pairsSeen = false;
      ["NSTEP", "ENERGY", "RMS", "GMAX"].forEach((key, j) => set(key, cells[j]));
      continue;
    }
    if (!current || (!line.trim() && !pairsSeen)) continue;
    // The terms end at the first line that does not begin with one ("NMR restraints: Bond = …").
    if (!STARTS_WITH_PAIR.test(line)) {
      current = null;
      continue;
    }
    pairsSeen = true;
    for (const [, key, value] of line.matchAll(PAIR)) set(key.trim(), value);
  }

  const x = frames.map((f) => f.get("NSTEP") ?? NaN);
  const columns: Column[] = order
    .filter((k) => k !== "NSTEP")
    .map((k) => {
      const [name, unit] = MIN_NAMES[k] ?? NAMES[k] ?? [k, KCAL];
      return { name, unit, values: frames.map((f) => f.get(k) ?? NaN) };
    });
  const notes: string[] = [];
  const runs = joinSegments(x);
  if (runs > 1) notes.push(`${runs} minimisations found; they are joined end to end.`);
  if (overflows) {
    notes.push(`${overflows} ${plural(overflows, "value", "values")} printed as ***** (field overflow) ${plural(overflows, "is", "are")} shown as missing.`);
  }

  return {
    engine: "AMBER",
    title: "AMBER minimisation",
    xName: "Step",
    xUnit: "",
    quantities: columnsToQuantities(x, columns),
    notes,
  };
}
