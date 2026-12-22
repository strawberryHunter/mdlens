import { describe, expect, it } from "vitest";
import { gmxEnergyUnit, parseXvg, xvgDataset } from "./xvg";

const GYRATE = `# This file was created Mon Jan  1 00:00:00 2024
# Created by:
#   :-) GROMACS - gmx gyrate, 2023.3 (-:
@    title "Radius of gyration (total and around axes)"
@    xaxis  label "Time (ps)"
@    yaxis  label "Radius (nm)"
@TYPE xy
@ view 0.15, 0.15, 0.75, 0.85
@ legend on
@ s0 legend "Rg"
@ s1 legend "Rg\\sX\\N"
@ s2 legend "Rg\\sY\\N"
@ s3 legend "Rg\\sZ\\N"
      0.000 6.713502 5.621195 5.361460 5.458886
   3000.000 6.656046 5.613112 5.197114 5.485305
`;

describe("parseXvg", () => {
  it("reads labels, legends and one series per column", () => {
    const d = parseXvg(GYRATE);
    expect(d.title).toBe("Radius of gyration (total and around axes)");
    expect(d.xLabel).toBe("Time (ps)");
    expect(d.yLabel).toBe("Radius (nm)");
    expect(d.series.map((s) => s.name)).toEqual(["Rg", "RgX", "RgY", "RgZ"]);
    expect(d.series[0].x).toEqual([0, 3000]);
    expect(d.series[3].y).toEqual([5.458886, 5.485305]);
    expect(d.skippedLines).toBe(0);
  });

  it("converts Grace escapes in labels", () => {
    const d = parseXvg('@    yaxis  label "Area (nm\\S2\\N)"\n0 1\n');
    expect(d.yLabel).toBe("Area (nm²)");
  });

  it("splits & separated blocks into separate series with running legend numbers", () => {
    const d = parseXvg(`@ s0 legend "chain A"\n@ s1 legend "chain B"\n1 0.1\n2 0.2\n&\n1 0.3\n2 0.4\n3 0.5\n&\n`);
    expect(d.series).toHaveLength(2);
    expect(d.series[1]).toMatchObject({ name: "chain B", x: [1, 2, 3], y: [0.3, 0.4, 0.5] });
  });

  it("reads the error column of xydy files", () => {
    const d = parseXvg("@TYPE xydy\n0 1.0 0.1\n1 2.0 0.2\n");
    expect(d.series).toHaveLength(1);
    expect(d.series[0].dy).toEqual([0.1, 0.2]);
  });

  it("accepts the old `legend string` syntax and tabs", () => {
    const d = parseXvg('@ legend string 0 "COM"\n0.0\t0.36\n0.2\t0.37\n');
    expect(d.series[0].name).toBe("COM");
    expect(d.series[0].y).toEqual([0.36, 0.37]);
  });

  it("keeps nan/inf as gaps instead of dropping the line", () => {
    const d = parseXvg("0 1\n1 nan\n2 -inf\n3 4\n");
    expect(d.series[0].y).toEqual([1, NaN, -Infinity, 4]);
    expect(d.skippedLines).toBe(0);
  });

  it("pads ragged rows with NaN", () => {
    const d = parseXvg("0 1 2\n1 3\n");
    expect(d.series[1].y).toEqual([2, NaN]);
  });

  it("reads CSV with a header row", () => {
    const d = parseXvg("time,rmsd_a,rmsd_b\n0,0.1,0.2\n10,0.15,0.25\n");
    expect(d.xLabel).toBe("time");
    expect(d.series.map((s) => s.name)).toEqual(["rmsd_a", "rmsd_b"]);
    expect(d.series[1].y).toEqual([0.2, 0.25]);
  });

  it("uses the row index as x for single-column files", () => {
    expect(parseXvg("5\n6\n7\n").series[0]).toMatchObject({ x: [0, 1, 2], y: [5, 6, 7] });
  });

  it("counts garbage lines after data starts", () => {
    const d = parseXvg("0 1\nSegmentation fault\n1 2\n");
    expect(d.series[0].y).toEqual([1, 2]);
    expect(d.skippedLines).toBe(1);
  });

  it("returns no series for an empty file", () => {
    expect(parseXvg("").series).toEqual([]);
    expect(parseXvg("# only comments\n@ title \"x\"\n").series).toEqual([]);
  });
});

describe("gmxEnergyUnit", () => {
  it.each([
    ["Temperature", "K"],
    ["Pres-XX", "bar"],
    ["Pres-ZY", "bar"],
    ["T-Protein", "K"],
    ["Lamb-Protein", ""],
    ["Pcoupl-Mu-XX", ""],
    ["Constr. rmsd", ""],
    ["Box-YX", "nm"],
    ["#Surf*SurfTen", "bar nm"],
  ])("%s", (name, unit) => {
    expect(gmxEnergyUnit(name)).toBe(unit);
  });

  it("leaves energies to the unit list of the file", () => {
    expect(gmxEnergyUnit("Vir-XX")).toBeUndefined();
    expect(gmxEnergyUnit("Enthalpy")).toBeUndefined();
  });
});

describe("xvgDataset on gmx energy output with several units", () => {
  // gmx energy writes one unit per distinct unit, not per term, so terms are matched by name.
  const d = xvgDataset(`@    title "GROMACS Energies"
@    xaxis  label "Time (ps)"
@    yaxis  label "(kJ/mol), (K), (bar), ()"
@TYPE xy
@ s0 legend "Potential"
@ s1 legend "Temperature"
@ s2 legend "Pressure"
@ s3 legend "Constr. rmsd"
@ s4 legend "Vir-XX"
@ s5 legend "Pres-XX"
@ s6 legend "T-Protein"
    0.000000  -1271660.0  322.595  168.062  0.000002  88311.4  -0.383617  322.1
    4.000000  -1270100.0  321.859  19.3539  0.000002  88240.2  1.398560  321.7
`);

  it("gives the constraint deviation no unit, and tensor and group terms their own", () => {
    expect(d.quantities.map((c) => [c.name, c.unit])).toEqual([
      ["Potential energy", "kJ/mol"],
      ["Temperature", "K"],
      ["Pressure", "bar"],
      ["Constr. rmsd", ""],
      ["Vir-XX", "kJ/mol"],
      ["Pres-XX", "bar"],
      ["T-Protein", "K"],
    ]);
  });
});
