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
