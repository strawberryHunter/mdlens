import { Search, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { FigureStudio } from "./components/FigureStudio";
import { FileRail } from "./components/FileRail";
import { Guide } from "./components/Guide";
import { Inspector } from "./components/Inspector";
import { Landing } from "./components/Landing";
import { QuantityCard } from "./components/QuantityCard";
import { StatsTable, type StatsGroup } from "./components/StatsTable";
import { TopBar } from "./components/TopBar";
import { Segmented, Switch, cx, inputClass } from "./components/ui";
import type { FigureSpec } from "./lib/figure";
import { distributionOf, panelToDistribution, panelToFigure } from "./lib/figureData";
import { distributionCsv } from "./lib/export";
import { ACCEPT } from "./lib/formats/detect";
import { skippedNotice, toFileInput } from "./lib/readFiles";
import { readFilesAsync } from "./lib/readFilesClient";
import { summarize, type Summary } from "./lib/stats";
import { autoTimeUnit, dimensionOf } from "./lib/units";
import { buildCatalog, buildPanels, foldsTensor, isTensorComponent, loadFile, longestTimeSpanPs, PALETTE, type CatalogEntry, type Category, type LoadedFile } from "./lib/workspace";
import { PRESETS, useSettings, useTheme } from "./settings";

let nextId = 0;

/** A file as it was given. */
interface Source {
  name: string;
  file: Blob;
}
const CREDIT = `MDLens v${__APP_VERSION__} (https://strawberryhunter.github.io/mdlens/)`;

export default function App() {
  const [files, setFiles] = useState<LoadedFile[]>([]);
  // Latest files, also between renders: loads finish asynchronously and may overlap.
  const filesRef = useRef(files);
  filesRef.current = files;
  // The files behind each run that was joined from several, so that it can be split again.
  // They are references: the bytes stay on disk until they are read once more.
  const joinedFrom = useRef(new Map<string, Source[]>());
  const [busy, setBusy] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [settings, set] = useSettings();
  const [theme, setTheme] = useTheme();
  const [category, setCategory] = useState<"all" | Category>("all");
  const [query, setQuery] = useState("");
  const [showConstant, setShowConstant] = useState(false);
  const [showTensor, setShowTensor] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [guide, setGuide] = useState(() => window.location.hash.startsWith("#guide"));

  // The guide is a page of its own at #guide; files stay loaded while it is open.
  useEffect(() => {
    const onHash = () => {
      const open = window.location.hash.startsWith("#guide");
      setGuide(open);
      if (open && window.location.hash === "#guide") window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!notice) return;
    // Long notices (a hint with a command in it) stay long enough to be read.
    const t = setTimeout(() => setNotice(""), Math.max(4000, notice.length * 70));
    return () => clearTimeout(t);
  }, [notice]);

  const catalog = useMemo(() => buildCatalog(files), [files]);
  // The time unit follows the longest run shown (50 ps in ps, 200 ns in ns) unless one was chosen by hand.
  const units = useMemo(
    () => (settings.timeAuto ? { ...settings.units, time: autoTimeUnit(longestTimeSpanPs(files)) } : settings.units),
    [settings.timeAuto, settings.units, files],
  );
  // A manual range is typed in the time unit on screen; in another unit the same numbers mean another range.
  useEffect(() => {
    if (settings.from !== "" || settings.to !== "") set({ from: "", to: "" });
    // Only a change of the unit clears the range, not typing it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [units.time]);

  /**
   * Reads files and adds them. Files that are consecutive pieces of one run are joined into one;
   * with `split` (the id of such a run) they are read one by one instead and take its place.
   * Says whether anything was added. Throws when a file cannot be read from disk.
   */
  async function load(sources: Source[], split?: string): Promise<boolean> {
    setBusy((b) => b + sources.length);
    try {
      const incoming = await Promise.all(sources.map((s) => toFileInput(s.name, s.file)));
      const results = await readFilesAsync(incoming, { join: split === undefined });
      const joined = results.flatMap((r) => (r.ok && r.parts ? [`${r.parts.length} files into one run (${r.name})`] : []));
      const messages = [joined.length ? `Joined ${joined.join(", ")}` : "", skippedNotice(results.flatMap((r) => (r.ok ? [] : [r])))].filter(Boolean);
      if (messages.length) setNotice(messages.join("\n"));
      const prev = filesRef.current;
      const at = split === undefined ? -1 : prev.findIndex((f) => f.id === split);
      // The run was removed while its files were being read again: there is nothing to replace.
      if (split !== undefined && at < 0) return false;
      // A run that is split gives its colour to its first file; the others take new ones.
      const colour = (i: number) => (at >= 0 && i === 0 ? prev[at].color : PALETTE[(prev.length - (at >= 0 ? 1 : 0) + i) % PALETTE.length]);
      const added = results.flatMap((r, i) => {
        if (!r.ok) return [];
        const file = loadFile(`f${nextId++}`, r.name, r.dataset, colour(i), r.analysis);
        if (!r.parts) return [file];
        joinedFrom.current.set(file.id, r.parts.map((k) => sources[k]));
        return [{ ...file, parts: r.parts.map((k) => sources[k].name) }];
      });
      if (!added.length) return false;
      // Opening files from the guide goes back to the app to show them.
      if (window.location.hash.startsWith("#guide")) window.location.hash = "";
      const next = at >= 0 ? [...prev.slice(0, at), ...added, ...prev.slice(at + 1)] : [...prev, ...added];
      filesRef.current = next;
      setFiles(next);
      // The samples sit below the drop zone: without this the first figure opens scrolled out of view.
      if (!prev.length) window.scrollTo(0, 0);
      // Start with the most informative quantity plotted, so there is a figure right away.
      // A GROMACS minimisation is judged by its potential energy, not by the pressure that comes first otherwise.
      const catalog = buildCatalog(next);
      const minimisation = added.every((f) => f.dataset.engine === "GROMACS" && f.dataset.xName === "Step");
      const first = (minimisation ? catalog.find((e) => e.name === "Potential energy" && !e.constant) : undefined) ?? catalog.find((e) => !e.constant);
      if (first) setSelected((sel) => (sel.length ? sel : [first.key]));
      return true;
    } finally {
      setBusy((b) => b - sources.length);
    }
  }

  /** Shows the files of a joined run one by one again. */
  async function splitRun(id: string) {
    const sources = joinedFrom.current.get(id);
    if (!sources) return;
    // Taken out while the files are read, so that a second click does nothing; put back if the run stays.
    joinedFrom.current.delete(id);
    let done = false;
    try {
      done = await load(sources, id);
    } catch (err) {
      console.error("Failed to read the files of a joined run again", err);
      setNotice(`Could not read the files again (${(err as Error).message}). Add them again to see them one by one.`);
    }
    if (!done && filesRef.current.some((f) => f.id === id)) joinedFrom.current.set(id, sources);
  }

  async function loadFileList(list: FileList | null) {
    if (!list?.length) return;
    try {
      await load([...list].map((file) => ({ name: file.name, file })));
    } catch (err) {
      console.error("Failed to read files", err);
      setNotice(`Could not read the files: ${(err as Error).message}`);
    }
  }

  async function loadSamples(names: string[]) {
    const base = import.meta.env.BASE_URL;
    try {
      const fetched = await Promise.all(
        names.map(async (name) => {
          const res = await fetch(`${base}samples/${name}`);
          if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
          return { name, file: await res.blob() };
        }),
      );
      await load(fetched);
    } catch (err) {
      console.error("Failed to load samples", err);
      setNotice(`Could not load the sample files: ${(err as Error).message}`);
    }
  }

  function reset() {
    joinedFrom.current.clear();
    setFiles([]);
    setSelected([]);
  }

  function toggle(key: string) {
    setSelected((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]));
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    loadFileList(e.dataTransfer.files);
  }

  // Panels for the figure, in display units.
  const liveSelected = selected.filter((k) => catalog.some((e) => e.key === k));
  const { panels, xLabel: autoXLabel, xIsTime, excluded } = useMemo(
    () => buildPanels(liveSelected, catalog, files, units, settings.merge),
    // liveSelected is derived from selected and catalog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected, catalog, files, units, settings.merge],
  );
  const firstVisible = files.find((f) => f.visible);
  const timeUnit = xIsTime ? units.time : null;

  const xExtent = useMemo((): [number, number] | null => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of panels) {
      for (const s of p.series) {
        for (const v of s.x) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    return lo <= hi ? [lo, hi] : null;
  }, [panels]);

  const manual = settings.region === "manual";
  const from = settings.from === "" ? -Infinity : Number(settings.from);
  const to = settings.to === "" ? Infinity : Number(settings.to);

  const summaries = useMemo(() => {
    const map = new Map<string, Summary>();
    for (const p of panels) {
      for (const s of p.series) map.set(s.id, manual ? summarize(s.x, s.y, { from, to }) : s.summary);
    }
    return map;
  }, [panels, manual, from, to]);

  const { spec, aggregateFailed } = useMemo(() => {
    let failed = false;
    const distribution = settings.view === "distribution";
    const figurePanels = panels.map((p) => {
      if (distribution) {
        return panelToDistribution(p, settings.yLabels[p.id] || p.yLabel, {
          summaries,
          range: manual ? { from, to } : null,
          showHistogram: settings.showRaw,
        });
      }
      const { figure, aggregateFailed } = panelToFigure(p, settings.yLabels[p.id] || p.yLabel, {
        smooth: settings.smooth,
        showRaw: settings.showRaw,
        aggregate: settings.aggregate,
        fullRes: settings.fullRes,
        markEquilibration: !manual && settings.markEquilibration,
        summaries,
      });
      failed ||= aggregateFailed;
      return figure;
    });
    const spec: FigureSpec = {
      widthIn: settings.widthIn,
      heightIn: settings.heightIn,
      fontPt: settings.fontPt,
      lineWidthPt: settings.lineWidthPt,
      xLabel: settings.xLabel || autoXLabel,
      title: settings.title,
      panels: figurePanels,
      highlight: !distribution && manual && settings.shade && xExtent ? [Math.max(from, xExtent[0]), Math.min(to, xExtent[1])] : null,
      yFromZero: settings.yFromZero,
      frame: settings.frame,
      grid: settings.grid,
      legend: settings.legend,
      panelLabels: settings.panelLabels,
      independentX: distribution,
      credit: CREDIT,
    };
    return { spec, aggregateFailed: failed };
  }, [panels, settings, summaries, autoXLabel, manual, xExtent, from, to]);

  const statsGroups: StatsGroup[] = panels.map((p) => ({
    id: p.id,
    label: settings.yLabels[p.id] || p.yLabel,
    unit: p.unit,
    rows: p.series.map((s) => ({ id: s.id, name: s.name, color: s.color, summary: summaries.get(s.id) ?? s.summary })),
  }));

  // Overview cards, each with its own single-quantity panel.
  const cards = useMemo(
    () =>
      catalog.map((entry) => ({
        entry,
        panel: buildPanels([entry.key], catalog, files, units, false).panels[0],
      })),
    [catalog, files, units],
  );
  // The 18 virial and pressure components of an energy file are folded away like constants, each behind a switch.
  const tensorCount = foldsTensor(catalog) ? catalog.filter((e) => isTensorComponent(e.name)).length : 0;
  const folded = (e: CatalogEntry) => (e.constant && !showConstant) || (tensorCount > 0 && !showTensor && isTensorComponent(e.name));
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0, thermo: 0, energy: 0, structure: 0, other: 0 };
    for (const e of catalog) {
      if (folded(e)) continue;
      c.all++;
      c[e.category]++;
    }
    return c;
    // folded depends on exactly these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, showConstant, showTensor, tensorCount]);
  const constantCount = catalog.filter((e) => e.constant).length;
  const searched = query.trim().toLowerCase();
  // A name typed into the filter finds a card that is folded away, too.
  const visibleCards = cards.filter(
    ({ entry }) =>
      (searched !== "" || !folded(entry)) &&
      (category === "all" || entry.category === category) &&
      entry.name.toLowerCase().includes(searched),
  );

  const presetId = PRESETS.find((p) => p.widthIn === settings.widthIn && p.heightIn === settings.heightIn && p.fontPt === settings.fontPt)?.id ?? "custom";
  const baseName = (firstVisible?.label ?? "figure").replace(/[^\w.-]+/g, "_");

  function copyText(text: string) {
    navigator.clipboard.writeText(text).then(
      () => setNotice(`Copied “${text}”`),
      () => setNotice("Clipboard is not available."),
    );
  }

  return (
    <div
      className="min-h-screen"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <TopBar theme={theme} onTheme={setTheme} onOpen={() => inputRef.current?.click()} onHome={() => {
          reset();
          if (guide) window.location.hash = "";
        }}
      />
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          loadFileList(e.target.files);
          e.target.value = "";
        }}
      />

      {guide ? (
        <Guide onBack={() => (window.location.hash = "")} />
      ) : files.length === 0 ? (
        <Landing onBrowse={() => inputRef.current?.click()} onSample={loadSamples} />
      ) : (
        <div
          className={cx(
            "mx-auto grid max-w-[1800px] items-start gap-4 p-4",
            panels.length ? "lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)_300px]" : "lg:grid-cols-[260px_minmax(0,1fr)]",
          )}
        >
          <FileRail
            className="lg:sticky lg:top-[72px]"
            files={files}
            onUpdate={(id, patch) => setFiles((fs) => fs.map((f) => (f.id === id ? { ...f, ...patch } : f)))}
            onRemove={(id) => {
              joinedFrom.current.delete(id);
              setFiles((fs) => fs.filter((f) => f.id !== id));
            }}
            onSplit={splitRun}
            onAdd={() => inputRef.current?.click()}
            onClear={reset}
          />

          <main className="min-w-0 space-y-4">
            {panels.length > 0 && (
              <>
                <FigureStudio
                  spec={spec}
                  panels={panels}
                  presetId={presetId}
                  view={settings.view}
                  onView={(view) => set({ view })}
                  onPreset={(id) => {
                    const p = PRESETS.find((x) => x.id === id);
                    if (p) set({ widthIn: p.widthIn, heightIn: p.heightIn, fontPt: p.fontPt, lineWidthPt: p.lineWidthPt });
                  }}
                  onRemovePanel={(id) => setSelected((s) => s.filter((k) => !id.split("+").includes(k)))}
                  baseName={baseName}
                  aggregateFailed={aggregateFailed}
                  excluded={excluded}
                  software={CREDIT}
                  distributionCsv={() =>
                    distributionCsv(
                      panels.map((p) => ({
                        quantity: settings.yLabels[p.id] || p.yLabel,
                        series: distributionOf(p, { summaries, range: manual ? { from, to } : null }),
                      })),
                    )
                  }
                  notify={setNotice}
                />
                <StatsTable groups={statsGroups} timeUnit={timeUnit} manual={manual} onCopy={copyText} />
              </>
            )}

            <section>
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <div className="mr-auto">
                  <h2 className="text-[15px] font-semibold tracking-tight text-ink">Quantities</h2>
                  <p className="text-[12px] text-muted">Click a card to add it to the figure. Cards show the production mean ± SE.</p>
                </div>
                <div className="relative w-full sm:w-52">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                  <input className={cx(inputClass, "pl-8")} placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} />
                </div>
                <Segmented
                  value={category}
                  onChange={setCategory}
                  className="w-full sm:w-auto"
                  options={(["all", "thermo", "energy", "structure", "other"] as const)
                    .filter((c) => c === "all" || counts[c] > 0)
                    .map((c) => ({ value: c, label: `${c[0].toUpperCase()}${c.slice(1)} ${counts[c]}` }))}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4 min-[1400px]:grid-cols-3">
                {visibleCards.map(({ entry, panel }) => (
                  <QuantityCard
                    key={entry.key}
                    entry={entry}
                    panel={panel}
                    order={liveSelected.indexOf(entry.key) + 1}
                    timeUnit={panel.series[0] && files.find((f) => f.id === panel.series[0].fileId && dimensionOf(f.dataset.xUnit) === "time") ? units.time : null}
                    onToggle={() => toggle(entry.key)}
                  />
                ))}
              </div>
              {visibleCards.length === 0 && (
                <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-[13px] text-muted">
                  {query.trim() ? `No quantity matches “${query.trim()}”.` : "No quantity to show here."}
                </p>
              )}
              {(tensorCount > 0 || constantCount > 0) && (
                <div className="mt-3 max-w-sm">
                  {tensorCount > 0 && <Switch label={`Show ${tensorCount} tensor components (Vir-XX … Pres-ZZ)`} checked={showTensor} onChange={setShowTensor} />}
                  {constantCount > 0 && (
                    <Switch label={`Show ${constantCount} constant ${constantCount === 1 ? "quantity" : "quantities"}`} checked={showConstant} onChange={setShowConstant} />
                  )}
                </div>
              )}
            </section>
          </main>

          {panels.length > 0 && (
            <Inspector
              className="lg:col-span-2 xl:sticky xl:top-[72px] xl:col-span-1 xl:max-h-[calc(100vh-88px)] xl:overflow-y-auto"
              settings={settings}
              set={set}
              panels={panels}
              autoXLabel={autoXLabel}
              xExtent={xExtent}
              timeUnit={timeUnit}
            />
          )}
        </div>
      )}

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-bg/70 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-accent bg-surface px-16 py-12 shadow-lift">
            <Upload className="size-6 text-accent" />
            <span className="text-lg font-semibold text-ink">Drop to add files</span>
            <span className="text-[13px] text-muted">GROMACS · NAMD · OpenMM · CHARMM · LAMMPS · AMBER</span>
          </div>
        </div>
      )}
      {busy > 0 && (
        <div role="status" className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-[13px] text-bg shadow-lift">
          <span className="size-3.5 animate-spin rounded-full border-2 border-bg/30 border-t-bg" />
          Reading {busy} {busy === 1 ? "file" : "files"}…
        </div>
      )}
      {notice && busy === 0 && (
        // Centred by the wrapper: the fade-up animation ends with "transform: none", which would undo a translate.
        <div role="status" className="pointer-events-none fixed inset-x-4 bottom-6 z-50 flex justify-center">
          <button
            type="button"
            onClick={() => setNotice("")}
            title="Dismiss"
            className="pointer-events-auto max-w-full animate-fade-up whitespace-pre-line rounded-xl bg-ink px-4 py-2.5 text-left text-[13px] leading-relaxed text-bg shadow-lift [overflow-wrap:anywhere]"
          >
            {notice}
          </button>
        </div>
      )}
    </div>
  );
}
