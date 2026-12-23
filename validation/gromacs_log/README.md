# GROMACS run-log reference

How `public/samples/gmx_md.log` and `src/lib/__fixtures__/gromacs_md_energy.xvg` were made
(GROMACS 2024.5, mixed precision). The system is 392 SPC water molecules; the run starts at
200 K and is coupled to 300 K and 1 bar, so the log shows a relaxation followed by a plateau.

```bash
gmx solvate -cs spc216.gro -box 2.3 2.3 2.3 -o box.gro      # 392 molecules; put that number in topol.top
gmx grompp -f em.mdp -c box.gro -p topol.top -o em.tpr
gmx mdrun -deffnm em
gmx grompp -f npt.mdp -c em.gro -p topol.top -o npt.tpr
gmx mdrun -deffnm npt                                       # npt.log is the sample
printf '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n0\n' | gmx energy -f npt.edr -o gromacs_md_energy.xvg
```

Units: time ps, energies kJ/mol, temperature K, pressure bar. In the sample, the lines that
name the machine (executable, data prefix, working directory, process ID, host) were replaced;
nothing else was changed. `validation/messy/gromacs_restarted_cut.log` is the same system with
`nstlog = 200`, killed (`kill -9`) while running, continued with `-cpi`, killed again, and cut
inside its last energy block.

The test `src/lib/formats/gromacsLog.test.ts` compares every value MDLens reads from the log
with the `gmx energy` output: they must agree to the six significant digits the log prints.

## Energy file

`public/samples/gmx_ener.edr` is `npt.edr` of the run above, unchanged (an energy file holds
term names, units and numbers; nothing in it names a machine).
`src/lib/__fixtures__/gromacs_ener_dp.xvg` is all 39 terms of it in full precision:

```bash
seq 1 39 | gmx energy -f npt.edr -o gromacs_ener_dp.xvg -dp
```

Units as the file states them: energies kJ/mol, temperature K, pressure bar, box nm, volume
nm^3, density kg/m^3, time ps. In the xvg, the comment lines that name the machine were
emptied. The test `src/lib/formats/gromacsEdr.test.ts` requires every value MDLens reads from
the `.edr` to equal the xvg in all twelve printed decimals, and to agree with the run log to
the six digits the log prints.

`validation/messy/gromacs_cut.edr` is the energy file of the killed-and-continued run above
(`nstenergy = 200`), without its last 100 bytes: 61 whole frames and part of the 62nd.
`validation/messy/gromacs_hole.edr` is the same file (uncut) with 9,072 bytes set to zero,
from the start of frame 21 to the next 4,096-byte boundary after frame 31. That is the damage
found in a real energy file after a crash: a hole of zeros ending on a block boundary, then
the rest of a frame, then whole frames. `gmx energy` (2024.5) writes the 20 frames before the
hole and does not get past it; MDLens reads those and the 25 frames after it, and the test
requires each of them to be identical to the frame of the same step in the undamaged file.

## Run in three parts

`public/samples/gmx_run.part0001.edr` to `.part0003.edr` are the energy files of a run of the
same system written in three parts of 2 ps (`parts.mdp`: `nstenergy = 50`, a frame every
0.1 ps, 21 frames per file; each part starts on the last frame of the one before).
`src/lib/__fixtures__/gromacs_eneconv_joined.edr` is what `gmx eneconv` makes of them:

```bash
gmx grompp -f parts.mdp -c npt.gro -p topol.top -o run.tpr
gmx mdrun -s run.tpr -deffnm run -noappend
gmx convert-tpr -s run.tpr -extend 2 -o run2.tpr
gmx mdrun -s run2.tpr -deffnm run -cpi run.cpt -noappend
gmx convert-tpr -s run2.tpr -extend 2 -o run3.tpr
gmx mdrun -s run3.tpr -deffnm run -cpi run.cpt -noappend
gmx eneconv -f run.part0001.edr run.part0002.edr run.part0003.edr -o gromacs_eneconv_joined.edr
```

The test `src/lib/joinRuns.test.ts` gives MDLens the three parts out of order and requires the
joined run to equal the `gmx eneconv` file: 61 frames from 0 to 6 ps, 39 terms, every value
identical. In this run the two frames that two files share (2 and 4 ps) are identical in both
files, so it does not show which copy is kept; real runs do, because pressure and virial are
recomputed at a restart. `gmx eneconv` (2024.5) keeps the earlier file's copy (it skips a
frame whose time is not later than the last one written; `src/gromacs/tools/eneconv.cpp`),
and writes a file's frames only up to half a frame spacing after the start of the next file.
MDLens follows both rules; on 96 real runs joined from 757 files its result equals the
`gmx eneconv` output in time and in all 149,900,639 values.

Free-energy blocks were checked on two further 1 ps runs of the same system with
`free-energy = yes`, `separate-dhdl-file = no` and `dh_hist_size` 0 and 20 (blocks of int,
float, double and 64-bit int data in every frame): the energy terms equal `gmx energy -dp`
output in both. Block data of the char and string types is stepped over as the GROMACS source
writes it; no file with such blocks was available to check against.
