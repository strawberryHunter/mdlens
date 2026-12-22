// GROMACS run log (md.log). The layout below is what gmx mdrun 2023–2025 writes; the sample
// in public/samples is a real 50 ps water-box run, checked against `gmx energy` of the same run.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Dataset } from "../dataset";
import { parseFile } from "./detect";
import { fixedFields, gromacsTerm, isGromacsLog, parseGromacsLog } from "./gromacsLog";

const q = (d: Dataset, name: string) => {
  const found = d.quantities.find((x) => x.name === name);
  if (!found) throw new Error(`no quantity ${name} in ${d.quantities.map((x) => x.name).join(", ")}`);
  return found;
};

const HEAD = (integrator: string) => `                      :-) GROMACS - gmx mdrun, 2024.1 (-:

Input Parameters:
   integrator                     = ${integrator}
   nsteps                         = 3000

`;

/** One frame as mdrun prints it: potential (kJ/mol), temperature (K), pressure (bar). */
const frame = (step: number, time: string, potential: string, temperature: string, pressure: string) =>
  `           Step           Time
${String(step).padStart(15)}${time.padStart(15)}

   Energies (kJ/mol)
        LJ (SR)      Potential    Kinetic En.    Temperature Pressure (bar)
   -2.46342e+04${potential.padStart(15)}    9.21730e+03${temperature.padStart(15)}${pressure.padStart(15)}

`;

const AVERAGES = `	<======  ###############  ==>
	<====  A V E R A G E S  ====>
	<==  ###############  ======>

	Statistics over 3001 steps using 4 frames

   Energies (kJ/mol)
        LJ (SR)      Potential    Kinetic En.    Temperature Pressure (bar)
   -9.99999e+04   -9.99999e+04    9.99999e+03    9.99999e+02    9.99999e+02

`;

describe("fixedFields", () => {
  it("cuts a names line into 15-character fields, keeping names with spaces whole", () => {
    expect(fixedFields("    Kinetic En.   Total Energy    Temperature Pressure (bar)       dVvdw/dl")).toEqual([
      "Kinetic En.",
      "Total Energy",
      "Temperature",
      "Pressure (bar)",
      "dVvdw/dl",
    ]);
  });

  it("keeps nan in its column", () => {
    expect(fixedFields("    1.00000e+00            nan   -2.50000e+01")).toEqual(["1.00000e+00", "nan", "-2.50000e+01"]);
  });
});

describe("gromacsTerm", () => {
  it.each([
    ["Pressure (bar)", "Pressure", "bar"],
    ["Pres. DC (bar)", "Pres. DC", "bar"],
    ["Temperature", "Temperature", "K"],
    ["Constr. rmsd", "Constr. rmsd", ""],
    ["LJ (SR)", "LJ (SR)", "kJ/mol"],
    ["Coulomb (SR)", "Coulomb (SR)", "kJ/mol"],
    ["Kinetic En.", "Kinetic energy", "kJ/mol"],
    ["Potential", "Potential energy", "kJ/mol"],
    ["dVremain/dl", "dVremain/dl", "kJ/mol"],
  ])("%s", (raw, name, unit) => {
    expect(gromacsTerm(raw)).toEqual({ name, unit });
  });
});

describe("isGromacsLog", () => {
  it("recognises a step header followed by an energies block", () => {
    expect(isGromacsLog(HEAD("md") + frame(0, "0.00000", "-2.19900e+04", "2.98851e+02", "-5.28482e+01"))).toBe(true);
  });

  it("does not claim other engines' output", () => {
    expect(isGromacsLog("   Step          Temp          E_pair\n         0   300            -1234.5\n")).toBe(false);
    expect(isGromacsLog('@    title "GROMACS Energies"\n@    xaxis  label "Time (ps)"\n    0.000000  -17807.865234\n')).toBe(false);
  });
});

describe("parseGromacsLog", () => {
  it("reads time in ps, energies in kJ/mol, temperature in K and pressure in bar, and skips the averages", () => {
    const text =
      HEAD("md") + frame(0, "0.00000", "-2.19900e+04", "2.98851e+02", "-5.28482e+01") + frame(1000, "2.00000", "-2.20100e+04", "3.00125e+02", "1.25000e+00") + AVERAGES;
    const d = parseFile("md.log", text);
    expect(d.engine).toBe("GROMACS");
    expect([d.xName, d.xUnit]).toEqual(["Time", "ps"]);
    expect(d.quantities.map((c) => [c.name, c.unit])).toEqual([
      ["LJ (SR)", "kJ/mol"],
      ["Potential energy", "kJ/mol"],
      ["Kinetic energy", "kJ/mol"],
      ["Temperature", "K"],
      ["Pressure", "bar"],
    ]);
    expect(q(d, "Temperature").x).toEqual([0, 2]);
    expect(q(d, "Temperature").y).toEqual([298.851, 300.125]);
    expect(q(d, "Potential energy").y).toEqual([-21990, -22010]);
    expect(q(d, "Pressure").y).toEqual([-52.8482, 1.25]);
    expect(d.notes).toEqual([]);
  });

  it("keeps a frame whose energies come after a checkpoint message", () => {
    const last = frame(3000, "6.00000", "-2.20300e+04", "3.00500e+02", "2.00000e+00").replace(
      "\n\n   Energies",
      "\n\nWriting checkpoint, step 3000 at Tue Dec 22 23:24:30 2026\n\n\n   Energies",
    );
    const d = parseGromacsLog(HEAD("md") + frame(0, "0.00000", "-2.19900e+04", "2.98851e+02", "-5.28482e+01") + last + AVERAGES);
    expect(q(d, "Temperature").x).toEqual([0, 6]);
    expect(q(d, "Temperature").y).toEqual([298.851, 300.5]);
  });

  it("uses the step as x for a minimisation and skips rejected steps, which have no energies", () => {
    const rejected = "           Step           Time\n              2        2.00000\n\n";
    const text =
      HEAD("steep") + frame(0, "0.00000", "2.31471e+03", "0.00000e+00", "1.02206e+05") + frame(1, "1.00000", "-2.82882e+03", "0.00000e+00", "6.70252e+04") + rejected + frame(3, "3.00000", "-9.27028e+03", "0.00000e+00", "2.69273e+04");
    const d = parseGromacsLog(text);
    expect([d.xName, d.xUnit, d.title]).toEqual(["Step", "", "GROMACS minimisation log"]);
    expect(q(d, "Potential energy").x).toEqual([0, 1, 3]);
    expect(q(d, "Potential energy").y).toEqual([2314.71, -2828.82, -9270.28]);
  });

  it("replaces the frames written before a restart by the continued run, and says how many", () => {
    const text =
      HEAD("md") +
      frame(0, "0.00000", "-1.00000e+00", "3.00000e+02", "1.00000e+00") +
      frame(1000, "2.00000", "-2.00000e+00", "3.00000e+02", "1.00000e+00") +
      frame(2000, "4.00000", "-3.00000e+00", "3.00000e+02", "1.00000e+00") +
      frame(3000, "6.00000", "-4.00000e+00", "3.00000e+02", "1.00000e+00") +
      "Restarting from checkpoint, appending to previous log file.\n\n" +
      frame(2000, "4.00000", "-3.50000e+00", "3.00000e+02", "1.00000e+00") +
      frame(3000, "6.00000", "-4.50000e+00", "3.00000e+02", "1.00000e+00") +
      frame(4000, "8.00000", "-5.50000e+00", "3.00000e+02", "1.00000e+00");
    const d = parseGromacsLog(text);
    expect(q(d, "Potential energy").x).toEqual([0, 2, 4, 6, 8]);
    expect(q(d, "Potential energy").y).toEqual([-1, -2, -3.5, -4.5, -5.5]);
    expect(d.notes).toEqual(["2 frames written before a restart were replaced by the continued run."]);
  });

  it("shows nan as a gap and counts it", () => {
    const d = parseGromacsLog(HEAD("md") + frame(0, "0.00000", "-2.19900e+04", "2.98851e+02", "-5.28482e+01") + frame(1000, "2.00000", "nan", "-nan", "1.25000e+00"));
    expect(q(d, "Potential energy").y).toEqual([-21990, NaN]);
    expect(q(d, "Temperature").y).toEqual([298.851, NaN]);
    expect(q(d, "Pressure").y).toEqual([-52.8482, 1.25]);
    expect(d.notes).toEqual(["2 values are not a number (nan or inf); they are shown as gaps."]);
  });

  it("leaves out a block that is cut off after its names, and says so", () => {
    const cut = frame(1000, "2.00000", "-2.20100e+04", "3.00125e+02", "1.25000e+00").split("\n").slice(0, 5).join("\n") + "\n";
    const d = parseGromacsLog(HEAD("md") + frame(0, "0.00000", "-2.19900e+04", "2.98851e+02", "-5.28482e+01") + cut);
    expect(q(d, "Temperature").x).toEqual([0]);
    expect(d.notes).toEqual(["1 energy block is cut off (the log ends or was interrupted there) and was left out."]);
  });

  it("is found even when something was typed before the program header", () => {
    const d = parseFile("production.log", "ㅂㄴ" + HEAD("md") + frame(0, "0.00000", "-2.19900e+04", "2.98851e+02", "-5.28482e+01"));
    expect(d.engine).toBe("GROMACS");
    expect(q(d, "Temperature").y).toEqual([298.851]);
  });

  it("returns no quantities for a log that stopped before its first energies", () => {
    expect(parseGromacsLog(HEAD("md") + "           Step           Time\n              0        0.00000\n\n").quantities).toEqual([]);
  });
});

describe("the sample run log against gmx energy of the same run", () => {
  const log = parseFile("gmx_md.log", readFileSync(new URL("../../../public/samples/gmx_md.log", import.meta.url), "utf8"));
  const ref = parseFile("energy.xvg", readFileSync(new URL("../__fixtures__/gromacs_md_energy.xvg", import.meta.url), "utf8"));

  it("has every frame and every term that the log prints", () => {
    expect(log.engine).toBe("GROMACS");
    expect(log.quantities).toHaveLength(11);
    expect(log.quantities[0].x).toHaveLength(501);
    expect(log.quantities[0].x[500]).toBe(50);
    expect(log.notes).toEqual([]);
  });

  it("agrees with gmx energy to the six digits the log prints, in all 5,511 values", () => {
    let compared = 0;
    for (const c of log.quantities) {
      const r = q(ref, c.name);
      expect(r.unit).toBe(c.unit);
      expect(r.x).toEqual(c.x);
      c.y.forEach((v, i) => {
        // Half a unit in the sixth significant digit, plus the last digit gmx energy prints.
        expect(Math.abs(v - r.y[i])).toBeLessThanOrEqual(5.5e-6 * Math.abs(r.y[i]) + 2e-6);
        compared++;
      });
    }
    expect(compared).toBe(5511);
  });
});
