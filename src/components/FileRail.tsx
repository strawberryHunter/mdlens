import { ChevronRight, Eye, EyeOff, Info, Plus, X } from "lucide-react";
import { spanLabel, type LoadedFile } from "../lib/workspace";
import { Card, EngineBadge, IconButton, cx } from "./ui";

export function FileRail({
  files,
  onUpdate,
  onRemove,
  onSplit,
  onAdd,
  onClear,
  className,
}: {
  files: LoadedFile[];
  onUpdate: (id: string, patch: Partial<LoadedFile>) => void;
  onRemove: (id: string) => void;
  /** Shows the files of a joined run one by one again. */
  onSplit: (id: string) => void;
  onAdd: () => void;
  onClear: () => void;
  className?: string;
}) {
  return (
    <Card className={cx("p-2", className)}>
      <div className="flex items-center justify-between px-2 py-1.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
          Files <span className="ml-1 rounded bg-raised px-1.5 py-0.5 text-[10px] text-ink">{files.length}</span>
        </h2>
        <IconButton label="Add files" onClick={onAdd}>
          <Plus className="size-4" />
        </IconButton>
      </div>

      <ul className="space-y-1">
        {files.map((f) => {
          const count = f.dataset.quantities.length;
          const span = spanLabel(f.dataset);
          // The first note of a joined run says how it was joined: a description, shown on request. The rest are warnings.
          const joinNote = f.parts ? f.dataset.notes[0] : undefined;
          return (
            <li
              key={f.id}
              className={cx("group rounded-xl px-2 py-2 transition-colors hover:bg-raised/70", !f.visible && "opacity-50")}
            >
              <div className="flex items-center gap-2">
                <label className="relative size-3.5 shrink-0 cursor-pointer rounded-full ring-2 ring-surface" style={{ background: f.color }} title="Line colour">
                  <input
                    type="color"
                    value={f.color}
                    onChange={(e) => onUpdate(f.id, { color: e.target.value })}
                    className="absolute inset-0 cursor-pointer opacity-0"
                    aria-label={`Colour of ${f.label}`}
                  />
                </label>
                <input
                  value={f.label}
                  onChange={(e) => onUpdate(f.id, { label: e.target.value })}
                  aria-label="Legend name"
                  title={f.name}
                  className="min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-1 py-0.5 text-[13px] font-medium text-ink hover:border-line focus:border-accent focus:outline-none"
                />
                <IconButton label={f.visible ? "Hide" : "Show"} onClick={() => onUpdate(f.id, { visible: !f.visible })} className="size-7">
                  {f.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                </IconButton>
                <IconButton label={`Remove ${f.name}`} onClick={() => onRemove(f.id)} className="size-7 opacity-0 focus:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                  <X className="size-3.5" />
                </IconButton>
              </div>
              <div className="mt-1 flex items-center gap-2 pl-5.5 text-[11px] text-muted" style={{ paddingLeft: 22 }}>
                <EngineBadge engine={f.dataset.engine} />
                <span className="truncate">
                  {count} {count === 1 ? "quantity" : "quantities"}{span && ` · ${span}`}
                </span>
              </div>
              {f.parts && (
                <div className="mt-1 flex items-start gap-2 text-[11px]" style={{ paddingLeft: 22 }}>
                  <details className="group/join min-w-0 flex-1 text-muted">
                    <summary className="flex cursor-pointer list-none items-center gap-1 hover:text-ink [&::-webkit-details-marker]:hidden">
                      <ChevronRight className="size-3 shrink-0 transition-transform group-open/join:rotate-90" />
                      {f.parts.length} files joined
                    </summary>
                    <p className="mt-1 leading-snug [overflow-wrap:anywhere]">{joinNote}</p>
                  </details>
                  <button
                    type="button"
                    onClick={() => onSplit(f.id)}
                    aria-label={`Split into ${f.parts.length} files`}
                    title={`Show these files one by one again:\n${f.parts.join("\n")}`}
                    className="shrink-0 font-medium text-accent hover:underline"
                  >
                    Split
                  </button>
                </div>
              )}
              {f.notes.filter((n) => n !== joinNote).map((n) => (
                <p key={n} className="mt-1 flex gap-1 text-[11px] leading-snug text-warn" style={{ paddingLeft: 22 }}>
                  <Info className="mt-px size-3 shrink-0" /> {n}
                </p>
              ))}
            </li>
          );
        })}
      </ul>

      <button
        type="button"
        onClick={onClear}
        className="mt-1 w-full rounded-lg px-2 py-1.5 text-left text-[12px] text-muted transition-colors hover:bg-raised hover:text-ink"
      >
        Clear all
      </button>
    </Card>
  );
}
