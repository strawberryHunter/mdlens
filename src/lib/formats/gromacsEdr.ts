import { canonicalName, columnsToQuantities, splitLabel, type Column, type Dataset } from "../dataset";
import { normalizeUnit } from "../units";

/** First int of the file: it marks the list of term names. */
const NAMES_MAGIC = -55555;
/** Second field of every frame. */
const FRAME_MAGIC = -7777777;
/** Energy-file versions this reader knows: 2 to 4 are GROMACS 4.0, 5 is GROMACS 4.5 to 2025. */
const OLDEST = 2;
const NEWEST = 5;
/** Bytes of one item of the block data types Int, Float, Double, Int64 and Char (XDR stores a char as an int). */
const BLOCK_ITEM_BYTES = [4, 4, 8, 8, 4];
const BLOCK_STRING = 5;
/** Not a type in the file: a part of reals, as the blocks of versions before 4 are. */
const BLOCK_REAL = -1;
const MAX_TEXT = 4096;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

class EndOfFile extends Error {}
class BadFrame extends Error {}

/** Big-endian (XDR) reader. Reading past the end throws EndOfFile. */
class Cursor {
  readonly view: DataView;
  pos = 0;

  constructor(bytes: ArrayBuffer | Uint8Array) {
    this.view = bytes instanceof Uint8Array ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new DataView(bytes);
  }

  get left(): number {
    return this.view.byteLength - this.pos;
  }

  /** Moves past `n` bytes and returns where they start. */
  skip(n: number): number {
    if (n < 0 || n > this.left) throw new EndOfFile();
    const at = this.pos;
    this.pos += n;
    return at;
  }

  int(): number {
    return this.view.getInt32(this.skip(4));
  }

  int64(): number {
    return Number(this.view.getBigInt64(this.skip(8)));
  }

  float(): number {
    return this.view.getFloat32(this.skip(4));
  }

  double(): number {
    return this.view.getFloat64(this.skip(8));
  }

  /** XDR string: its length, then the bytes (UTF-8, so that group names in any script survive) padded to a multiple of four. */
  text(): string {
    const n = this.int();
    if (n < 0 || n > MAX_TEXT) throw new BadFrame(`a text of ${n} bytes`);
    const at = this.skip(n + ((4 - (n % 4)) % 4));
    return new TextDecoder().decode(new Uint8Array(this.view.buffer, this.view.byteOffset + at, n));
  }
}

/** True when a file starts like a GROMACS energy file (.edr) that carries a version number. */
export function isGromacsEdr(head: Uint8Array): boolean {
  return head.length >= 4 && new DataView(head.buffer, head.byteOffset, 4).getInt32(0) === NAMES_MAGIC;
}

/** What a GROMACS energy file holds, as written: nothing renamed, converted or dropped. */
export interface EdrData {
  /** True when the values are stored in double precision (written by a double-precision GROMACS). */
  double: boolean;
  /** Term names and units, in file order. */
  terms: { name: string; unit: string }[];
  /** Step of every frame that has energy terms. */
  steps: number[];
  /** Time of those frames in ps (the step number in a minimisation). */
  times: number[];
  /** values[term][frame], in the term's own unit. */
  values: number[][];
  /** Frames that carry only free-energy or restraint blocks and no energy terms. */
  framesWithoutTerms: number;
  /** Data blocks (free-energy, restraint data) that were stepped over, counted over all frames. */
  blocks: number;
  /** Bytes at the end that hold only part of a frame: the run stopped while writing, or still runs. */
  cutOffBytes: number;
  /**
   * Stretches that are not readable energy frames and were skipped, such as the hole of zeros a
   * crash leaves: how many frames were read before each, and its size.
   */
  skipped: { afterFrame: number; bytes: number }[];
}

/** True when a frame starts at `at`: a real of `real` bytes below -1e10, then the frame magic. */
function frameAt(view: DataView, at: number, real: number): boolean {
  return at + real + 4 <= view.byteLength && view.getInt32(at + real) === FRAME_MAGIC && (real === 8 ? view.getFloat64(at) : view.getFloat32(at)) < -1e10;
}

/** Where the next frame starts at or after `from`, or -1. */
function nextFrame(view: DataView, from: number, real: number): number {
  for (let at = from; at + real + 4 <= view.byteLength; at++) if (frameAt(view, at, real)) return at;
  return -1;
}

/**
 * Reads the bytes of a GROMACS energy file (.edr) written by GROMACS 4.0 or later.
 *
 * The file is XDR (big-endian): a list of term names with units, then one frame per `nstenergy`
 * steps. A frame holds the time (ps), the step, the instantaneous value of every term and, when
 * mdrun kept them, each term's average and sum since the previous frame; only the instantaneous
 * value is used, as `gmx energy` plots. Blocks after the terms (free-energy, restraint data) are
 * stepped over. A frame is kept only when all of it is there. Bytes that are not a frame are
 * skipped up to the next frame start and counted.
 */
export function readEdr(bytes: ArrayBuffer | Uint8Array): EdrData {
  const cur = new Cursor(bytes);
  const terms: { name: string; unit: string }[] = [];
  if (!cur.left) throw new Error("the file is empty");
  try {
    if (cur.int() !== NAMES_MAGIC) throw new Error("no GROMACS energy-file header (files from before GROMACS 4.0 have none and are not supported)");
    const version = cur.int();
    if (version > NEWEST) throw new Error(`energy file version ${version} is newer than the version ${NEWEST} this reader knows`);
    if (version < OLDEST) throw new Error(`energy file version ${version} is not supported (GROMACS 4.0 and later write ${OLDEST} to ${NEWEST})`);
    const nre = cur.int();
    if (nre < 0) throw new Error(`a negative number of energy terms (${nre})`);
    for (let i = 0; i < nre; i++) {
      const name = cur.text();
      terms.push({ name, unit: cur.text() });
    }
  } catch (err) {
    if (err instanceof EndOfFile) throw new Error("the file ends inside its list of energy terms");
    if (err instanceof BadFrame) throw new Error(`the list of energy terms is damaged (${err.message})`);
    throw err;
  }

  const { view } = cur;
  // Every frame starts with a real below -1e10, then the frame magic: that tells the precision.
  // When the first frame is damaged, the first frame start found further on decides.
  const double = frameAt(view, cur.pos, 8) || (!frameAt(view, cur.pos, 4) && nextFrame(view, cur.pos, 4) < 0 && nextFrame(view, cur.pos, 8) >= 0);
  const real = double ? 8 : 4;
  const data: EdrData = { double, terms, steps: [], times: [], values: terms.map(() => []), framesWithoutTerms: 0, blocks: 0, cutOffBytes: 0, skipped: [] };

  while (cur.left > 0) {
    const start = cur.pos;
    try {
      if (!frameAt(view, start, real)) throw cur.left < real + 4 ? new EndOfFile() : new BadFrame("no frame marker where a frame should start");
      cur.skip(real + 4);
      const version = cur.int();
      if (version < OLDEST || version > NEWEST) throw new BadFrame(`a frame of version ${version}`);
      const time = cur.double();
      const step = cur.int64();
      const nsum = cur.int();
      if (version >= 3) cur.skip(8); // steps between frames
      if (version >= 5) cur.skip(8); // time between frames
      const nre = cur.int();
      // Before version 4 this int counts distance restraints, stored as one more block of two parts.
      const ndisre = version < 4 ? cur.int() : (cur.skip(4), 0);
      const nblock = cur.int();
      if ((nre !== 0 && nre !== terms.length) || nblock < 0 || ndisre < 0) throw new BadFrame(`a frame with ${nre} terms and ${nblock} blocks in a file of ${terms.length} terms`);
      const subblocks: { type: number; n: number }[] = [];
      if (ndisre) subblocks.push({ type: BLOCK_REAL, n: 2 * ndisre });
      for (let b = 0; b < nblock; b++) {
        if (version < 4) {
          // One part of reals; only its length is stored.
          const n = cur.int();
          if (n < 0) throw new BadFrame(`a block of ${n} items`);
          subblocks.push({ type: BLOCK_REAL, n });
          continue;
        }
        cur.skip(4); // block id
        const nsub = cur.int();
        if (nsub < 0) throw new BadFrame(`a block with ${nsub} parts`);
        for (let i = 0; i < nsub; i++) {
          const type = cur.int();
          const n = cur.int();
          if (type < 0 || type > BLOCK_STRING || n < 0) throw new BadFrame(`a block part of type ${type} with ${n} items`);
          subblocks.push({ type, n });
        }
      }
      cur.skip(12); // size of the energies and two reserved ints
      // Each term: its value and, when sums were kept, its average and its sum.
      const stride = (nsum > 0 ? 3 : 1) * real;
      const at = cur.skip(nre * stride);
      for (const { type, n } of subblocks) {
        if (type !== BLOCK_STRING) cur.skip(n * (type === BLOCK_REAL ? real : BLOCK_ITEM_BYTES[type]));
        else
          for (let i = 0; i < n; i++) {
            cur.skip(4); // the length once more
            cur.text();
          }
      }
      data.blocks += nblock + (ndisre ? 1 : 0);
      if (nre === 0) {
        data.framesWithoutTerms++;
        continue;
      }
      data.steps.push(step);
      data.times.push(time);
      for (let i = 0; i < nre; i++) data.values[i].push(double ? view.getFloat64(at + i * stride) : view.getFloat32(at + i * stride));
    } catch (err) {
      if (!(err instanceof EndOfFile) && !(err instanceof BadFrame)) throw err;
      const next = nextFrame(view, start + 1, real);
      if (next < 0 && err instanceof EndOfFile) {
        // Nothing but the start of one frame is left: the file ends inside it.
        data.cutOffBytes = view.byteLength - start;
        break;
      }
      // Not a frame (or one whose sizes point past the end while frames follow): go on at the next frame start.
      const end = next < 0 ? view.byteLength : next;
      const afterFrame = data.steps.length + data.framesWithoutTerms;
      const last = data.skipped[data.skipped.length - 1];
      if (last?.afterFrame === afterFrame) last.bytes += end - start;
      else data.skipped.push({ afterFrame, bytes: end - start });
      cur.pos = end;
    }
  }
  return data;
}

/** A term as MDLens names it: "Kinetic En." becomes Kinetic energy; "Pres. DC (bar)" drops the unit it repeats. */
export function edrTerm(term: { name: string; unit: string }): { name: string; unit: string } {
  const unit = normalizeUnit(term.unit);
  const split = splitLabel(term.name);
  return { name: canonicalName(split.unit && split.unit === unit ? split.name : term.name), unit };
}

/**
 * GROMACS energy file (.edr): every term mdrun saved (energies in kJ/mol, temperature in K,
 * pressure in bar, box in nm, volume in nm³, density in kg/m³), with the units the file states.
 * Time is in ps. A minimisation has no time: its x axis is the step. Frames that a continued
 * run wrote again replace the earlier copy, as for a run log. What was left out or skipped is
 * said in the notes, with counts.
 */
export function parseGromacsEdr(bytes: ArrayBuffer | Uint8Array): Dataset {
  const edr = readEdr(bytes);
  const read = edr.steps.length;
  const skippedBytes = edr.skipped.reduce((sum, s) => sum + s.bytes, 0);
  if (!read) {
    if (skippedBytes) throw new Error(`no readable energy frame in the ${skippedBytes.toLocaleString("en-US")} bytes after the list of terms`);
    if (edr.cutOffBytes) throw new Error("the file ends inside its first energy frame");
    if (edr.framesWithoutTerms) throw new Error(`its ${edr.framesWithoutTerms} ${plural(edr.framesWithoutTerms, "frame holds", "frames hold")} no energy terms`);
    throw new Error(`it lists ${edr.terms.length} energy terms but holds no frame yet`);
  }

  // A run continued from a checkpoint repeats the steps after that checkpoint: keep the later copy.
  const keep: number[] = [];
  let replaced = 0;
  for (let i = 0; i < read; i++) {
    const step = edr.steps[i];
    if (keep.length && step <= edr.steps[keep[keep.length - 1]] && step > edr.steps[keep[0]]) {
      while (keep.length && edr.steps[keep[keep.length - 1]] >= step) {
        keep.pop();
        replaced++;
      }
    }
    keep.push(i);
  }

  let badValues = 0;
  const columns: Column[] = edr.terms.map((term, t) => ({
    ...edrTerm(term),
    values: keep.map((i) => {
      const v = edr.values[t][i];
      if (Number.isFinite(v)) return v;
      badValues++;
      return NaN;
    }),
  }));

  const notes: string[] = [];
  if (edr.cutOffBytes) notes.push("1 energy frame at the end is cut off (the run stopped while writing it, or is still running) and was left out.");
  if (skippedBytes) {
    const n = edr.skipped.length;
    notes.push(
      `${skippedBytes.toLocaleString("en-US")} bytes ${n === 1 ? "" : `in ${n} stretches `}are not readable energy frames (damage, such as the hole a crash leaves) and were skipped; ${n === 1 ? "they follow" : "the first follows"} frame ${edr.skipped[0].afterFrame}.`,
    );
  }
  if (edr.framesWithoutTerms) notes.push(`${edr.framesWithoutTerms} ${plural(edr.framesWithoutTerms, "frame holds", "frames hold")} only free-energy or restraint data and no energy terms; ${plural(edr.framesWithoutTerms, "it is", "they are")} not shown.`);
  if (replaced) notes.push(`${replaced} ${plural(replaced, "frame", "frames")} written before a restart ${plural(replaced, "was", "were")} replaced by the continued run.`);
  if (badValues) notes.push(`${badValues} ${plural(badValues, "value is", "values are")} not a number (nan or inf); ${plural(badValues, "it is", "they are")} shown as ${plural(badValues, "a gap", "gaps")}.`);

  // A minimisation writes the step number as the time and has no kinetic energy.
  const minimisation = !edr.terms.some((t) => t.name === "Kinetic En.") && edr.steps.every((s, i) => edr.times[i] === s);
  return {
    engine: "GROMACS",
    title: minimisation ? "GROMACS minimisation energies" : "GROMACS energy file",
    xName: minimisation ? "Step" : "Time",
    xUnit: minimisation ? "" : "ps",
    quantities: columnsToQuantities(
      keep.map((i) => (minimisation ? edr.steps[i] : edr.times[i])),
      columns,
    ),
    notes,
  };
}
