import { canonicalName, columnsToQuantities, numbersIn, splitLabel, type Column, type Dataset } from "../dataset";
import { dimensionOf } from "../units";

const KJ = "kJ/mol";
/** mdrun prints names with "%15s" and values with "%15.5e", five to a line. */
const FIELD = 15;

// Terms in an "Energies (kJ/mol)" block that are not energies. A unit written in the name
// itself, as in "Pressure (bar)", is read from there.
const UNITS: Record<string, string> = {
  Temperature: "K",
  "Constr. rmsd": "",
};

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Text of a fixed-width line cut into 15-character fields, so "nan" and names with spaces keep their place. */
export function fixedFields(line: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < line.length; i += FIELD) {
    const cell = line.slice(i, i + FIELD).trim();
    if (cell || i + FIELD < line.length) out.push(cell);
  }
  return out;
}

/** "Pressure (bar)" → Pressure in bar; "LJ (SR)" stays an energy, because SR is not a unit. */
export function gromacsTerm(raw: string): { name: string; unit: string } {
  if (raw in UNITS) return { name: canonicalName(raw), unit: UNITS[raw] };
  const split = splitLabel(raw);
  if (split.unit && dimensionOf(split.unit)) return { name: canonicalName(split.name), unit: split.unit };
  return { name: canonicalName(raw), unit: KJ };
}

/** True for the log that `gmx mdrun` writes (md.log): a Step/Time header followed by an energies block. */
export function isGromacsLog(head: string): boolean {
  return /^[ \t]+Step[ \t]+Time(?:[ \t]+Lambda)?[ \t]*\r?\n[ \t]*\d+[ \t]+[-+\d.eE]+[^\n]*\r?\n[ \t]*\r?\n[ \t]+Energies \(/m.test(head);
}

/**
 * GROMACS run log (md.log). Every `nstlog` steps mdrun prints
 *
 *            Step           Time
 *            1000        2.00000
 *
 *    Energies (kJ/mol)
 *            Bond          Angle ...      (names, 15 characters each)
 *     8.61850e+03    1.35039e+04 ...      (values)
 *
 * Time is in ps, energies in kJ/mol, temperature in K, pressure in bar. The averages block at
 * the end has no Step/Time header and is not read. A minimisation log has no time: its x axis
 * is the step. When a run was continued from a checkpoint into the same log, the frames
 * written after that checkpoint and before the stop are replaced by the continued run.
 */
export function parseGromacsLog(text: string): Dataset {
  const frames: { step: number; time: number; values: Map<string, number> }[] = [];
  const order: string[] = [];
  let expectStep = false;
  let pending: { step: number; time: number } | null = null;
  let current: Map<string, number> | null = null;
  let names: string[] | null = null;
  let incomplete = 0;
  let badValues = 0;

  const close = () => {
    if (current && pending) {
      // A block cut off after a names line, or with no values at all, is not a frame.
      if (names || !current.size) incomplete++;
      else frames.push({ ...pending, values: current });
    }
    current = null;
    names = null;
    pending = null;
  };

  for (const line of text.split(/\r?\n/)) {
    if (current) {
      if (!line.trim()) {
        close();
      } else if (!names) {
        names = fixedFields(line);
      } else {
        const cells = fixedFields(line);
        names.forEach((raw, j) => {
          if (!raw) return;
          const cell = cells[j] ?? "";
          const v = cell === "" ? NaN : Number(cell);
          if (!Number.isFinite(v)) badValues++;
          if (!order.includes(raw)) order.push(raw);
          current!.set(raw, Number.isFinite(v) ? v : NaN);
        });
        names = null;
      }
      continue;
    }
    if (expectStep) {
      expectStep = false;
      const n = numbersIn(line);
      pending = n.length >= 2 ? { step: n[0], time: n[1] } : null;
      continue;
    }
    if (/^\s+Step\s+Time(?:\s+Lambda)?\s*$/.test(line)) {
      expectStep = true;
      pending = null;
    } else if (pending && /^\s+Energies \(/.test(line)) {
      // Messages such as "Writing checkpoint, step 25000" can come between the header and its energies.
      current = new Map();
    } else if (/A V E R A G E S/.test(line)) {
      // The averages block also starts with "Energies (kJ/mol)" but belongs to no frame.
      pending = null;
    }
  }
  close();

  // A run continued from a checkpoint repeats the steps after that checkpoint: keep the later copy.
  let replaced = 0;
  const kept: typeof frames = [];
  for (const f of frames) {
    if (kept.length && f.step <= kept[kept.length - 1].step && f.step > kept[0].step) {
      while (kept.length && kept[kept.length - 1].step >= f.step) {
        kept.pop();
        replaced++;
      }
    }
    kept.push(f);
  }

  const notes: string[] = [];
  if (incomplete) notes.push(`${incomplete} energy ${plural(incomplete, "block is", "blocks are")} cut off (the log ends or was interrupted there) and ${plural(incomplete, "was", "were")} left out.`);
  if (replaced) notes.push(`${replaced} ${plural(replaced, "frame", "frames")} written before a restart ${plural(replaced, "was", "were")} replaced by the continued run.`);
  if (badValues) notes.push(`${badValues} ${plural(badValues, "value is", "values are")} not a number (nan or inf); ${plural(badValues, "it is", "they are")} shown as ${plural(badValues, "a gap", "gaps")}.`);

  const minimisation = /^\s*integrator\s*=\s*(?:steep|cg|l-bfgs)\b/m.test(text.slice(0, 200_000));
  const x = kept.map((f) => (minimisation ? f.step : f.time));
  const columns: Column[] = order.map((raw) => {
    const { name, unit } = gromacsTerm(raw);
    return { name, unit, values: kept.map((f) => f.values.get(raw) ?? NaN) };
  });

  return {
    engine: "GROMACS",
    title: minimisation ? "GROMACS minimisation log" : "GROMACS run log",
    xName: minimisation ? "Step" : "Time",
    xUnit: minimisation ? "" : "ps",
    quantities: columnsToQuantities(x, columns),
    notes,
  };
}
