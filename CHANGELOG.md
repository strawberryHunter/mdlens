# Changelog

## v0.6.0 — 2026-12-23

### Added
- The files of one run are joined into one series when they are dropped together: a run continued into `md.part0002.edr`, `step5_1` … `step5_10`, or restarted from a checkpoint after its job was killed. MDLens works out the time order from the files (names do not matter), keeps every frame once and computes the statistics over the whole run. Two files are joined when they hold the same quantities at the same frame spacing, the second starts within the first or right after it, and no other file could take its place; replicas dropped together are told apart by the state each piece starts from, and when that leaves a choice nothing is joined. Works for any time series (energy files, logs, `.xvg`, …).
- Frames that two files hold are resolved as `gmx eneconv` (GROMACS 2024.5) does it: the frame a continuation starts on comes from the earlier file, and what a file wrote after the time the next one restarts from is replaced by the next file's frames. An orange note under the run says which files were joined and how many frames this concerned.
- A joined run has a **Split into … files** button in the file list, which shows its files one by one again.
- Checked against `gmx eneconv`: a run in three parts in the test suite (2,379 values, identical) and, before release, 96 real runs joined from 757 energy files (2 to 20 files each, 8 of them restarted before the end of a file): time and all 149,900,639 values equal the `gmx eneconv` output; every run came out in the order of the numbers in its file names.
- A run in three parts among the samples.

### Changed
- **Statistics of files dropped together can change**: pieces of one run that used to be analysed one by one (each with its own equilibration and mean) are now analysed as one run. Use **Split** to get the per-file numbers.

## v0.5.0 — 2026-12-23

### Added
- GROMACS energy files (`.edr`) are read directly, in the browser, with no `gmx energy` step: every term mdrun saved (energies in kJ/mol, temperature in K, pressure in bar, box in nm, volume in nm³, density in kg/m³, the pressure and virial tensors) at `nstenergy` intervals, with the units the file states. File versions 2 to 5 (GROMACS 4.0 to 2025), single and double precision. Minimisations are plotted against the step. Free-energy and restraint blocks are stepped over; their data is not shown yet. Energy files from before GROMACS 4.0 (no version number) are refused with a message.
- Checked against `gmx energy -dp`: 19,539 values of a real run in the test suite and, before release, 205,589,154 values in 2,284 further files (file versions 2 to 5), none different (double-precision files compared after rounding to single precision, as the mixed-precision `gmx` prints them).
- A damaged energy file is read as far as its frames are whole: a frame cut off at the end is left out, and bytes that are not a frame (the hole of zeros a crash can leave, at which `gmx energy` stops) are skipped up to the next frame. Both are reported with counts.
- The energy file of the sample run among the samples, and `npm run compare-edr` to compare an energy file with `gmx energy -dp` output. `npm run check-dir` reads `.edr` files too.

### Changed
- The message for other binary GROMACS files (`.xtc`, `.trr`, `.tpr`, `.cpt`, `.tng`) names the energy file as something MDLens reads.

### Fixed
- Choosing a sample that sits below the fold no longer opens the figure scrolled out of view.

## v0.4.0 — 2026-12-22

### Added
- GROMACS run logs (`md.log`) are read directly: every energy term, temperature and pressure at `nstlog` intervals, with no `gmx energy` step. Minimisation logs are plotted against the step. Checked against `gmx energy` on a real run in the test suite (5,511 values) and, before release, on seven further runs from GROMACS 2023.3 to 2025.2 (md, sd and steep integrators; 191,120 values): all equal to the six digits the log prints.
- A real GROMACS run log among the samples, and `npm run compare-log` to compare a log with `gmx energy` output.
- `CITATION.cff` and a "How to cite" section.

### Changed
- Units of `gmx energy` terms in files that mix units are taken from the term name: `Constr. rmsd` has no unit (was kJ/mol), `Pres-XX` … are in bar, `T-group` in K, `Lamb-group` has no unit. Values are unchanged; only the unit label and therefore which terms overlay.
- A quantity that never changes in one file (AMBER prints `PRESS = 0.0` in an NVT run) is counted as constant on its card instead of "equilibrated".

### Fixed
- Dropping a binary GROMACS file (`.edr`, `.xtc`, `.trr`, `.tpr`, `.cpt`, `.tng`) says what to drop instead; the file is no longer read into memory first.
- The top bar fits a phone screen.

## v0.3.0 — 2026-10-12

First tagged release.

### Added
- Blocking standard error (Flyvbjerg–Petersen, Wolff/Lee block size) next to the autocorrelation-corrected SE; flagged when the two disagree by more than 2×.
- Distribution view: histogram (numpy `bins="auto"`) and Gaussian KDE (Scott's rule) of the production region, each panel with its own x axis. CSV export of the distributions.
- Guide page (`#guide`) and a demo GIF in the README.
- Exported SVG (`<desc>`) and PNG (`tEXt` Software) record the MDLens version that made them.
- Contributing guide, issue templates and a pull-request checklist.

### Changed
- Files are parsed and analysed in a Web Worker, so large logs no longer freeze the page.
- Equilibration detection tries every frame as a start for runs of up to 2000 frames and reproduces pymbar's `detect_equilibration`.

### Fixed
- Figures with mixed x axes (time and steps) now keep only one kind, with a warning.
- Runs whose temperature turns NaN are flagged as unstable; later frames are left out of the statistics.
- AMBER: `DV/DL` is read as dV/dλ; TI output is read once per step.
- Long y labels no longer overlap panel letters; unit selectors have correct accessible names.

## v0.2 — 2026-10-12

Multi-engine dashboard: GROMACS, NAMD, OpenMM, CHARMM, LAMMPS, AMBER and PLUMED detection, unit conversion across engines, equilibration detection (Chodera 2016), autocorrelation-corrected errors, stacked figures, validation against pymbar.

## v0.1 — 2026-10-12

GROMACS `.xvg` plotter with replica mean ± SD, unit conversion and publication export.
