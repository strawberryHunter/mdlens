import type { Dataset, Quantity } from "./dataset";
import { isTimeAxis } from "./workspace";

export interface NamedDataset {
  name: string;
  dataset: Dataset;
}

/** One run: a file as it was read, or several files joined in time order. */
export interface JoinedRun extends NamedDataset {
  /** Names of the files the run was read from, in time order. */
  parts: string[];
  /** Where those files are in the list that was given, in the same order. */
  indexes: number[];
}

/** How one file continues another: `same state` when the frame they share holds the same values, `time` when only the clock says so. */
export type Continuation = "same state" | "time" | null;

/** Two values of one quantity count as the same state when they agree to this relative difference. */
const SAME = 1e-5;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** The x values every quantity of a file shares, when they are finite, increasing and at least two; otherwise null. */
export function frameAxis(d: Dataset): number[] | null {
  const x = d.quantities[0]?.x;
  if (!x || x.length < 2) return null;
  for (const q of d.quantities) {
    if (q.x !== x && (q.x.length !== x.length || q.x.some((v, i) => v !== x[i]))) return null;
    if (q.y.length !== x.length) return null;
  }
  for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i]) || (i > 0 && x[i] <= x[i - 1])) return null;
  return x;
}

/** The usual distance between frames: the median, so that a few missing frames do not change it. */
export function frameSpacing(x: number[]): number {
  const steps = x.slice(1).map((v, i) => v - x[i]).sort((a, b) => a - b);
  return steps[steps.length >> 1];
}

/** What two files must have in common to be pieces of one run: engine, time axis and the same quantities in the same order. */
const signature = (d: Dataset) => [d.engine, d.xName, d.xUnit, ...d.quantities.map((q) => `${q.name}\u0000${q.unit}\u0000${q.dy ? "dy" : ""}`)].join("\u0001");

interface Shape {
  signature: string;
  x: number[];
  spacing: number;
}
// Every file is compared with every other one: what a comparison needs is worked out once per file.
const shapes = new WeakMap<Dataset, Shape | null>();
function shapeOf(d: Dataset): Shape | null {
  let shape = shapes.get(d);
  if (shape === undefined) {
    const x = isTimeAxis(d) ? frameAxis(d) : null;
    shape = x ? { signature: signature(d), x, spacing: frameSpacing(x) } : null;
    shapes.set(d, shape);
  }
  return shape;
}

/** Index of the frame at time `t`, within a thousandth of the frame spacing, or -1. */
function frameAt(x: number[], t: number, spacing: number): number {
  for (let i = x.length - 1; i >= 0 && x[i] >= t - spacing; i--) if (Math.abs(x[i] - t) <= 1e-3 * spacing) return i;
  return -1;
}

const varies = (q: Quantity) => q.y.some((v) => Number.isFinite(v) && Math.abs(v - q.y[0]) > SAME * Math.max(Math.abs(v), Math.abs(q.y[0])));

/**
 * Whether file `b` continues the run in file `a`. Both must be time series of the same quantities
 * with the same frame spacing (within 1 %), and `b` must start after `a` starts, no later than
 * one and a half frames after `a` ends, and end after `a` ends.
 *
 * A continued run usually writes the frame it starts from again. When `a` has a frame at the
 * time `b` starts and at least a third (and at least three, or all if fewer) of the quantities
 * that change over time agree there to a relative 1e-5, the two frames are the same state.
 * In 648 real GROMACS continuations such frames agreed to 3e-7 (median) in potential energy,
 * while consecutive frames of one file differ by about 1e-3; pressure and virial are recomputed
 * at a restart and do not agree.
 *
 * Without that evidence only the clock is left: `time`. A run restarted after its job was killed
 * starts from the last checkpoint, before the end of the earlier file, and its first frame comes
 * up to one frame spacing later, when the two trajectories have already drifted apart: in 8 such
 * real restarts the second file started 71 to 235 frames before the end of the first and at
 * most 5 of 46 quantities agreed. So a file that starts in the middle of another one counts as
 * a continuation by time; `joinRuns` joins it only when no other file competes.
 */
export function continuation(a: Dataset, b: Dataset): Continuation {
  const sa = shapeOf(a);
  const sb = shapeOf(b);
  if (!sa || !sb || sa.signature !== sb.signature) return null;
  const { x: xa, spacing } = sa;
  const xb = sb.x;
  if (Math.abs(sb.spacing - spacing) > 0.01 * spacing) return null;
  const endA = xa[xa.length - 1];
  if (!(xb[0] > xa[0] && xb[0] <= endA + 1.5 * spacing && xb[xb.length - 1] > endA)) return null;

  const i = frameAt(xa, xb[0], spacing);
  if (i < 0) return "time";
  let changing = 0;
  let agree = 0;
  a.quantities.forEach((qa, k) => {
    const qb = b.quantities[k];
    const va = qa.y[i];
    const vb = qb.y[0];
    if (!Number.isFinite(va) || !Number.isFinite(vb) || !varies(qb)) return;
    changing++;
    if (Math.abs(va - vb) <= SAME * Math.max(Math.abs(va), Math.abs(vb))) agree++;
  });
  return changing > 0 && agree >= Math.min(changing, Math.max(3, Math.ceil(changing / 3))) ? "same state" : "time";
}

/**
 * A name for a run read from several files: what their names share, without a trailing number,
 * separator or "part". "step5_1.edr" … "step5_10.part0010.edr" give "step5". When the names
 * share nothing, the first name and how many more.
 */
export function runName(names: string[]): string {
  const labels = names.map((n) => n.replace(/\.[A-Za-z0-9]{1,6}$/, ""));
  let shared = labels[0] ?? "";
  for (const label of labels) {
    let n = 0;
    while (n < shared.length && n < label.length && shared[n] === label[n]) n++;
    shared = shared.slice(0, n);
  }
  shared = shared.replace(/\d+$/, "").replace(/[._\-\s]+$/, "").replace(/[._\-\s]*part$/i, "");
  return shared.length >= 2 ? shared : `${labels[0]} + ${names.length - 1} more`;
}

/**
 * Joins the files of one run, given in time order, into one dataset, by the rule `gmx eneconv`
 * applies (GROMACS 2024.5 source; its help text says otherwise): frames of a file that lie more
 * than half a frame spacing after the start of the next file are left out, and frames of the
 * next file at or before the last frame kept so far are skipped. So the frame a continued run
 * starts on, which both files hold, comes from the earlier file, where it was computed in the
 * running simulation; a restart recomputes pressure and virial for it.
 *
 * The first note says which files were joined and how the frame two files share was handled:
 * that is a description, not a warning. Frames replaced after a restart from an earlier
 * checkpoint get a note of their own, and each file's own notes follow under its name.
 */
export function joinDatasets(parts: NamedDataset[]): Dataset {
  const first = parts[0].dataset;
  const x: number[] = [];
  const ys: number[][] = first.quantities.map(() => []);
  const dys: (number[] | undefined)[] = first.quantities.map((q) => (q.dy ? [] : undefined));
  /** Frames a file starts with that the file before it already holds. */
  let shared = 0;
  /** Frames of a file that lie after the start of the next one. */
  let overlapped = 0;
  for (const { dataset } of parts) {
    const xb = dataset.quantities[0].x;
    const spacing = frameSpacing(xb);
    let keep = x.length;
    while (keep > 0 && x[keep - 1] > xb[0] + 0.5 * spacing) keep--;
    overlapped += x.length - keep;
    x.length = keep;
    let from = 0;
    while (keep > 0 && from < xb.length && xb[from] <= x[keep - 1] + 1e-3 * spacing) from++;
    shared += from;
    for (let i = from; i < xb.length; i++) x.push(xb[i]);
    dataset.quantities.forEach((q, k) => {
      ys[k].length = keep;
      for (let i = from; i < q.y.length; i++) ys[k].push(q.y[i]);
      const dy = dys[k];
      if (dy && q.dy) {
        dy.length = keep;
        for (let i = from; i < q.dy.length; i++) dy.push(q.dy[i]);
      }
    });
  }
  const names = parts.map((p) => p.name);
  const listed = names.length <= 3 ? names.join(" → ") : `${names[0]} → … → ${names[names.length - 1]}`;
  const notes = [
    `${names.length} files of one run are joined in time order: ${listed}.` +
      (shared ? ` ${shared} ${plural(shared, "frame that a file and its continuation both hold is", "frames that a file and its continuation both hold are")} kept once, from the earlier file.` : ""),
    ...(overlapped ? [`${overlapped} ${plural(overlapped, "frame", "frames")} written after the time the next file restarts from ${plural(overlapped, "was", "were")} replaced by that file's.`] : []),
    ...parts.flatMap((p) => p.dataset.notes.map((note) => `${p.name}: ${note}`)),
  ];
  return {
    ...first,
    quantities: first.quantities.map((q, k) => ({ name: q.name, unit: q.unit, x, y: ys[k], ...(dys[k] ? { dy: dys[k] } : {}) })),
    notes,
  };
}

/**
 * Finds the files that are consecutive pieces of one run and joins them. A file is joined to
 * the one file that continues it, and only when it is that file's one predecessor: with several
 * candidates (replicas added together) the one that starts from the same state wins, and when
 * that does not single one out, nothing is joined. Files that are not joined come back unchanged.
 * Runs come in the order in which their first file (in the list, not in time) was given.
 */
export function joinRuns(files: NamedDataset[]): JoinedRun[] {
  const n = files.length;
  const score = (c: Continuation) => (c === "same state" ? 2 : c === "time" ? 1 : 0);
  const link: number[][] = files.map((a, i) => files.map((b, j) => (i === j ? 0 : score(continuation(a.dataset, b.dataset)))));
  /** The one index with the highest non-zero score, or -1 when there is none or a tie. */
  const only = (scores: number[]) => {
    const best = Math.max(...scores);
    return best > 0 && scores.filter((s) => s === best).length === 1 ? scores.indexOf(best) : -1;
  };
  const next = files.map((_, i) => only(link[i]));
  const previous = files.map((_, j) => only(link.map((row) => row[j])));
  const follows = (i: number) => (next[i] >= 0 && previous[next[i]] === i ? next[i] : -1);
  const hasPredecessor = files.map((_, j) => previous[j] >= 0 && next[previous[j]] === j);

  const chainOf = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (hasPredecessor[i]) continue;
    const chain = [i];
    for (let j = follows(i); j >= 0; j = follows(j)) chain.push(j);
    for (const k of chain) chainOf.set(k, chain);
  }
  const done = new Set<number[]>();
  const runs: JoinedRun[] = [];
  for (let i = 0; i < n; i++) {
    const chain = chainOf.get(i) ?? [i];
    if (done.has(chain)) continue;
    done.add(chain);
    const parts = chain.map((k) => files[k]);
    const names = parts.map((p) => p.name);
    if (parts.length === 1) runs.push({ name: names[0], dataset: parts[0].dataset, parts: names, indexes: chain });
    else runs.push({ name: runName(names), dataset: joinDatasets(parts), parts: names, indexes: chain });
  }
  return runs;
}
