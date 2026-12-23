// Helpers of `npm run compare-engines`: they line up the columns MDLens read from a file with
// the columns another reader read from it (validation/engines/reference.py).

/** A value as reference.py writes it: JSON has no NaN or infinity. */
export type Cell = number | "nan" | "inf" | "-inf";
export type RefColumn = [name: string, values: Cell[]];
export interface Column {
  name: string;
  values: number[];
}

export function refValue(cell: Cell): number {
  if (typeof cell === "number") return cell;
  return cell === "nan" ? NaN : cell === "inf" ? Infinity : -Infinity;
}

/** Equal, or missing on both sides: MDLens shows NaN, infinity and overflowed fields as gaps. */
export function sameValue(mine: number, ref: number): boolean {
  return mine === ref || (!Number.isFinite(mine) && !Number.isFinite(ref));
}

/** Number of positions at which two series differ; a missing position counts as different. */
export function countDifferent(mine: number[], ref: number[]): number {
  const shared = Math.min(mine.length, ref.length);
  let different = Math.max(mine.length, ref.length) - shared;
  for (let i = 0; i < shared; i++) if (!sameValue(mine[i], ref[i])) different++;
  return different;
}

export interface Pairing {
  name: string;
  /** Reference column the quantity was lined up with, null when none was left. */
  ref: string | null;
  values: number;
  different: number;
}

/**
 * Whether a reference column holds the same values. AmberTools' reader appends a term only for
 * the frames that print it, so its column can be shorter than the run: it is then the same when
 * it equals the values MDLens has, in order, with the gaps left out.
 */
export function sameSeries(mine: number[], ref: number[]): boolean {
  if (countDifferent(mine, ref) === 0) return true;
  return ref.length < mine.length && countDifferent(mine.filter(Number.isFinite), ref) === 0;
}

/**
 * Lines up every quantity with a reference column. A column with the same values is taken
 * first, searching onwards from the previous match because both readers keep the order of the
 * file; a quantity without one gets the unused column that differs in the fewest values.
 */
export function compareColumns(quantities: Column[], reference: Column[]): { pairs: Pairing[]; unshown: string[] } {
  const used = new Set<number>();
  const picks: (number | undefined)[] = [];
  let next = 0;
  for (const q of quantities) {
    const order = reference.map((_, i) => (next + i) % reference.length).filter((i) => !used.has(i));
    const pick = order.find((i) => sameSeries(q.values, reference[i].values));
    picks.push(pick);
    if (pick !== undefined) {
      used.add(pick);
      next = pick + 1;
    }
  }
  const pairs = quantities.map((q, k): Pairing => {
    if (picks[k] !== undefined) return { name: q.name, ref: reference[picks[k]!].name, values: q.values.length, different: 0 };
    let nearest: number | undefined;
    let fewest = Infinity;
    reference.forEach((c, i) => {
      if (used.has(i)) return;
      const different = countDifferent(q.values, c.values);
      if (different < fewest) [fewest, nearest] = [different, i];
    });
    if (nearest === undefined) return { name: q.name, ref: null, values: q.values.length, different: q.values.length };
    used.add(nearest);
    return { name: q.name, ref: reference[nearest].name, values: q.values.length, different: fewest };
  });
  return { pairs, unshown: reference.filter((_, i) => !used.has(i)).map((c) => c.name) };
}

/**
 * The runs of a LAMMPS log as one table, the way MDLens shows them: columns in the order they
 * first appear, and the first row of a run left out when it repeats the last step of the run
 * before it (LAMMPS prints that step twice). `run` is the run each row came from, `first` the
 * first step each run printed.
 */
export function mergeLammpsRuns(runs: RefColumn[][]): { columns: Column[]; run: number[]; first: number[] } {
  const columns: Column[] = [];
  const run: number[] = [];
  const first: number[] = [];
  let lastStep: number | undefined;
  runs.forEach((columnsOfRun, r) => {
    const step = columnsOfRun.find(([name]) => name === "Step");
    const rows = step ? step[1].length : Math.min(...columnsOfRun.map(([, values]) => values.length));
    if (!rows || !Number.isFinite(rows)) return;
    const skipFirst = step !== undefined && refValue(step[1][0]) === lastStep;
    first[r] = step ? refValue(step[1][0]) : NaN;
    for (const [name] of columnsOfRun) {
      if (!columns.some((c) => c.name === name)) columns.push({ name, values: new Array<number>(run.length).fill(NaN) });
    }
    for (let i = skipFirst ? 1 : 0; i < rows; i++) {
      for (const c of columns) {
        // LAMMPS' reader keeps one list per name, so a keyword printed k times holds k values a row.
        const cells = columnsOfRun.find(([name]) => name === c.name)?.[1];
        const cell = cells?.[i * Math.max(1, Math.round(cells.length / rows))];
        c.values.push(cell === undefined ? NaN : refValue(cell));
      }
      run.push(r);
    }
    if (step) lastStep = refValue(step[1][step[1].length - 1]);
  });
  return { columns, run, first };
}

/**
 * The time of every row of a merged LAMMPS log that has no Time column, by LAMMPS' own rule:
 * step × timestep while the timestep stays the same, and when it changes each run goes on from
 * the time at which the run before it ended. `timesteps` and `first` (the first step a run
 * printed) are indexed by run.
 */
export function lammpsTime(steps: number[], run: number[], timesteps: number[], first: number[]): number[] {
  const used = [...new Set(run)].map((r) => timesteps[r]);
  if (used.every((dt) => dt === used[0])) return steps.map((s) => s * used[0]);
  const time: number[] = [];
  let current = -1;
  let base = 0;
  steps.forEach((step, k) => {
    const r = run[k];
    if (r !== current) {
      base = current < 0 ? first[r] * timesteps[r] : time[k - 1];
      current = r;
    }
    time.push(base + (step - first[r]) * timesteps[r]);
  });
  return time;
}
