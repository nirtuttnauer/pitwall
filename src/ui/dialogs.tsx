// The job log viewer: one collapsible section per step, with search across all of them.
// A running job's log is live: it refreshes and follows the newest output.

import { ArrowDown, Check, ChevronDown, ChevronRight, ChevronUp, Copy, Minus, Search, WrapText, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { dur } from "../format.js";
import { ExtLink, KeyHint, useCopy } from "./bits";
import { closeLog, useStore } from "./store";
import type { LogLine, LogSection, LogView } from "./types";

const LINE: Record<string, string> = {
  error: "bg-fail/10 font-semibold text-fail-ink shadow-[inset_3px_0_0_var(--fail)]",
  warning: "text-run-ink",
  command: "text-foreground",
  group: "pt-1.5 font-semibold text-foreground",
};
/** Lines kept either side of a search match, so it can be read in context. */
const CONTEXT = 2;

function StepIcon({ s }: { s: LogSection }) {
  if (s.conclusion === "failure" || s.errors > 0) return <X className="size-3.5 text-fail-ink" aria-label="Failed" />;
  if (s.conclusion === "success") return <Check className="size-3.5 text-pass-ink" aria-label="Passed" />;
  return <Minus className="size-3.5 text-muted-foreground" aria-label={s.conclusion ?? "No result"} />;
}

/** A line's text with every occurrence of the search marked. */
function Marked({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text || " "}</>;
  const parts: React.ReactNode[] = [];
  const lower = text.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(query); i >= 0; i = lower.indexOf(query, at)) {
    parts.push(
      text.slice(at, i),
      <mark
        key={i}
        data-match
        className="rounded-[2px] bg-run/35 text-foreground data-[current]:bg-run data-[current]:text-white"
      >
        {text.slice(i, i + query.length)}
      </mark>,
    );
    at = i + query.length;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

function Step({
  s,
  open,
  onToggle,
  query,
  wrap,
}: {
  s: LogSection;
  open: boolean;
  onToggle: () => void;
  query: string;
  wrap: boolean;
}) {
  const { copied, copy: copyText } = useCopy();
  // While searching: the matching lines and a little around each, with the gaps marked.
  const { shown, matches } = useMemo(() => {
    if (!query) return { shown: s.lines.map((l, i) => ({ l, i })), matches: 0 };
    const keep = new Set<number>();
    let count = 0;
    s.lines.forEach((l, i) => {
      if (l.text.toLowerCase().includes(query)) {
        count++;
        for (let k = i - CONTEXT; k <= i + CONTEXT; k++) keep.add(k);
      }
    });
    return { shown: s.lines.map((l, i) => ({ l, i })).filter((x) => keep.has(x.i)), matches: count };
  }, [s.lines, query]);
  const total = s.lines.length + s.skipped;
  const count = query
    ? `${matches} match${matches === 1 ? "" : "es"}`
    : `${total.toLocaleString()} line${total === 1 ? "" : "s"}`;
  const copy = (e: React.MouseEvent) => {
    e.stopPropagation();
    copyText(s.lines.map((l: LogLine) => l.text).join("\n"));
  };
  return (
    <section className="group/step border-b last:border-b-0">
      <div className="sticky top-0 z-10 flex items-center bg-card hover:bg-accent">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pr-2 pl-4 text-left text-[13px]"
        >
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground turn", open && "rotate-90")} />
          <StepIcon s={s} />
          <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {count}
            {s.ms ? ` · ${dur(s.ms)}` : ""}
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          className="mr-3 text-muted-foreground opacity-0 group-focus-within/step:opacity-100 group-hover/step:opacity-100"
          aria-label={`Copy the log of the step "${s.name}"`}
          title={copied ? "Copied" : "Copy this step's log"}
          onClick={copy}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      {open && (
        <div className="selectable overflow-x-auto bg-muted/50">
          {s.skipped > 0 && !query && (
            <div className="border-b border-dashed px-5 py-2 text-xs text-muted-foreground">
              {s.skipped.toLocaleString()} earlier lines not shown
            </div>
          )}
          {shown.length ? (
            <pre className={cn("py-2.5 font-mono text-xs leading-[1.55]", !wrap && "min-w-max")}>
              {shown.map(({ l, i }, k) => (
                <Fragment key={i}>
                  {k > 0 && shown[k - 1].i !== i - 1 && (
                    <span className="block px-5 text-muted-foreground/50 select-none">⋯</span>
                  )}
                  <span
                    data-error={l.kind === "error" || undefined}
                    className={cn(
                      "block px-5 text-muted-foreground",
                      wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre",
                      LINE[l.kind],
                    )}
                  >
                    <Marked text={l.text} query={query} />
                  </span>
                </Fragment>
              ))}
            </pre>
          ) : (
            <p className="px-5 py-3 text-xs text-muted-foreground">
              {query ? "No matching lines." : "This step printed nothing."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** Search across a log: how many matches there are, which one is selected, and keeping it in view. */
function useLogSearch(sections: LogSection[] | null | undefined, body: React.RefObject<HTMLDivElement | null>) {
  const [search, setSearch] = useState("");
  const [current, setCurrent] = useState(0); // which match is selected
  const query = search.trim().toLowerCase();
  const matchCount = useMemo(
    () =>
      query && sections
        ? sections.reduce(
            (n, s) => n + s.lines.reduce((m, l) => m + (l.text.toLowerCase().split(query).length - 1), 0),
            0,
          )
        : 0,
    [sections, query],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search starts from its first match
  useEffect(() => {
    setCurrent(0);
  }, [query]);
  // A live log can lose matches under an open search: keep the index inside them.
  useEffect(() => {
    setCurrent((c) => Math.min(c, Math.max(0, matchCount - 1)));
  }, [matchCount]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the marks are read from the page, which changes with the search and the log
  useEffect(() => {
    const marks = body.current?.querySelectorAll<HTMLElement>("mark[data-match]") ?? [];
    marks.forEach((m, i) => {
      if (i === current) m.setAttribute("data-current", "");
      else m.removeAttribute("data-current");
    });
    if (query) marks[current]?.scrollIntoView({ block: "center" });
  }, [current, query, sections]);
  const step = (by: number) => {
    if (matchCount) setCurrent((current + by + matchCount) % matchCount);
  };
  return { search, setSearch, query, matchCount, current, step };
}
type LogSearch = ReturnType<typeof useLogSearch>;

/** The viewer's top bar: what the log is, the search field with its match stepper, wrap, and the way out to GitHub. */
function LogHeader({
  log,
  find,
  searchBox,
  wrap,
  setWrap,
}: {
  log: LogView | null;
  find: LogSearch;
  searchBox: React.RefObject<HTMLInputElement | null>;
  wrap: boolean;
  setWrap: (wrap: boolean) => void;
}) {
  const { search, setSearch, query, matchCount, current, step } = find;
  return (
    <DialogHeader className="flex-row flex-wrap items-center gap-2 border-b py-3 pr-14 pl-5">
      {/* On a narrow window the title takes its own line, so the job and its failing step stay readable. */}
      <div className="min-w-0 flex-1 basis-full sm:basis-auto">
        <DialogTitle className="flex items-center gap-2 text-[15px]">
          <span className="truncate">{log?.title ?? "Job log"}</span>
          {log?.live && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-run/15 px-1.5 py-0.5 text-[11px] font-semibold text-run-ink">
              <i className="size-1.5 animate-pulse rounded-full bg-run" />
              Live
            </span>
          )}
        </DialogTitle>
        <DialogDescription className="line-clamp-2 text-left text-xs">{log?.sub}</DialogDescription>
      </div>
      <div className="relative order-last flex basis-full items-center gap-1 sm:order-none sm:basis-auto">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchBox}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search the log"
          aria-label="Search the log"
          className="h-8 w-full pr-16 pl-8 text-[13px] sm:w-52"
          spellCheck={false}
        />
        <KeyHint show={!search} className="right-[3.75rem]" />
        {query && (
          <span className="pointer-events-none absolute right-[3.75rem] text-[11px] text-muted-foreground tabular-nums">
            {matchCount ? `${current + 1}/${matchCount}` : "0"}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!matchCount}
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          onClick={() => step(-1)}
        >
          <ChevronUp />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!matchCount}
          aria-label="Next match"
          title="Next match (Enter)"
          onClick={() => step(1)}
        >
          <ChevronDown />
        </Button>
      </div>
      <Button
        variant={wrap ? "secondary" : "ghost"}
        size="icon-sm"
        aria-pressed={wrap}
        aria-label="Wrap long lines"
        title="Wrap long lines (W)"
        onClick={() => setWrap(!wrap)}
      >
        <WrapText />
      </Button>
      {log && (
        <Button asChild variant="outline" size="sm">
          <ExtLink href={log.url} className="hover:no-underline">
            Open on GitHub
          </ExtLink>
        </Button>
      )}
    </DialogHeader>
  );
}

export function LogDialog() {
  const log = useStore((s) => s.log);
  const sections = log?.sections;
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [wrap, setWrap] = useState(false);
  const [away, setAway] = useState(false); // a live log scrolled up from its tail
  const body = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const live = !!log?.live;
  const loaded = !!sections;
  const lastWithLines = sections?.findLastIndex((s) => s.lines.length) ?? -1;
  // GitHub's own cleanup prints last, but the last thing the job itself did is what a reader wants.
  const lastStep = sections?.findLastIndex((s) => s.lines.length && s.name !== "Clean up") ?? -1;
  const find = useLogSearch(sections, body);
  const { search, setSearch, query, step } = find;

  // A fresh log opens at what went wrong: the steps with errors, or else the last one that printed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a different log opens or finishes loading, not on every refresh of a live one
  useEffect(() => {
    setSearch("");
    setAway(false);
    if (!sections) return setOpen(new Set());
    const bad = sections.flatMap((s, i) => (s.errors > 0 || s.conclusion === "failure" ? [i] : []));
    setOpen(new Set(bad.length ? bad : [live ? lastWithLines : lastStep >= 0 ? lastStep : lastWithLines]));
    if (bad.length && !live)
      requestAnimationFrame(() => body.current?.querySelector("[data-error]")?.scrollIntoView({ block: "center" }));
  }, [log?.jobId, live, loaded]);

  // A live log follows the newest output, unless you have scrolled up to read something.
  const toTail = () => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: new output (sections) is the trigger; scrolling away must not pull the view back
  useEffect(() => {
    if (live && !away) toTail();
  }, [sections, live]);

  /** Move to the next or previous error line that is on screen. */
  const jumpError = (by: number) => {
    const errors = [...(body.current?.querySelectorAll<HTMLElement>("[data-error]") ?? [])];
    if (!errors.length || !body.current) return;
    const middle = body.current.getBoundingClientRect().top + body.current.clientHeight / 2;
    const ahead =
      by > 0
        ? errors.find((e) => e.getBoundingClientRect().top > middle + 8)
        : errors.reverse().find((e) => e.getBoundingClientRect().top < middle - 24);
    (ahead ?? errors[0]).scrollIntoView({ block: "center" });
  };

  const onKey = (e: React.KeyboardEvent) => {
    const typing = (e.target as HTMLElement).tagName === "INPUT";
    if (e.key === "/" && !typing) {
      e.preventDefault();
      searchBox.current?.focus();
    } else if (e.key === "Enter" && typing) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (!typing && (e.key === "n" || e.key === "p")) jumpError(e.key === "n" ? 1 : -1);
    else if (!typing && e.key === "w") setWrap(!wrap);
  };

  const toggle = (i: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  // While searching, every step with a match is open and the rest step aside.
  const shown = useMemo(
    () =>
      sections
        ?.map((s, i) => ({ s, i }))
        .filter(({ s }) => !query || s.lines.some((l) => l.text.toLowerCase().includes(query))) ?? [],
    [sections, query],
  );
  const note = "px-5 py-7 text-sm text-muted-foreground";

  return (
    <Dialog
      open={!!log}
      onOpenChange={(o) => {
        if (!o) closeLog();
      }}
    >
      <DialogContent
        onKeyDown={onKey}
        className="flex h-[min(780px,calc(100vh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1000px]"
      >
        <LogHeader log={log} find={find} searchBox={searchBox} wrap={wrap} setWrap={setWrap} />
        <div className="relative min-h-0 flex-1">
          <div
            ref={body}
            className="h-full overflow-y-auto"
            onScroll={(e) => {
              const el = e.currentTarget;
              setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 60);
            }}
          >
            {log?.error && <p className={cn(note, sections && "border-b py-3 text-fail-ink")}>{log.error}</p>}
            {log?.error && !sections ? null : !sections ? (
              // Grey lines where the log will be, at the width log lines tend to have.
              <div role="status" aria-label="Loading the log" className="grid gap-2 px-5 py-4">
                {[72, 48, 64, 30, 56, 40].map((w) => (
                  <Skeleton key={w} className="h-3.5" style={{ width: `${w}%` }} />
                ))}
              </div>
            ) : !sections.some((s) => s.lines.length) ? (
              <p className={note}>{live ? "Nothing printed yet." : "The log is empty."}</p>
            ) : !shown.length ? (
              <p className={note}>No line contains "{search.trim()}".</p>
            ) : (
              shown.map(({ s, i }) => (
                <Step
                  key={i}
                  s={s}
                  query={query}
                  wrap={wrap}
                  open={!!query || open.has(i) || (live && i === lastWithLines)}
                  onToggle={() => toggle(i)}
                />
              ))
            )}
          </div>
          {live && away && !query && (
            <Button
              size="sm"
              className="absolute bottom-4 left-1/2 -translate-x-1/2 shadow-lg"
              onClick={() => {
                setAway(false);
                toTail();
              }}
            >
              <ArrowDown />
              Jump to latest
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
