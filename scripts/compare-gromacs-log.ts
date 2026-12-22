// Compares what MDLens reads from a GROMACS run log (md.log) with `gmx energy` output of the
// same run (.xvg written from the .edr), frame by frame.
// Usage: npm run compare-log -- md.log energy.xvg
// The log prints six significant digits ("%15.5e"), so values may differ by rounding only.
import { readFileSync } from "node:fs";
import { parseFile } from "../src/lib/formats/detect";

const [logPath, xvgPath] = process.argv.slice(2);
if (!logPath || !xvgPath) {
  console.error("Usage: npm run compare-log -- md.log energy.xvg");
  process.exit(2);
}
const log = parseFile(logPath, readFileSync(logPath, "utf8"));
const ref = parseFile(xvgPath, readFileSync(xvgPath, "utf8"));
/** Half a unit in the sixth significant digit of the log, plus the last printed digit of the xvg. */
const allowed = (v: number) => 5.5e-6 * Math.abs(v) + 2e-6;

console.log(`log: ${log.engine}, ${log.quantities.length} quantities, ${log.quantities[0]?.x.length ?? 0} frames (${log.xName}${log.xUnit ? `, ${log.xUnit}` : ""})`);
console.log(`xvg: ${ref.quantities.length} quantities, ${ref.quantities[0]?.x.length ?? 0} frames`);
for (const n of log.notes) console.log(`note: ${n}`);

let failed = 0;
let compared = 0;
for (const q of log.quantities) {
  const r = ref.quantities.find((c) => c.name === q.name && c.unit === q.unit);
  if (!r) {
    console.log(`  ${q.name.padEnd(22)} ${q.unit.padEnd(7)} not in the xvg`);
    continue;
  }
  const at = new Map(r.x.map((t, i) => [t.toFixed(4), i]));
  let frames = 0;
  let worst = 0;
  let bad = 0;
  q.x.forEach((t, i) => {
    const j = at.get(t.toFixed(4));
    if (j === undefined || !Number.isFinite(q.y[i]) || !Number.isFinite(r.y[j])) return;
    frames++;
    const diff = Math.abs(q.y[i] - r.y[j]);
    worst = Math.max(worst, diff / allowed(r.y[j]));
    if (diff > allowed(r.y[j])) bad++;
  });
  compared += frames;
  failed += bad;
  console.log(`  ${q.name.padEnd(22)} ${q.unit.padEnd(7)} ${String(frames).padStart(6)} frames  worst ${worst.toFixed(2)}× of rounding  ${bad ? `${bad} DIFFER` : "ok"}`);
}
console.log(`${compared} values compared, ${failed} outside rounding`);
if (failed || !compared) process.exit(1);
