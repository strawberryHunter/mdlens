import type { Dataset } from "./dataset";
import { parseFile } from "./formats/detect";
import { isGromacsEdr, parseGromacsEdr } from "./formats/gromacsEdr";
import { analyzeDataset, type Analysis } from "./workspace";

export interface FileInput {
  name: string;
  text: string;
  /** The file's bytes, for the one format that is not text (a GROMACS .edr); `text` is then "". */
  bytes?: ArrayBuffer;
}

export type FileResult =
  | { ok: true; name: string; dataset: Dataset; analysis: Analysis }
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
 */
export function readFiles(files: FileInput[]): FileResult[] {
  return files.map(({ name, text, bytes }): FileResult => {
    try {
      const hint = bytes ? null : binaryHint(name);
      if (hint) return { ok: false, name, error: hint };
      const dataset = bytes ? parseGromacsEdr(bytes) : parseFile(name, text);
      const n = dataset.quantities.length;
      if (!n) return { ok: false, name, error: "no data recognised" };
      if (n > MAX_QUANTITIES) return { ok: false, name, error: bytes ? `${n.toLocaleString()} energy terms; select the ones you need with gmx energy` : `${n.toLocaleString()} columns (per-atom output)` };
      return { ok: true, name, dataset, analysis: analyzeDataset(dataset) };
    } catch (err) {
      return { ok: false, name, error: `could not be read (${err instanceof Error ? err.message : String(err)})` };
    }
  });
}
