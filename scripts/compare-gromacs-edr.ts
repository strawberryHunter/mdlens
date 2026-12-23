// Compares what MDLens reads from a GROMACS energy file (.edr) with `gmx energy` output of the
// same file, term by term and frame by frame.
// Usage: npm run compare-edr -- ener.edr energy.xvg
// Write the xvg in full precision, with the terms to compare selected:
//   gmx energy -f ener.edr -o energy.xvg -dp
// The .edr stores single-precision values (double from a double-precision GROMACS) and -dp
// prints twelve decimals, so the two may differ only in the thirteenth decimal.
import { readFileSync } from "node:fs";
import { readEdr } from "../src/lib/formats/gromacsEdr";

const [edrPath, xvgPath] = process.argv.slice(2);
if (!edrPath || !xvgPath) {
  console.error("Usage: npm run compare-edr -- ener.edr energy.xvg");
  process.exit(2);
}
const edr = readEdr(readFileSync(edrPath));
const legends: string[] = [];
const rows: number[][] = [];
for (const line of readFileSync(xvgPath, "utf8").split(/\r?\n/)) {
  const legend = line.match(/^@\s*s\d+\s+legend\s+"(.*)"\s*$/);
  if (legend) legends.push(legend[1]);
  else if (line.trim() && !/^[#@]/.test(line)) rows.push(line.trim().split(/\s+/).map(Number));
}
/** Half a unit in the twelfth decimal that -dp prints, plus the rounding of a double. */
const allowed = (v: number) => 5.1e-13 + 2.3e-16 * Math.abs(v);

console.log(`edr: ${edr.terms.length} terms, ${edr.steps.length} frames, ${edr.double ? "double" : "single"} precision`);
if (edr.framesWithoutTerms) console.log(`edr: ${edr.framesWithoutTerms} frames without energy terms`);
if (edr.cutOffBytes) console.log(`edr: the last ${edr.cutOffBytes} bytes are part of a frame`);
for (const gap of edr.skipped) console.log(`edr: ${gap.bytes} bytes after frame ${gap.afterFrame} are not readable frames and were skipped`);
console.log(`xvg: ${legends.length} terms, ${rows.length} frames`);

let failed = 0;
let compared = 0;
if (rows.length !== edr.steps.length) {
  console.log(`FRAME COUNT DIFFERS: ${edr.steps.length} in the edr, ${rows.length} in the xvg`);
  failed++;
}
const frames = Math.min(rows.length, edr.steps.length);
// gmx energy prints the time with six decimals.
let timeOff = 0;
for (let i = 0; i < frames; i++) if (Math.abs(rows[i][0] - edr.times[i]) > 5.1e-7 + 1e-12 * Math.abs(edr.times[i])) timeOff++;
if (timeOff) {
  console.log(`TIME DIFFERS in ${timeOff} frames`);
  failed += timeOff;
}
const used = new Set<number>();
legends.forEach((legend, column) => {
  const t = edr.terms.findIndex((term, i) => term.name === legend && !used.has(i));
  if (t < 0) {
    console.log(`  ${legend.padEnd(22)} not in the edr`);
    failed++;
    return;
  }
  used.add(t);
  let worst = 0;
  let bad = 0;
  for (let i = 0; i < frames; i++) {
    const mine = edr.values[t][i];
    const ref = rows[i][column + 1];
    // nan and inf print as text in both; they must agree as such.
    if (!Number.isFinite(mine) || !Number.isFinite(ref)) {
      if (!Object.is(mine, ref) && !(Number.isNaN(mine) && Number.isNaN(ref))) bad++;
      continue;
    }
    const diff = Math.abs(mine - ref);
    worst = Math.max(worst, diff);
    if (diff > allowed(ref)) bad++;
  }
  compared += frames;
  failed += bad;
  if (bad || process.env.ALL) console.log(`  ${legend.padEnd(22)} ${edr.terms[t].unit.padEnd(7)} ${String(frames).padStart(7)} frames  largest difference ${worst.toExponential(1)}  ${bad ? `${bad} DIFFER` : "ok"}`);
});
console.log(`${compared} values compared, ${failed} differ`);
if (failed || !compared) process.exit(1);
