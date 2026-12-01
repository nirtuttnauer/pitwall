// The job log viewer: one collapsible section per step, with search across all of them.
// A running job's log is live: it refreshes and follows the newest output.

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Minus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { dur } from "../format.js";
import { ExtLink } from "./bits";
import { closeLog, useStore } from "./store";
import type { LogSection } from "./types";

const LINE: Record<string, string> = {
  error: "bg-fail/10 font-semibold text-fail-ink shadow-[inset_3px_0_0_var(--fail)]",
  warning: "text-run-ink",
  command: "text-foreground",
  group: "pt-1.5 font-semibold text-foreground",
};

function StepIcon({ s }: { s: LogSection }) {
  if (s.conclusion === "failure" || s.errors > 0) return <X className="size-3.5 text-fail-ink" aria-label="Failed" />;
  if (s.conclusion === "success") return <Check className="size-3.5 text-pass-ink" aria-label="Passed" />;
  return <Minus className="size-3.5 text-muted-foreground" aria-label={s.conclusion ?? "No result"} />;
}

function Step({ s, open, onToggle, query, markError }: { s: LogSection; open: boolean; onToggle: () => void; query: string; markError: boolean }) {
  const firstError = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (markError && open) firstError.current?.scrollIntoView({ block: "center" }); }, [markError, open]);
  const lines = query ? s.lines.filter((l) => l.text.toLowerCase().includes(query)) : s.lines;
  const errorAt = lines.findIndex((l) => l.kind === "error");
  const count = query ? `${lines.length} match${lines.length === 1 ? "" : "es"}` : `${(s.lines.length + s.skipped).toLocaleString()} line${s.lines.length + s.skipped === 1 ? "" : "s"}`;
  return (
    <section className="border-b last:border-b-0">
      <button type="button" aria-expanded={open} onClick={onToggle}
        className="sticky top-0 z-10 flex w-full items-center gap-2.5 bg-card px-4 py-2 text-left text-[13px] hover:bg-accent">
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <StepIcon s={s} />
        <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count}{s.ms ? ` · ${dur(s.ms)}` : ""}</span>
      </button>
      {open && (
        <div className="selectable overflow-x-auto bg-muted/50">
          {s.skipped > 0 && !query && <div className="border-b border-dashed px-5 py-2 text-xs text-muted-foreground">{s.skipped.toLocaleString()} earlier lines not shown</div>}
          {lines.length ? (
            <pre className="min-w-max py-2.5 font-mono text-xs leading-[1.55]">
              {lines.map((l, i) => <span key={i} ref={i === errorAt ? firstError : undefined} className={cn("block px-5 whitespace-pre text-muted-foreground", LINE[l.kind])}>{l.text || " "}</span>)}
            </pre>
          ) : (
            <p className="px-5 py-3 text-xs text-muted-foreground">{query ? "No matching lines." : "This step printed nothing."}</p>
          )}
        </div>
      )}
    </section>
  );
}

export function LogDialog() {
  const { log } = useStore();
  const sections = log?.sections;
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const body = useRef<HTMLDivElement>(null);
  const live = !!log?.live;
  const loaded = !!sections;
  const lastWithLines = sections?.findLastIndex((s) => s.lines.length) ?? -1;

  // A fresh log opens at what went wrong: the steps with errors, or else the last one that printed.
  const firstBad = useMemo(() => sections?.findIndex((s) => s.errors > 0 || s.conclusion === "failure") ?? -1, [sections]);
  useEffect(() => {
    setSearch("");
    if (!sections) return setOpen(new Set());
    const bad = sections.flatMap((s, i) => (s.errors > 0 || s.conclusion === "failure" ? [i] : []));
    setOpen(new Set(bad.length ? bad : [lastWithLines]));
  }, [log?.jobId, live, loaded]);

  // A live log follows the newest output, unless you have scrolled up to read something.
  const pinned = useRef(true);
  useEffect(() => { pinned.current = true; }, [log?.jobId]);
  useEffect(() => {
    if (live && pinned.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [sections, live]);

  const toggle = (i: number) => setOpen((prev) => { const next = new Set(prev); if (!next.delete(i)) next.add(i); return next; });
  // While searching, every step with a match is open and the rest step aside.
  const shown = sections?.map((s, i) => ({ s, i })).filter(({ s }) => !query || s.lines.some((l) => l.text.toLowerCase().includes(query))) ?? [];
  const note = "px-5 py-7 text-sm text-muted-foreground";

  return (
    <Dialog open={!!log} onOpenChange={(o) => { if (!o) closeLog(); }}>
      <DialogContent className="flex h-[min(780px,calc(100vh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1000px]">
        <DialogHeader className="flex-row items-center gap-3 border-b py-3 pr-14 pl-5">
          <div className="min-w-0 flex-1">
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <span className="truncate">{log?.title ?? "Job log"}</span>
              {live && <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-run/15 px-1.5 py-0.5 text-[11px] font-semibold text-run-ink"><i className="size-1.5 animate-pulse rounded-full bg-run" />Live</span>}
            </DialogTitle>
            <DialogDescription className="truncate text-xs">{log?.sub}</DialogDescription>
          </div>
          <div className="relative hidden sm:block">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the log" aria-label="Search the log" className="h-8 w-52 pl-8 text-[13px]" spellCheck={false} />
          </div>
          {log && <Button asChild variant="outline" size="sm"><ExtLink href={log.url} className="hover:no-underline">Open on GitHub</ExtLink></Button>}
        </DialogHeader>
        <div ref={body} className="flex-1 overflow-y-auto" onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
          {log?.error && <p className={cn(note, sections && "border-b py-3 text-fail-ink")}>{log.error}</p>}
          {log?.error && !sections ? null
            : !sections ? <p className={note}>Loading the log…</p>
            : !sections.some((s) => s.lines.length) ? <p className={note}>{live ? "Nothing printed yet." : "The log is empty."}</p>
            : !shown.length ? <p className={note}>No line contains "{search.trim()}".</p>
            : shown.map(({ s, i }) => <Step key={i} s={s} query={query} open={!!query || open.has(i) || (live && i === lastWithLines)} onToggle={() => toggle(i)} markError={!live && !query && i === firstBad} />)}
        </div>
      </DialogContent>
    </Dialog>
  );
}
