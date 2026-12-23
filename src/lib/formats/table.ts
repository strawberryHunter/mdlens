import { canonicalName, columnsToQuantities, splitLabel, type Column, type Dataset, type Engine } from "../dataset";

const WHITE = /\s+/;

function splitCells(line: string, sep: string | RegExp): string[] {
  const cells = sep === WHITE ? line.trim().split(WHITE) : line.split(sep);
  return cells.map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
}

// "0.8%" appears in OpenMM's Progress column.
function readCell(cell: string): number {
  const c = cell.endsWith("%") ? cell.slice(0, -1) : cell;
  const n = Number(c);
  return c !== "" && Number.isFinite(n) ? n : NaN;
}

// "nan" and "inf" are values a program printed (PLUMED writes them for the empty bins of a free
// energy): the row is data and the cell a gap.
const NOT_FINITE = /^[-+]?(nan|inf(inity)?)$/i;
const isNumeric = (cell: string) => NOT_FINITE.test(cell) || !Number.isNaN(readCell(cell));
// A data row is mostly numbers; OpenMM adds text columns such as "Time Remaining".
const isDataRow = (cells: string[]) => cells.filter(isNumeric).length >= Math.max(1, Math.ceil(cells.length / 2));
// Columns that describe the run rather than the system.
const BOOKKEEPING = /^(step|progress|time remaining|elapsed time)$/i;

/**
 * Column tables: OpenMM StateDataReporter CSV, PLUMED COLVAR/HILLS, cpptraj .dat,
 * LAMMPS fix ave/time, NAMD colvars traj, and any CSV/TSV/whitespace table.
 * The column names come from (in order of preference) an OpenMM `#"…"` header, a PLUMED
 * `#! FIELDS` line, a non-numeric first row, or the last comment line with the right width.
 */
export function parseTable(text: string): Dataset {
  const lines = text.split(/\r?\n/);
  let engine: Engine = "Table";
  // Every header line of the file: a restart can write a second one, with other columns.
  const headers: string[][] = [];
  // What OpenMM put between its quoted names; the reporter takes any separator.
  let between: string | undefined;
  const comments: string[] = [];
  const dataLines: string[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#"')) {
      engine = "OpenMM";
      headers.push([...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]));
      between = line.match(/^#"[^"]*"([^"]*)"/)?.[1] ?? between;
      continue;
    }
    if (line.startsWith("#! FIELDS")) {
      engine = "PLUMED";
      headers.push(line.split(/\s+/).slice(2));
      continue;
    }
    if (line.startsWith("#") || line.startsWith("@")) {
      if (!dataLines.length) comments.push(line);
      continue;
    }
    dataLines.push(line);
  }

  const first = dataLines[0] ?? "";
  const sep = engine === "PLUMED" ? WHITE : between?.trim() ? between : first.includes(",") ? "," : first.includes("\t") ? "\t" : WHITE;
  let header: string[] | null = null;
  if (!headers.length && dataLines.length && !isDataRow(splitCells(first, sep))) {
    header = splitCells(dataLines.shift()!, sep);
  }

  // Keep mostly-numeric rows of the most common width; anything else is noise.
  const cells = dataLines.map((l) => splitCells(l, sep));
  const widths = new Map<number, number>();
  for (const r of cells) if (isDataRow(r)) widths.set(r.length, (widths.get(r.length) ?? 0) + 1);
  const width = [...widths].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const fits = cells.map((r) => r.length === width && isDataRow(r));
  const table = cells.filter((_, i) => fits[i]).map((r) => r.map(readCell));
  // Text before the table starts (e.g. "Using platform: CUDA") is a preamble, not lost data.
  const start = fits.indexOf(true);
  const skipped = start < 0 ? 0 : fits.slice(start).filter((f) => !f).length;

  const empty: Dataset = { engine, title: "", xName: "x", xUnit: "", quantities: [], notes: [] };
  if (width < 2 || table.length < 2) return empty;

  // Of several header lines, the one that names the rows that were kept.
  header ??= headers.find((h) => h.length === width) ?? headers[headers.length - 1] ?? null;
  if (!header) {
    for (let i = comments.length - 1; i >= 0; i--) {
      const cells = comments[i].replace(/^#+/, "").trim().split(/\s+/);
      if (cells.length === width) {
        header = cells;
        break;
      }
    }
  }
  const names = header?.length === width ? header : Array.from({ length: width }, (_, j) => (j === 0 ? "x" : `Column ${j + 1}`));

  const labels = names.map(splitLabel);
  // Time is the better x axis. An OpenMM file without it is plotted against the step, and
  // without that against the frame number: its first column is then a quantity, not an axis.
  let xi = labels.findIndex((l) => /^time$/i.test(l.name));
  if (xi < 0) xi = engine === "OpenMM" ? labels.findIndex((l) => /^step$/i.test(l.name)) : 0;
  const xLabel = xi < 0 ? { name: "Frame", unit: "" } : labels[xi];
  const x = xi < 0 ? table.map((_, i) => i) : table.map((r) => r[xi]);
  const skip = new Set([xi, ...labels.flatMap((l, j) => (BOOKKEEPING.test(l.name) ? [j] : []))]);

  const columns: Column[] = labels.flatMap((l, j) =>
    skip.has(j) ? [] : [{ name: canonicalName(l.name), unit: l.unit, values: table.map((r) => r[j]) }],
  );

  const xName = /^#?frame$/i.test(xLabel.name) ? "Frame" : /^time$/i.test(xLabel.name) ? "Time" : xLabel.name;
  return {
    engine,
    title: engine === "OpenMM" ? "OpenMM state data" : engine === "PLUMED" ? "PLUMED" : "",
    xName,
    // PLUMED reports time in ps unless told otherwise.
    xUnit: xLabel.unit || (engine === "PLUMED" && xName === "Time" ? "ps" : ""),
    quantities: columnsToQuantities(x, columns),
    notes: skipped ? [`${skipped} line${skipped === 1 ? "" : "s"} did not fit the ${width}-column table and ${skipped === 1 ? "was" : "were"} skipped.`] : [],
  };
}
