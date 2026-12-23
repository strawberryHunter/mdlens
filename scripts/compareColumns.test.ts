import { describe, expect, it } from "vitest";
import { compareColumns, countDifferent, lammpsTime, mergeLammpsRuns, refValue, sameSeries, sameValue, type RefColumn } from "./compareColumns";

describe("refValue", () => {
  it("turns the strings reference.py writes back into numbers", () => {
    expect(refValue(1.5)).toBe(1.5);
    expect(refValue("nan")).toBeNaN();
    expect(refValue("inf")).toBe(Infinity);
    expect(refValue("-inf")).toBe(-Infinity);
  });
});

describe("sameValue", () => {
  it("wants the very same number", () => {
    expect(sameValue(0.1, 0.1)).toBe(true);
    expect(sameValue(0.1, 0.1 + 1e-16)).toBe(false);
  });

  it("takes a gap in MDLens for nan or infinity in the reference", () => {
    expect(sameValue(NaN, Infinity)).toBe(true);
    expect(sameValue(NaN, NaN)).toBe(true);
    expect(sameValue(NaN, 0)).toBe(false);
  });
});

describe("countDifferent", () => {
  it("counts unequal positions and the positions only one side has", () => {
    expect(countDifferent([1, 2, 3], [1, 2, 3])).toBe(0);
    expect(countDifferent([1, 2, 3], [1, 5, 3])).toBe(1);
    expect(countDifferent([1, 2, 3], [1, 2])).toBe(1);
    expect(countDifferent([1], [1, 2, 3])).toBe(2);
  });
});

describe("sameSeries", () => {
  it("accepts a reference column that left out the frames without the term", () => {
    expect(sameSeries([NaN, 2, 3], [2, 3])).toBe(true);
  });

  it("rejects a shorter column with other values, and a longer one", () => {
    expect(sameSeries([NaN, 2, 3], [2, 4])).toBe(false);
    expect(sameSeries([2, 3], [2, 3, 4])).toBe(false);
  });
});

describe("compareColumns", () => {
  const reference = [
    { name: "TS", values: [0, 10, 20] },
    { name: "BOND", values: [1, 2, 3] },
    { name: "ANGLE", values: [1, 2, 3] },
    { name: "ELECT", values: [-5, -6, -7] },
  ];

  it("pairs equal columns in file order and lists the columns that were not shown", () => {
    const quantities = [
      { name: "Bond", values: [1, 2, 3] },
      { name: "Angle", values: [1, 2, 3] },
      { name: "Electrostatic", values: [-5, -6, -7] },
    ];
    const { pairs, unshown } = compareColumns(quantities, reference);
    expect(pairs.map((p) => [p.name, p.ref, p.different])).toEqual([
      ["Bond", "BOND", 0],
      ["Angle", "ANGLE", 0],
      ["Electrostatic", "ELECT", 0],
    ]);
    expect(unshown).toEqual(["TS"]);
  });

  it("gives a quantity without an equal column the nearest unused one and counts the differences", () => {
    const { pairs } = compareColumns([{ name: "Electrostatic", values: [-5, -6, -8] }], reference);
    expect(pairs).toEqual([{ name: "Electrostatic", ref: "ELECT", values: 3, different: 1 }]);
  });

  it("reports a quantity for which no reference column is left", () => {
    const { pairs } = compareColumns(
      [
        { name: "A", values: [1, 2] },
        { name: "B", values: [3, 4] },
      ],
      [{ name: "a", values: [1, 2] }],
    );
    expect(pairs[1]).toEqual({ name: "B", ref: null, values: 2, different: 2 });
  });
});

describe("mergeLammpsRuns", () => {
  it("joins runs, drops the repeated boundary step and fills columns a run does not print", () => {
    const runs: RefColumn[][] = [
      [
        ["Step", [0, 100]],
        ["Temp", [300, 301]],
      ],
      [
        ["Step", [100, 200]],
        ["Temp", [301, 302]],
        ["Press", [1, 2.5]],
      ],
    ];
    const { columns, run, first } = mergeLammpsRuns(runs);
    expect(columns.map((c) => c.name)).toEqual(["Step", "Temp", "Press"]);
    expect(columns[0].values).toEqual([0, 100, 200]);
    expect(columns[1].values).toEqual([300, 301, 302]);
    expect(columns[2].values).toEqual([NaN, NaN, 2.5]);
    expect(run).toEqual([0, 0, 1]);
    expect(first).toEqual([0, 100]);
  });

  it("takes the first of the values a keyword printed twice holds for a row", () => {
    const { columns } = mergeLammpsRuns([
      [
        ["Step", [0, 10]],
        ["c_pe", [1, 1.5, 2, 2.5]],
      ],
    ]);
    expect(columns[1].values).toEqual([1, 2]);
  });
});

describe("lammpsTime", () => {
  it("is step × timestep while the timestep stays the same", () => {
    expect(lammpsTime([0, 100, 200], [0, 0, 1], [2, 2], [0, 100])).toEqual([0, 200, 400]);
  });

  it("counts a run with another timestep on from the end of the run before it", () => {
    // 1000 steps of 0.001, then steps 1500 and 2000 of a run that started at step 1000 with 0.002.
    expect(lammpsTime([0, 500, 1000, 1500, 2000], [0, 0, 0, 1, 1], [0.001, 0.002], [0, 1000])).toEqual([0, 0.5, 1, 2, 3]);
  });
});
