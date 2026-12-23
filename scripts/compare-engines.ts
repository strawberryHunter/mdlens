// Compares what MDLens reads from MD output files with what another reader read from the same
// files: the engine's own Python reader where there is one (AmberTools, LAMMPS, PLUMED), pandas
// for OpenMM, and a separate small reader for NAMD and CHARMM.
// Usage:
//   python validation/engines/reference.py <engine> list.txt refdir
//   npm run compare-engines -- <engine> list.txt refdir
// list.txt holds one path per line. Set ALL=1 to list every file with a difference.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { joinSegments } from "../src/lib/dataset";
import { parseFile } from "../src/lib/formats/detect";
import { compareColumns, countDifferent, lammpsTime, mergeLammpsRuns, refValue, type Column, type RefColumn } from "./compareColumns";

interface Reference {
  error?: string;
  columns?: RefColumn[];
  runs?: RefColumn[][];
  x?: string;
  info?: { tiRegions?: number; timesteps?: number[]; minimisation?: boolean };
}

const [engine, listPath, refDir] = process.argv.slice(2);
if (!engine || !listPath || !refDir) {
  console.error("Usage: npm run compare-engines -- <engine> list.txt refdir");
  process.exit(2);
}
const paths = readFileSync(listPath, "utf8").split(/\r?\n/).filter((l) => l.trim());

const tally = (map: Map<string, number>, key: string, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
const top = (map: Map<string, number>, limit = 60) =>
  [...map]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([k, n]) => `${k} ×${n}`)
    .join(", ");

let refFailed = 0;
let refFailedButRead = 0;
let noData = 0;
let files = 0;
let quantities = 0;
let quantitiesDifferent = 0;
let values = 0;
let valuesDifferent = 0;
let frames = 0;
let quantitiesAlone = 0;
let valuesAlone = 0;
let filesAlone = 0;
const xResult = new Map<string, number>();
const names = new Map<string, number>();
const unshown = new Map<string, number>();
const notes = new Map<string, number>();
const problems: string[] = [];

paths.forEach((path, i) => {
  const ref = JSON.parse(readFileSync(join(refDir, `${i}.json`), "utf8")) as Reference;
  const d = parseFile(basename(path), readFileSync(path, "utf8"));
  for (const n of d.notes) tally(notes, n.replace(/\d+(\.\d+)?/g, "N").replace(/"[^"]*"/g, '"…"'));
  if (ref.error) {
    refFailed++;
    if (d.quantities.length) refFailedButRead++;
    problems.push(`${path}: the reference reader failed (${ref.error}); MDLens read ${d.quantities.length} quantities as ${d.engine}`);
    return;
  }

  let columns: Column[];
  let expectedX: number[] | undefined;
  if (ref.runs) {
    const merged = mergeLammpsRuns(ref.runs);
    columns = merged.columns;
    const time = columns.find((c) => c.name === "Time");
    const step = columns.find((c) => c.name === "Step");
    // LogFile leaves out a run that did not finish; the timesteps were noted for finished runs only.
    expectedX = time?.values ?? (step && ref.info?.timesteps ? lammpsTime(step.values, merged.run, ref.info.timesteps, merged.first) : undefined);
  } else {
    columns = (ref.columns ?? []).map(([name, cells]) => ({ name, values: cells.map(refValue) }));
    // AmberTools' Python reader can return the frames of all TI regions in turn; MDLens shows region 1.
    const regions = ref.info?.tiRegions ?? 0;
    const longest = Math.max(0, ...columns.map((c) => c.values.length));
    if (regions > 1 && d.quantities.length && longest === regions * d.quantities[0].y.length) {
      columns = columns.map((c) => ({ name: c.name, values: c.values.filter((_, k) => k % regions === 0) }));
    }
    expectedX = columns.find((c) => c.name === ref.x)?.values;
  }

  const rows = Math.max(0, ...columns.map((c) => c.values.length));
  if (!d.quantities.length) {
    if (rows) {
      noData++;
      problems.push(`${path}: MDLens found no data (read as ${d.engine}); the reference has ${columns.length} columns × ${rows} rows`);
    }
    return;
  }
  files++;
  frames += d.quantities[0].y.length;
  const result = compareColumns(
    d.quantities.map((q) => ({ name: q.name, values: q.y })),
    columns,
  );
  const bad: string[] = [];
  const alone: string[] = [];
  result.pairs.forEach((p, k) => {
    if (p.ref === null) {
      // The reference reader did not read this column at all: there is nothing to compare it with.
      quantitiesAlone++;
      valuesAlone += p.values;
      alone.push(p.name);
      return;
    }
    quantities++;
    values += p.values;
    valuesDifferent += p.different;
    if (p.different) {
      quantitiesDifferent++;
      bad.push(`${p.name} vs ${p.ref ?? "nothing"}: ${p.different} of ${p.values}`);
    } else {
      tally(names, `${p.ref} → ${p.name}${d.quantities[k].unit ? ` (${d.quantities[k].unit})` : ""}`);
    }
  });
  for (const name of result.unshown) tally(unshown, name);
  if (alone.length) filesAlone++;

  let x = "no x in the reference";
  if (expectedX) {
    const mine = d.quantities[0].x;
    if (countDifferent(mine, expectedX) === 0) x = "same";
    else {
      const joined = [...expectedX];
      joinSegments(joined);
      x = countDifferent(mine, joined) === 0 ? "same after joining runs whose clock restarts" : "different";
    }
  }
  tally(xResult, x);
  if (x === "different") bad.push(`x axis differs (${d.xName}${d.xUnit ? `, ${d.xUnit}` : ""})`);
  if (bad.length) problems.push(`${path}: ${bad.slice(0, 4).join("; ")}${bad.length > 4 ? `; … ${bad.length - 4} more` : ""}`);
});

console.log(`${engine}: ${paths.length} files`);
console.log(`  reference reader failed on ${refFailed} (MDLens read data from ${refFailedButRead} of them)`);
console.log(`  MDLens found no data in ${noData} files the reference read`);
console.log(`  compared: ${files} files, ${frames} frames, ${quantities} quantities, ${values} values`);
console.log(`  different: ${quantitiesDifferent} quantities, ${valuesDifferent} values`);
console.log(`  read by MDLens only: ${quantitiesAlone} quantities, ${valuesAlone} values in ${filesAlone} files`);
console.log(`  x axis: ${top(xResult)}`);
console.log(`  names (reference → MDLens): ${top(names)}`);
console.log(`  reference columns MDLens does not show: ${top(unshown)}`);
console.log(`  notes MDLens gave: ${top(notes, 12) || "none"}`);
if (problems.length) {
  const shown = process.env.ALL ? problems : problems.slice(0, 15);
  console.log(`\nFiles to look at (${problems.length}):`);
  for (const p of shown) console.log(`  ${p}`);
  if (shown.length < problems.length) console.log(`  … ${problems.length - shown.length} more (ALL=1 lists them)`);
}
process.exit(noData || valuesDifferent || xResult.get("different") ? 1 : 0);
