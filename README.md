# MDLens

**Drop any MD log. Get equilibration-aware statistics and publication-ready figures, in your browser.**

MDLens reads output from GROMACS, NAMD, OpenMM, CHARMM, LAMMPS, AMBER and PLUMED, figures out which engine wrote it, finds where each run equilibrated, and exports figures sized for journals and slides. Nothing is installed and nothing is uploaded: files are parsed locally in the browser, so unpublished data stays on your machine.

**Live app:** https://strawberryhunter.github.io/mdlens/ · **[Guide](https://strawberryhunter.github.io/mdlens/#guide)**

![MDLens: runs from four engines in one figure, the start of production marked for each, with the production statistics below](docs/screenshot.png)

## What it does

- **Any engine, one view.** The engine is detected from the file contents. Engine-specific names (`TEMP`, `Temp`, `TEMPerature`, `TEMP(K)`) map to one quantity, and units are converted (kcal ↔ kJ, atm ↔ bar, Å ↔ nm, fs/ps/ns/µs), so runs from different engines overlay directly. Time is shown in the unit that fits the run (a 50 ps equilibration in ps, a 200 ns production run in ns) until you pick one.
- **Equilibration detection.** For every quantity, MDLens picks the start of the production region that maximises the number of uncorrelated samples ([Chodera, *J. Chem. Theory Comput.* 2016, 12, 1799](https://doi.org/10.1021/acs.jctc.5b00784)). The cut-off is marked on the figure.
- **Blow-ups caught.** If the temperature turns NaN and stays that way, the run is flagged as unstable and later frames are left out of the statistics. Files whose x axis is not time (e.g. steps) are kept out of time-axis figures, with a warning.
- **Two error estimates.** Next to the autocorrelation-corrected SE, a blocking estimate (Flyvbjerg–Petersen) is shown; when they disagree by more than 2× the run is flagged as probably not converged.
- **Distributions.** Switch any figure to the histogram and kernel density of the production region.
- **Honest error bars.** Production averages come with a standard error corrected for autocorrelation (statistical inefficiency), not the naive SD/√N. Values are rounded the way papers report them and copy as `300.0 ± 0.4 K`.
- **Overview at a glance.** Every quantity gets a card with its production mean, a sparkline and an equilibration status ("Equilibrated at 0.192 ns", "Still relaxing at > 50% of run").
- **Figures for papers.** 1-column (3.3 in), 2-column (7 in), square and 16:9 presets; stacked panels with a, b, c labels; colour-blind-safe palette; legend placed where it hides the least data. Export SVG (physical size in inches), PNG at 300/600 dpi with DPI metadata (pastes into PowerPoint at the right size), clipboard, or CSV.
- **Replicas.** Overlay files, or combine them into a mean ± SD band.
- **Runs in pieces, joined.** A run continued into new files (`md.part0002.edr`, `step5_1` … `step5_10`) becomes one series when its files are dropped together: time order is worked out from the files, every frame is kept once by the rule `gmx eneconv` applies, and the statistics cover the whole run. One click splits it into its files again.

## Supported formats

| Engine | Files | Notes |
|---|---|---|
| GROMACS | energy file `.edr` | read directly, with no `gmx energy` step: every term mdrun saved (energies, temperature, pressure, box, volume, density, pressure and virial tensors) at `nstenergy` intervals, with the units the file states; GROMACS 4.0 and later, single and double precision; minimisations are plotted against the step; a file cut off or damaged by a crash is read as far as its frames are whole |
| GROMACS | run log `md.log` | every energy term, temperature and pressure at `nstlog` intervals; minimisation logs are plotted against the step; box, volume and density are only in the `.edr` |
| GROMACS | `.xvg` from `gmx energy`, `rms`, `rmsf`, `gyrate`, `sasa`, … | Grace escapes (`nm\S2\N`, `\xD\f{}G`) rendered as nm², ΔG; `xydy` error columns |
| NAMD | standard output (`ETITLE:` / `ENERGY:`) | time from `TIMESTEP`; `nan` and `inf` of a run that blew up are shown as gaps |
| OpenMM | `StateDataReporter` output with any separator | includes CHARMM-GUI `openmm_run.py` output; without a time column the x axis is the step, and without that the frame number |
| CHARMM | dynamics output (`DYNA>` lines) | fixed-width numbers that run together; fields printed as `*****` shown as gaps; restarted runs joined |
| LAMMPS | `log.lammps` thermo output (`thermo_style` one, custom, multi and yaml) | units from the `units` style; multiple runs merged; other output between thermo rows (SHAKE statistics, `fix print`) is stepped over and counted; when the timestep changes between runs, time goes on from the end of the run before, as in LAMMPS |
| AMBER | `mdout` (sander / pmemd) of dynamics and minimisations | averages and fluctuations blocks skipped; minimisations are plotted against the step; TI output: region 1 |
| PLUMED | `COLVAR`, `HILLS`, grids such as `fes.dat` | `#! FIELDS` header; `nan` and `inf` shown as gaps |
| Any | CSV, TSV or whitespace tables, cpptraj `.dat`, LAMMPS `fix ave/time` | names from the header or last comment line |

## Validation

Statistics are checked against [pymbar](https://github.com/choderalab/pymbar) 4.2.0 (the reference implementation of the equilibration method), [pyblock](https://github.com/jsspencer/pyblock), numpy and scipy, on five series (white noise, AR(1) noise, fast and slow relaxations, and the temperature from the NAMD sample log read by an independent Python parser):

| Check | Result |
|---|---|
| Statistical inefficiency vs `statistical_inefficiency(fast=True)` | identical to ~10⁻¹⁵ (relative) |
| Mean and SE over the same production region | identical to ~10⁻¹⁵ |
| Equilibration start and production mean vs `detect_equilibration` | identical in all five cases |
| NAMD temperatures read by MDLens vs the Python parser | identical |
| Blocking standard errors vs pyblock 0.6 `reblock` / `find_optimal_block` | identical at every block size |
| Histogram vs `numpy.histogram(bins="auto", density=True)` | identical edges and densities |
| Kernel density vs `scipy.stats.gaussian_kde` (Scott's rule) | identical to ~10⁻¹⁰ |

Every frame is a candidate start, as in pymbar, for runs of up to 2000 frames; longer runs are evenly strided to 2000 frames (about 30 ms per series). `npm run validate` prints the comparison. `validation/make_reference.py` regenerates the reference values (`conda env create -f validation/environment.yml`).

The GROMACS energy-file reader is checked against `gmx energy -dp`, which prints twelve decimals: the sample `public/samples/gmx_ener.edr` is the energy file of a real 50 ps water-box run (GROMACS 2024.5, inputs in `validation/gromacs_log/`), and all 19,539 values MDLens reads from it (39 terms × 501 frames) equal the `gmx energy` output in every printed digit (`src/lib/formats/gromacsEdr.test.ts`). The same test compares the energy file with the run log of that run. Before release the comparison was repeated on 2,284 further energy files (2,274 from real dynamics and minimisation runs, and ten test files of the pyedr package covering file versions 2 to 4, double precision and free-energy blocks): 205,589,154 values, none different; the 6,192 values in double-precision files were compared after rounding to single precision, because the `gmx` used for the comparison is a mixed-precision build that prints them so. To run the comparison on your own file: `npm run compare-edr -- ener.edr energy.xvg`.

Joining the files of one run is checked against `gmx eneconv` (GROMACS 2024.5): the sample `public/samples/gmx_run.part0001.edr` to `.part0003.edr` is a water-box run written in three parts with `mdrun -noappend`, and the 61 frames × 39 terms MDLens joins from them, given out of order, are identical to the file `gmx eneconv` writes (`src/lib/joinRuns.test.ts`). Before release the same was done with every folder of energy files at hand, each dropped as a whole (441 folders, 2,275 files): 757 files were joined into 96 runs of 2 to 20 files, all in the order of the numbers in their names, none ambiguous; 8 of the runs had been restarted from a checkpoint before the end of a file. Time and all 149,900,639 values of the joined runs equal the `gmx eneconv` output of the same files. `gmx eneconv` keeps the frame two files share from the earlier file (its help text says the later one), and so does MDLens: pressure and virial of that frame are recomputed at a restart and differ between the two files.

The GROMACS run-log reader is checked against `gmx energy`: the sample `public/samples/gmx_md.log` is a real 50 ps water-box run (GROMACS 2024.5, inputs in `validation/gromacs_log/`), and all 5,511 values read from the log equal the `.edr` values to the six digits the log prints (`src/lib/formats/gromacsLog.test.ts`). To run the same comparison on your own run: `npm run compare-log -- md.log energy.xvg`.

The readers of the other engines are checked the same way. Every file is read by MDLens and by another reader, and each value must be the same number, not a close one (`npm run compare-engines`; the other readers are in `validation/engines/reference.py` and work on the text of the file alone):

| Engine | Other reader | Files | Values | Different |
|---|---|---|---|---|
| AMBER | `mdoutanalyzer` of AmberTools 24 | 78 pmemd outputs of real projects (72 dynamics, 6 minimisations) and 8 sander runs made for the check (implicit and explicit solvent, NPT, restraints, QM/MM, minimisation) | 1,341,281 | 0 |
| AMBER, TI output | a second reader written for the check | 106 outputs of the [alchemtest](https://github.com/alchemistry/alchemtest) data set and the 3 AMBER files of this repository | 1,603,256 | 0 |
| LAMMPS | `LogFile`, the log reader that comes with LAMMPS | 1,614 logs of the `examples` folder of LAMMPS | 2,510,451 | 323, in 6 logs |
| PLUMED | `plumed.read_as_pandas` | 2,730 reference files of the PLUMED regression tests | 5,398,328 | 778, in 2 files |
| OpenMM | `pandas.read_csv` | 23 state data files (21 of real runs) and 13 written by OpenMM 8.1 with other separators and columns | 53,302 | 0 |
| NAMD | a second reader written for the check | 89 logs: 13 of the NAMD tutorials, 74 from public repositories (NAMD 2.6 to 3.1 alpha) and the 2 of this repository | 310,345 | 0 |
| CHARMM | a second reader written for the check | 9 outputs (7 of real runs, CHARMM c47) | 32,454 | 0 |

What the numbers leave out, and what differed:

- **LAMMPS.** The 323 values were each traced to the other reader: it takes the numeric lines of SHAKE statistics for thermo rows (2 logs), appends a run twice (3 logs) and leaves out a last run that did not finish (1 log). It could not read 35 of the logs at all (MDLens reads 14 of them), and 8,244 values in 60 logs are in tables it does not read, so nothing checks those. The time axis was checked in 1,555 logs, against the Time column where the log has one and otherwise against step × timestep worked out from the other reader's steps: it is the same in 1,547 (in 103 of them after joining runs whose step counter was reset). The other 8 are the 6 logs above and 2 that change their `units` style halfway, for which there is no single time axis (MDLens says so).
- **PLUMED.** The 778 values are in 2 `HILLS` files that change their columns halfway: MDLens shows the larger part and reports how many lines it left out. PLUMED's reader could not read 194 of the 3,213 files with a `#! FIELDS` line (MDLens reads them; nothing checks them), and 285 files hold a single row or a single column, which MDLens does not plot.
- **NAMD and CHARMM.** No reader of the engine itself was at hand. The second reader splits the lines another way (at white space under the `ETITLE` names; into fixed-width fields), so it catches a column read wrongly, but it rests on the same reading of the format. A CHARMM field printed as asterisks did not occur in any file; it is covered by a test written from the format.
- **AMBER.** Not shown, by choice: the MBAR energies of TI output, the soft-core (`SC_`) terms and the breakdown of NMR restraints.
- A column whose values are all the same as another one's (all zero, say) can be lined up with either; the count of equal values does not depend on it.

To run it on your own files (one path per line in `list.txt`): `python validation/engines/reference.py lammps list.txt ref/`, then `npm run compare-engines -- lammps list.txt ref/`. The engines are `amber`, `amber-simple`, `lammps`, `plumed`, `openmm`, `namd` and `charmm`; the first lines of `reference.py` say what each needs.

`validation/messy/` holds damaged files (a LAMMPS run that lost atoms, a truncated log, AMBER fields printed as `*****`, an AMBER TI run that turns to NaN, cut-off NAMD and CHARMM logs, an OpenMM CSV with a restart in the middle, an `.xvg` with a crash message, a GROMACS log that was killed, continued from its checkpoint and killed again, a GROMACS energy file cut inside its last frame, and one with the hole of zeros that a crash leaves, at which `gmx energy` stops). Each must load, and the parser must say what it skipped; see `src/lib/formats/messy.test.ts`.

## Browsers

MDLens is a static page and needs nothing but a current browser. Version 1.0 was run through every sample, joining and splitting a run, copying a figure to the clipboard, the SVG, PNG and CSV exports, the guide and the phone layout in Chrome, Firefox and WebKit (the engine of Safari), with no error in any of them.

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run build      # static site in dist/
```

Utilities:

```bash
npm run check-dir -- ~/simulations                 # parse every MD file under a folder and report problems
npm run render -- out.svg "Temperature" a.log b.csv # render a figure from the command line
npm run samples                                    # regenerate the synthetic files in public/samples
npm run compare-log -- md.log energy.xvg           # GROMACS log against gmx energy output of the same run
npm run compare-edr -- ener.edr energy.xvg         # GROMACS energy file against gmx energy -dp output of the same file
npm run compare-engines -- lammps list.txt ref/    # another engine's files against another reader (see Validation)
```

The parsing, unit and statistics code in `src/lib` has no DOM dependency and is covered by tests; `src/components` is the React UI (Tailwind CSS). Figures are drawn with [Observable Plot](https://observablehq.com/plot/).

```
src/lib/formats/   engine parsers and detection
src/lib/units.ts   unit normalisation and conversion
src/lib/stats.ts   equilibration detection, statistical inefficiency, LTTB downsampling
src/lib/joinRuns.ts   files of one run joined in time order
src/lib/workspace.ts  quantities across files, figure panels
src/lib/figure.ts  SVG figure with stacked panels
src/lib/export.ts  SVG / PNG (with DPI) / CSV export
```

## Roadmap

`.xpm` heat maps (free-energy landscapes, DSSP), free-energy data from the `.edr` blocks, session save/restore.

## Contributing

Files that MDLens reads wrongly are the most useful bug reports; see [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md). Exported SVG and PNG files record the MDLens version that made them.

## How to cite

If MDLens helped with a figure or a number in your work, please cite it; GitHub's "Cite this repository" button reads [CITATION.cff](CITATION.cff). The equilibration method is Chodera's ([*J. Chem. Theory Comput.* 2016, 12, 1799](https://doi.org/10.1021/acs.jctc.5b00784)); please cite that paper too.

## License

[MIT](LICENSE)
