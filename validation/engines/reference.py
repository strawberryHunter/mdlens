#!/usr/bin/env python3
"""Reads MD output files with a reader that is not MDLens and writes what it read as JSON.

`npm run compare-engines` then compares these files with what MDLens reads.

    python reference.py <engine> <list.txt> <outdir>

<list.txt> holds one path per line; the result for line i is <outdir>/<i>.json.

engine   reader
amber    AmberTools' own reader, mdoutanalyzer.mdout.AmberMdout (run with AmberTools' python)
amber-perl  AmberTools' process_mdout.perl: eight terms a file; not for TI runs, where it
         takes the fluctuation block of the second region for a frame
amber-simple  a separate small reader, for TI runs
lammps   LAMMPS' own reader, lammps.formats.LogFile; LAMMPS_FORMATS must point to
         python/lammps/formats.py of a LAMMPS source tree (needs PyYAML for yaml thermo output)
plumed   PLUMED's own reader, plumed.read_as_pandas
openmm   pandas.read_csv on the table of a StateDataReporter file
namd     ENERGY: lines split at white space, under the names of the first ETITLE: line
charmm   DYNA> lines cut into their fixed-width fields, under the names of the DYNA ...: lines

Every reader works on the text of the file alone; none shares code with MDLens.
"""
import csv
import importlib.util
import io
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import warnings


def clean(value):
    """JSON has no NaN or infinity: they are written as strings."""
    v = float(value)
    if math.isfinite(v):
        return v
    return "nan" if math.isnan(v) else ("inf" if v > 0 else "-inf")


def amber(path):
    from mdoutanalyzer.mdout import AmberMdout

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        mdout = AmberMdout(path)
    with open(path, encoding="latin-1") as f:
        text = f.read()
    columns = [[key, [clean(v) for v in values]] for key, values in mdout.data.items()]
    return {
        "columns": columns,
        "x": "TIME(PS)",
        "info": {
            "minimisation": bool(mdout.is_min),
            # mdoutanalyzer skips the "| TI region" lines, so a TI file comes out with the
            # frames of both regions in turn.
            "tiRegions": len(set(re.findall(r"^\|\s*TI region\s+(\d+)\s*$", text, re.M))),
            "warnings": [str(w.message) for w in caught],
        },
    }


def amber_simple(path):
    """A separate small reader for mdout, for the files neither AmberTools reader gets through
    whole (TI runs: mdoutanalyzer stops after the frames it expected for one region and does not
    finish on soft-core output; process_mdout.perl takes a fluctuation block for a frame).
    A frame starts at an "NSTEP =" line and holds "NAME = value" pairs up to the next line of
    dashes. Averages and fluctuation blocks are passed over; of a TI run, region 1 is read."""
    frames, order = [], []
    region, skip, frame = 1, False, None
    with open(path, encoding="latin-1") as f:
        for line in f:
            if "A V E R A G E S" in line or "F L U C T U A T I O N S" in line:
                skip, frame = True, None
                continue
            marked = re.match(r"\|\s*TI region\s+(\d+)\s*$", line)
            if marked:
                region = int(marked.group(1))
                continue
            if line.strip().startswith("-" * 20):
                frame = None
                continue
            if "NSTEP" in line and "TIME(PS)" in line and "=" in line:
                if skip or region != 1:
                    skip, frame = False, None
                    continue
                frame = {}
                frames.append(frame)
            if frame is None:
                continue
            # Cut at every "=": the value is the first word after it, the name what stands
            # before it once the value of the pair before has been taken off.
            parts = line.rstrip("\n").split("=")
            for i in range(len(parts) - 1):
                name = parts[i] if i == 0 else parts[i].strip().split(None, 1)[1] if len(parts[i].split()) > 1 else ""
                words = parts[i + 1].split()
                if not name.strip() or not words:
                    continue
                value = float("nan") if "*" in words[0] else float(words[0])
                frame[name.strip()] = value
                if name.strip() not in order:
                    order.append(name.strip())
    columns = [[name, [clean(frame.get(name, float("nan"))) for frame in frames]] for name in order]
    return {"columns": columns, "x": "TIME(PS)", "info": {"tiRegions": 1}}


def amber_perl(path):
    """process_mdout.perl, the script AmberTools ships for this job. It writes one summary.<TERM>
    file per term, keyed by the time, so of the frames a TI run prints twice (once per region)
    it keeps the last one: the terms that differ between regions are left out for such a file."""
    script = os.environ.get("PROCESS_MDOUT") or shutil.which("process_mdout.perl") or os.path.join(sys.prefix, "bin", "process_mdout.perl")
    names = {"TEMP": "TEMP(K)", "PRES": "PRESS", "ETOT": "Etot", "EKTOT": "EKtot", "EPTOT": "EPtot", "EKCMT": "EKCMT", "DENSITY": "Density", "VOLUME": "VOLUME"}
    with open(path, encoding="latin-1") as f:
        regions = len(set(re.findall(r"^\|\s*TI region\s+(\d+)\s*$", f.read(), re.M)))
    if regions > 1:
        for term in ("ETOT", "EKTOT", "EKCMT"):
            del names[term]
    columns, times = [], None
    with tempfile.TemporaryDirectory() as work:
        subprocess.run(["perl", script, os.path.abspath(path)], cwd=work, check=True, stdout=subprocess.DEVNULL)
        for term, name in names.items():
            with open(os.path.join(work, f"summary.{term}"), encoding="latin-1") as f:
                rows = [line.split() for line in f if len(line.split()) == 2]
            if not rows:
                continue
            if times is None:
                times = [clean(t) for t, _ in rows]
                columns.append(["TIME(PS)", times])
            columns.append([name, [clean(v) for _, v in rows]])
    return {"columns": columns, "x": "TIME(PS)", "info": {"tiRegions": 1, "regionsInFile": regions}}


def lammps(path):
    spec = importlib.util.spec_from_file_location("lammps_formats", os.environ["LAMMPS_FORMATS"])
    formats = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(formats)
    log = formats.LogFile(path)

    # The timestep in force when each run ended, read here because LogFile does not keep it.
    defaults = {"real": 1.0, "metal": 0.001, "si": 1e-8, "cgs": 1e-8, "electron": 0.001, "lj": 0.005, "micro": 2.0, "nano": 0.00045}
    units, dt, explicit, timesteps = "lj", None, False, []
    with open(path, encoding="utf-8") as f:
        for line in f:
            words = line.split()
            if len(words) >= 2 and words[0] == "units" and words[1] in defaults:
                units = words[1]
                if not explicit:
                    dt = None
            elif len(words) >= 2 and words[0] == "timestep":
                try:
                    dt, explicit = float(words[1]), True
                except ValueError:
                    pass
            elif line.startswith("Loop time of"):
                timesteps.append(dt if dt is not None else defaults[units])
    return {
        "runs": [[[key, [clean(v) for v in values]] for key, values in run.items()] for run in log.runs],
        "info": {"units": units, "timesteps": timesteps, "errors": len(log.errors)},
    }


def plumed(path):
    import pandas
    import plumed as plumed_module

    # read_as_pandas calls pandas.read_csv with pandas' default number parser, which is fast but
    # can be off in the last digit. It is told to parse exactly; nothing else is changed.
    if not getattr(pandas.read_csv, "exact", False):
        read_csv = pandas.read_csv

        def exact_read_csv(*args, **kwargs):
            return read_csv(*args, **{**kwargs, "float_precision": "round_trip"})

        exact_read_csv.exact = True
        pandas.read_csv = exact_read_csv
    table = plumed_module.read_as_pandas(path)
    return {
        "columns": [[str(name), [clean(v) for v in table[name].tolist()]] for name in table.columns],
        "x": "time" if "time" in table.columns else str(table.columns[0]),
        "info": {},
    }


def openmm(path):
    import pandas

    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    headers = [i for i, line in enumerate(lines) if line.startswith('#"')]
    if not headers:
        raise ValueError("no StateDataReporter header line")
    header = lines[headers[0]]
    separator = re.match(r'#"[^"]*"(.)', header).group(1)
    names = next(csv.reader([header[1:]], delimiter=separator, quotechar='"'))
    after = [line for line in lines[headers[0] + 1:] if line.strip() and not line.startswith('#"')]
    rows = [line for line in after if len(line.split(separator)) == len(names)]
    # pandas' default number parser is fast but can be off in the last digit; "round_trip" is exact.
    table = pandas.read_csv(io.StringIO("\n".join(rows)), sep=separator, header=None, names=names, float_precision="round_trip")
    columns, text_columns = [], []
    for name in names:
        values = table[name]
        if not pandas.api.types.is_numeric_dtype(values):
            # "--" before the first speed estimate, "0.8%" progress, "1:16" time remaining.
            text_columns.append(name)
            values = pandas.to_numeric(values.astype(str).str.rstrip("%"), errors="coerce")
        columns.append([name, [clean(v) for v in values.tolist()]])
    time = [name for name in names if name.startswith("Time (")]
    return {
        "columns": columns,
        "x": time[0] if time else ("Step" if "Step" in names else None),
        "info": {"headers": len(headers), "otherLines": len(after) - len(rows), "textColumns": text_columns},
    }


def namd(path):
    titles, variants, timestep, rows, before = None, set(), None, [], 0
    with open(path, encoding="latin-1") as f:
        for line in f:
            if line.startswith("ETITLE:"):
                names = line.split()[1:]
                variants.add(tuple(names))
                titles = titles or names
            elif line.startswith("ENERGY:"):
                if titles is None:
                    before += 1
                else:
                    rows.append([float(word) for word in line.split()[1:]])
            elif timestep is None and line.startswith("Info: TIMESTEP"):
                timestep = float(line.split()[2])
    if titles is None:
        raise ValueError("no ETITLE: line")
    columns = [[name, [clean(row[j]) if j < len(row) else "nan" for row in rows]] for j, name in enumerate(titles)]
    # NAMD counts steps; the time in ps is the step times the timestep in fs.
    time = [clean(row[0] * timestep / 1000) if timestep else clean(row[0]) for row in rows]
    columns.append(["time", time])
    return {"columns": columns, "x": "time", "info": {"titleVariants": len(variants), "energyLinesBeforeTitle": before}}


def charmm(path):
    FIRST, WIDTH = 14, 13  # "DYNA>" and the step fill 14 characters, every other field 13
    headers, frames, order = {}, [], []
    overflow = 0
    with open(path, encoding="latin-1") as f:
        for line in f:
            line = line.rstrip("\n")
            named = re.match(r"DYNA ([A-Z]+):", line)
            if named:
                headers[named.group(1)] = line[len(named.group(0)):].split()
                continue
            data = re.match(r"DYNA(?: ([A-Z]+))?>", line)
            if not data:
                continue
            group = data.group(1) or "DYN"
            if group not in headers:
                continue
            fields = [line[i:i + WIDTH] for i in range(FIRST, len(line), WIDTH)]
            names = headers[group]
            if group == "DYN":
                frames.append({})
                fields = [line[len(data.group(0)):FIRST]] + fields
            if not frames:
                continue
            for name, field in zip(names, fields):
                key = name if group == "DYN" else f"{group}:{name}"
                if "*" in field:
                    overflow += 1
                    value = float("nan")
                else:
                    value = float(field)
                frames[-1][key] = value
                if key not in order:
                    order.append(key)
    columns = [[key, [clean(frame.get(key, float("nan"))) for frame in frames]] for key in order]
    return {"columns": columns, "x": "Time", "info": {"overflowFields": overflow}}


def give_up(signum, frame):
    raise TimeoutError("the reference reader did not finish in time")


READERS = {"amber": amber, "amber-perl": amber_perl, "amber-simple": amber_simple, "lammps": lammps, "plumed": plumed, "openmm": openmm, "namd": namd, "charmm": charmm}


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in READERS:
        sys.exit(__doc__)
    engine, list_path, outdir = sys.argv[1:]
    with open(list_path, encoding="utf-8") as f:
        paths = [line.rstrip("\n") for line in f if line.strip()]
    os.makedirs(outdir, exist_ok=True)
    failed = 0
    # REFERENCE_TIMEOUT=<seconds> gives up on a file the reference reader does not finish.
    limit = int(os.environ.get("REFERENCE_TIMEOUT", "0"))
    if limit:
        signal.signal(signal.SIGALRM, give_up)
    for i, path in enumerate(paths):
        try:
            signal.alarm(limit)
            result = READERS[engine](path)
            signal.alarm(0)
        except Exception as error:  # the reader's own failure is a result too: it is written down
            result = {"error": f"{type(error).__name__}: {error}"}
            failed += 1
        with open(os.path.join(outdir, f"{i}.json"), "w", encoding="utf-8") as f:
            json.dump(result, f, allow_nan=False)
    print(f"{engine}: {len(paths)} files read by the reference reader, {failed} it could not read")


if __name__ == "__main__":
    main()
