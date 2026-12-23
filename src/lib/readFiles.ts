import type { Dataset } from "./dataset";
import { parseFile } from "./formats/detect";
import { isGromacsEdr, parseGromacsEdr } from "./formats/gromacsEdr";
import { joinRuns } from "./joinRuns";
import { analyzeDataset, type Analysis } from "./workspace";

export interface FileInput {
  name: string;
  text: string;
  /** The file's bytes, for the one format that is not text (a GROMACS .edr); `text` is then "". */
  bytes?: ArrayBuffer;
}

export type FileResult =
  | {
      ok: true;
      name: string;
      dataset: Dataset;
      analysis: Analysis;
      /** Set when several files were joined into this one run: where they are in the list that was given, in time order. */
      parts?: number[];
    }
  | { ok: false; name: string; error: string };

// Per-atom output (e.g. gmx traj -of) can have millions of columns; that is not a plot.
export const MAX_QUANTITIES = 200;

/** Binary GROMACS files cannot be read as text: what to tell the user instead of "no data recognised". */
export function binaryHint(name: string): string | null {
  const m = name.toLowerCase().match(/\.(edr|trr|xtc|tng|tpr|cpt)$/);
  if (!m) return null;
  return m[1] === "edr"
    ? "binary GROMACS energy file; it is read from its bytes, which were not given"
    : `binary GROMACS file (.${m[1]}); MDLens reads the energy file (.edr) and the text output, such as md.log and .xvg`;
}

/**
 * What to tell the user about files that were not read: one file in one sentence, several as a
 * list with one line per file, of which the first `limit` are named. Empty when nothing was skipped.
 */
export function skippedNotice(skipped: { name: string; error: string }[], limit = 4): string {
  if (!skipped.length) return "";
  if (skipped.length === 1) return `Skipped ${skipped[0].name}: ${skipped[0].error}`;
  const lines = skipped.slice(0, limit).map((s) => `${s.name}: ${s.error}`);
  const more = skipped.length - lines.length;
  return [`Skipped ${skipped.length} files`, ...lines, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
}

/**
 * Reads a dropped or fetched file the way its parser needs it: the bytes of a GROMACS energy
 * file, nothing of any other binary file (a trajectory can be gigabytes), the text of the rest.
 */
export async function toFileInput(name: string, file: Blob): Promise<FileInput> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (isGromacsEdr(head) || /\.edr$/i.test(name)) return { name, text: "", bytes: await file.arrayBuffer() };
  if (binaryHint(name)) return { name, text: "" };
  return { name, text: await file.text() };
}

/**
 * Parses and analyses files. Never throws: a file that fails, has no data, or is per-atom
 * output becomes an error result (and is not sent back from a worker in full).
 *
 * Files given together that are consecutive pieces of one run (a run continued into
 * `md.part0002.edr`, or restarted from a checkpoint into a new file) come back as one result,
 * analysed as one series, in the place of the first of them; see `joinRuns`. Pass
 * `join: false` to keep one result per file.
 */
export function readFiles(files: FileInput[], options: { join?: boolean } = {}): FileResult[] {
  const failed = (name: string, err: unknown): FileResult => ({ ok: false, name, error: `could not be read (${err instanceof Error ? err.message : String(err)})` });
  const results: (FileResult | null)[] = files.map(() => null);
  const read: { name: string; dataset: Dataset; index: number }[] = [];
  files.forEach(({ name, text, bytes }, index) => {
    try {
      const hint = bytes ? null : binaryHint(name);
      if (hint) return void (results[index] = { ok: false, name, error: hint });
      if (bytes ? bytes.byteLength === 0 : !text.trim()) return void (results[index] = { ok: false, name, error: "the file is empty" });
      const dataset = bytes ? parseGromacsEdr(bytes) : parseFile(name, text);
      const n = dataset.quantities.length;
      if (!n) results[index] = { ok: false, name, error: "no data recognised" };
      else if (n > MAX_QUANTITIES) results[index] = { ok: false, name, error: bytes ? `${n.toLocaleString()} energy terms; select the ones you need with gmx energy` : `${n.toLocaleString()} columns (per-atom output)` };
      else read.push({ name, dataset, index });
    } catch (err) {
      results[index] = failed(name, err);
    }
  });
  let runs = read.map((file, i) => ({ name: file.name, dataset: file.dataset, parts: [file.name], indexes: [i] }));
  if (options.join !== false) {
    try {
      runs = joinRuns(read);
    } catch (err) {
      // Joining is a convenience: if it fails the files are still shown, one by one, and the console says why.
      console.error("Could not join the files of one run; showing them separately.", err);
    }
  }
  for (const run of runs) {
    // A joined run takes the place of the first of its files in the list that was given.
    const index = Math.min(...run.indexes.map((i) => read[i].index));
    try {
      results[index] = { ok: true, name: run.name, dataset: run.dataset, analysis: analyzeDataset(run.dataset), ...(run.indexes.length > 1 ? { parts: run.indexes.map((i) => read[i].index) } : {}) };
    } catch (err) {
      results[index] = failed(run.name, err);
    }
  }
  return results.filter((r): r is FileResult => r !== null);
}
