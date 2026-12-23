# Changelog

## v1.1.0 — 2026-12-23

The readers of the engines other than GROMACS were checked the way the GROMACS readers had been: every value next to another reader, on the public example and test files of each engine and on real runs (README, "Validation": 11.2 million values). This release fixes what that turned up.

### Added
- **LAMMPS `thermo_style multi` and `yaml`** are read. A log in the multi style used to show no data (26 of the 1,675 example logs that come with LAMMPS).
- **AMBER minimisations** are read: the energy, the RMS and the largest gradient and every energy term, against the step. Such a file used to be taken for a table without names.
- LAMMPS `units micro` and `nano` are labelled, with their default timestep.
- `npm run compare-engines` with `validation/engines/reference.py` repeats the comparison on your own files.

### Fixed
- **LAMMPS: the rows after other output inside a run were lost.** SHAKE statistics or a `fix print` line ended the table. Such lines are now stepped over, and a note says how many.
- **LAMMPS: the time axis when the timestep changes between runs.** The last `timestep` of the log was applied to every run. Each run now goes on from the time at which the run before it ended, in steps of its own timestep, as LAMMPS itself counts time. The time axis of such a log changes; a note names the timesteps.
- LAMMPS: a table whose column names hold characters such as `#` or `<` showed no data. A log that changes its `units` style halfway now says so.
- **PLUMED: rows that hold `nan` or `inf` were dropped**, so a free-energy grid with empty bins lost rows or showed no data. They are kept and shown as gaps.
- PLUMED: a file with two `#! FIELDS` lines of different width lost its column names.
- **OpenMM: files written with a separator other than a comma or a tab** (`;`, `|`, a space) showed no data or lost their names. A file without a time column is now plotted against the step, and one with neither against the frame number; the first quantity used to be taken for the x axis.
- AMBER: `UB` and `IMP`, the terms of a CHARMM force field, are named Urey–Bradley and Improper.
- NAMD: `nan` or `inf` in an `ENERGY:` line moved the values after it one column to the left. CHARMM: a field printed as asterisks did the same. Both are now gaps in their own column, and a note counts them.

### Changes to values
- LAMMPS logs with other output between thermo rows now give all their rows, so the statistics of such a file cover the whole run instead of its first rows.
- The two x-axis changes above (LAMMPS with a changing timestep, OpenMM without a time column). Nothing else about values, units or statistics changes, and GROMACS files are read as before.

## v1.0.1 — 2026-12-23

### Changed
- The components of the virial and pressure tensors in a GROMACS energy file (`Vir-XX` … `Pres-ZZ`, 18 of the 38 cards of the sample) are folded away, so the overview of an energy file is about half as long. A switch under the cards shows them, and typing a name into the filter (`Pres-ZZ`) finds a folded card, a constant one included. They are folded only when a whole tensor is there next to other quantities: a few components picked by hand with `gmx energy` stay in view. Nothing about the values changes, and a component that is plotted stays plotted.

### Checked
- Copying a figure to the clipboard in Chrome, Firefox and WebKit (the engine of Safari): the copy succeeds in all three, and the PNG was read back from the clipboard where the browser lets a page do that (Chrome and Firefox).

### Maintenance
- The build and deploy workflow uses the current versions of its actions and Node.js 22; the old ones ran with a deprecation warning.

## v1.0.0 — 2026-12-23

The first release without the "beta" label. Nothing new is read; what was there was gone through screen by screen, in three browsers.

### Changed
- **Time is shown in the unit that fits the run.** A 50 ps equilibration used to read `Equilibrated at 0.0178 ns` on an axis from 0.00 to 0.05 ns; it now reads `17.8 ps` on an axis from 0 to 50 ps. The unit is the largest one in which the longest run shown is at least 1 long (fs, ps, ns, µs). Only the display changes: values, production regions and statistics are the same, and exported figures and CSV files carry the unit shown. A unit picked in the inspector is kept; **Auto** goes back. Settings saved by an earlier version start in Auto.
- The length of each file in the file list is stated in the unit that fits that file (`50 ps`, `200 ns`), whatever unit the figure uses.
- A joined run takes one grey line in the file list, `3 files joined`, which opens the description, with **Split** next to it. It used to be a long orange note, which read like a warning. Frames replaced after a restart from an earlier checkpoint are still reported in orange, now as a note of their own.
- Files that were not read are listed one per line, the first four by name; the message closes on a click. An empty file is called empty instead of "no data recognised".
- On a phone, values in the statistics table stay on one line (the table scrolls sideways), the button that removes a file is visible without hovering, and the version label no longer wraps.
- The page has a title that says what it is and a preview picture for links shared in chat and forum posts. The picture in the README is a current screenshot.

### Fixed
- `1 quantities` in the file list, `All 2 equilibrated` on a card (now `Both equilibrated`).
- The guide's contents list lacked "A run in several files"; the guide now also says what to do when files of one run stay separate.
- A filter that matches nothing left an empty space; it now says so.

### Checked
- Every sample, joining and splitting, the exports, the guide and the phone layout in Chrome, Firefox and WebKit (the engine of Safari): no error. Safari and Firefox had not been looked at before.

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
