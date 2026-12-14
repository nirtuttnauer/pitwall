// Pull requests: the changes that triggered jobs. Each row is one pull request (or one
// branch, for pushes without a pull request) with its latest run; it opens to that run's
// jobs and to the runs before it.

import { ChevronRight, GitBranch, GitPullRequest, Pin, Search } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, dur } from "../format.js";
import { AuthorChip } from "./authors";
import { ActionButton, ExtLink, KeyHint, KIND_FILL, KIND_INK, label } from "./bits";
import { type Change, groupChanges, type Run } from "./changes";
import { RowsLoading } from "./loading";
import { JobRow } from "./repos";
import { setFollowed, setPrs, tauri, togglePr, useStore } from "./store";
import type { Job, Model } from "./types";

type Filter = "all" | Run["kind"];
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["running", "Running"],
  ["queued", "Queued"],
  ["failure", "Failed"],
  ["success", "Passed"],
  ["cancelled", "Cancelled"],
];
const PAGE = 30;
const PARTS = ["Needs attention", "Running or waiting", "Recent"];
/** A row's glyph and state word, coloured by its latest run. Waiting and cancelled stay neutral. */
const STATE_ICON: Record<Run["kind"], string> = {
  running: "text-run",
  failure: "text-fail",
  success: "text-pass",
  queued: "text-muted-foreground",
  cancelled: "text-muted-foreground/60",
};

/** One square per job in a run, so its shape is readable before opening it. */
function JobDots({ jobs }: { jobs: Job[] }) {
  return (
    <span className="flex gap-[3px]">
      {jobs.map((j) => (
        <Tooltip key={j.id}>
          <TooltipTrigger asChild>
            <i
              role="img"
              className={cn("size-3 rounded-[3px]", KIND_FILL[j.kind], j.kind === "running" && "animate-pulse")}
              aria-label={`${j.name}: ${label(j.kind)}`}
            />
          </TooltipTrigger>
          <TooltipContent>
            {j.name} · {label(j.kind)}
          </TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

function RunJobs({ run, now }: { run: Run; now: number }) {
  return (
    <>
      {run.jobs.map((j) => (
        <JobRow key={j.id} j={j} now={now} branch={false} />
      ))}
    </>
  );
}

/** How long a run took (first job's start to last job's end), or has run so far; null while nothing started. */
function runTime(run: Run, now: number): { ms: number; live: boolean } | null {
  const starts = run.jobs.map((j) => Date.parse(j.startedAt ?? "")).filter(Number.isFinite);
  if (!starts.length) return null;
  const live = run.jobs.some((j) => !j.completedAt);
  const ends = run.jobs.map((j) => (j.completedAt ? Date.parse(j.completedAt) : now)).filter(Number.isFinite);
  return { ms: Math.max(0, Math.max(...ends) - Math.min(...starts)), live };
}

// The desktop app shows the followed pull request in the menu bar; a browser, in the tab's title.
const FOLLOW = tauri ? "Follow in the menu bar" : "Follow: show it in the tab's title and notify when its run ends";

function ChangeRow({ c, now, stale, followed }: { c: Change; now: number; stale: Set<number>; followed: boolean }) {
  const [older, setOlder] = useState<number | null>(null);
  const open = useStore((s) => s.prs.open.includes(c.key));
  const setOpen = () => togglePr(c.key);
  const latest = c.runs[0];
  const active = latest.kind === "running" || latest.kind === "queued";
  const time = runTime(latest, now);
  const href = c.pr
    ? `https://github.com/${c.repoFull}/pull/${c.pr}`
    : `https://github.com/${c.repoFull}/tree/${encodeURIComponent(c.branch)}`;
  const Icon = c.pr ? GitPullRequest : GitBranch;
  return (
    <li className="border-t first:border-t-0" data-change={c.key}>
      {/* biome-ignore lint/a11y/useSemanticElements: the row holds links and buttons of its own, which a real button cannot contain */}
      <div
        role="button"
        tabIndex={0}
        data-row
        aria-expanded={open}
        onClick={setOpen}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen();
          }
        }}
        className="group relative grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 px-4 py-3 transition-colors hover:bg-muted/50 @2xl/main:grid-cols-[auto_minmax(0,1fr)_auto_4.5rem_4.5rem_auto]"
      >
        <ChevronRight className={cn("size-3.5 text-muted-foreground turn", open && "rotate-90")} />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            {/* The row leads with its state: the glyph takes the latest run's colour, and the word is on the line below. */}
            <Icon
              className={cn("size-4 shrink-0", STATE_ICON[latest.kind])}
              aria-label={`${c.pr ? "Pull request" : "Branch"}, ${label(latest.kind).toLowerCase()}`}
            />
            <ExtLink href={href} className="truncate text-sm font-semibold">
              {latest.title}
            </ExtLink>
            {c.pr && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">#{c.pr}</span>}
            {latest.jobs[0] && <AuthorChip job={latest.jobs[0]} />}
            {followed && (
              <span className="shrink-0 rounded-md bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
                Following
              </span>
            )}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className={cn("shrink-0 font-medium", KIND_INK[latest.kind])}>{label(latest.kind)}</span>
            <span className="shrink-0 font-medium text-foreground/80">{c.repo}</span>
            <span className="truncate font-mono">{c.branch}</span>
            {c.runs.length > 1 && <span className="shrink-0">· {c.runs.length} runs</span>}
          </div>
        </div>
        {/* One square per job only says something when there are several; a lone one would repeat the state. */}
        {latest.jobs.length > 1 ? <JobDots jobs={latest.jobs} /> : <span />}
        <span className="hidden text-right text-xs tabular-nums @2xl/main:block">
          {time ? (
            <>
              <span className={cn("font-medium", time.live ? "text-run-ink" : "text-foreground")}>{dur(time.ms)}</span>
              <span className="block text-muted-foreground">{time.live ? "so far" : "run time"}</span>
            </>
          ) : (
            <span className="text-muted-foreground">waiting</span>
          )}
        </span>
        <span className="hidden text-right text-xs text-muted-foreground @2xl/main:block">{ago(latest.at, now)}</span>
        {/* Following a pull request puts it in the menu bar and sends one notification when its run ends. */}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-pressed={followed}
          aria-label={followed ? "Stop following" : FOLLOW}
          title={followed ? "Stop following" : FOLLOW}
          className={cn(
            followed
              ? "text-foreground"
              : "text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
          )}
          onClick={(e) => {
            e.stopPropagation();
            setFollowed(followed ? null : c.key);
          }}
        >
          <Pin className={cn(followed && "fill-current")} />
        </Button>
        {/* The row's action floats over its times when the row is pointed at or focused, so no column
            stands empty for it; an open row shows its actions on each job instead. */}
        <span
          className={cn(
            "pointer-events-none absolute inset-y-0 right-12 hidden items-center bg-[color-mix(in_oklab,var(--muted)_50%,var(--card))] pl-6 opacity-0 transition-opacity [mask-image:linear-gradient(to_right,transparent,black_1.25rem)] group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 has-[[data-armed]]:pointer-events-auto has-[[data-armed]]:opacity-100 @2xl/main:flex",
            open && "@2xl/main:hidden",
          )}
        >
          {active ? (
            <ActionButton action="cancelRun" job={latest.jobs[0]} />
          ) : latest.kind === "failure" ? (
            <ActionButton action="rerunFailed" job={latest.jobs[0]} />
          ) : null}
        </span>
      </div>
      {open && (
        <div className="reveal border-t bg-muted/40 py-2">
          <RunJobs run={latest} now={now} />
          {c.runs.slice(1).map((r) => (
            <Fragment key={r.id}>
              <button
                type="button"
                aria-expanded={older === r.id}
                onClick={() => setOlder(older === r.id ? null : r.id)}
                className="flex w-full items-center gap-2.5 px-4 py-1.5 pl-10 text-left text-xs text-muted-foreground hover:text-foreground"
              >
                <ChevronRight className={cn("size-3 turn", older === r.id && "rotate-90")} />
                <span>Earlier run · {ago(r.at, now)}</span>
                <JobDots jobs={r.jobs} />
                <span>{label(r.kind)}</span>
                {stale.has(r.id) && <span className="font-medium text-run-ink">outdated, still in the queue</span>}
                <span className="truncate opacity-70">{r.title !== latest.title ? r.title : ""}</span>
              </button>
              {older === r.id && <RunJobs run={r} now={now} />}
            </Fragment>
          ))}
        </div>
      )}
    </li>
  );
}

export function PullRequestsScreen({ m, now }: { m: Model; now: number }) {
  const prs = useStore((s) => s.prs);
  const followed = useStore((s) => s.followed);
  const filter = prs.filter as Filter,
    search = prs.search;
  const setFilter = (f: Filter) => setPrs({ filter: f }),
    setSearch = (s: string) => setPrs({ search: s });
  const [limit, setLimit] = useState(PAGE);

  // Arriving from a bay, the queue or the timeline: bring that row into view, then forget the request.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a row is asked for, and once more after the list grows to include it
  useEffect(() => {
    if (!prs.focus) return;
    const row = document.querySelector(`[data-change="${CSS.escape(prs.focus)}"]`);
    if (!row && limit < all.length) return setLimit(all.length); // it is further down than the first page: show everything, then look again
    row?.scrollIntoView({ block: "center" });
    setPrs({ focus: null });
  }, [prs.focus, limit]);

  const all = useMemo(() => groupChanges(m.activeRepos.flatMap((r) => r.jobs)), [m.activeRepos]);
  const stale = useMemo(() => new Set(m.stale.runs.map((r) => r.runId)), [m.stale.runs]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: all.length };
    for (const x of all) c[x.runs[0].kind] = (c[x.runs[0].kind] ?? 0) + 1;
    return c;
  }, [all]);
  const query = search.trim().toLowerCase();
  const changes = all.filter(
    (c) =>
      (filter === "all" || c.runs[0].kind === filter) &&
      (!query ||
        `${c.repo} ${c.branch} #${c.pr ?? ""} ${c.runs.map((r) => r.title).join(" ")}`.toLowerCase().includes(query)),
  );
  // Unfiltered, the list leads with what wants attention: failed first, then what is running or
  // waiting, then the rest, each part newest first. A filter or a search lists by time alone.
  const grouped = filter === "all" && !query;
  const part = (c: Change) =>
    c.runs[0].kind === "failure" ? 0 : c.runs[0].kind === "running" || c.runs[0].kind === "queued" ? 1 : 2;
  const ordered = grouped ? [...changes].sort((a, b) => part(a) - part(b)) : changes;
  const shown = ordered.slice(0, limit);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(PAGE);
            }}
            placeholder="Search titles, repos, branches"
            aria-label="Search pull requests"
            data-search
            className="h-8 w-full bg-card pr-8 pl-8 text-[13px]"
            spellCheck={false}
          />
          <KeyHint show={!search} />
        </div>
        {/* On a narrow window the filters scroll sideways rather than spill off the edge. */}
        <div className="max-w-full overflow-x-auto [mask-image:linear-gradient(to_right,black_88%,transparent)] [scrollbar-width:none] sm:[mask-image:none]">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={filter}
            aria-label="Status of the latest run"
            onValueChange={(v) => {
              if (v) {
                setFilter(v as Filter);
                setLimit(PAGE);
              }
            }}
          >
            {FILTERS.map(([k, text]) => (
              <ToggleGroupItem key={k} value={k} className="h-8 gap-1.5 px-2.5 text-xs">
                {text}
                <span className="text-muted-foreground tabular-nums">{counts[k] ?? 0}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
      <Card className="gap-0 overflow-hidden py-0">
        {m.loading ? (
          <RowsLoading />
        ) : shown.length ? (
          <ul>
            {shown.map((c, i) => (
              <Fragment key={c.key}>
                {grouped && (i === 0 || part(shown[i - 1]) !== part(c)) && (
                  // A heading a screen reader can jump between, as well as a band to the eye.
                  <li
                    className={cn(
                      "flex items-center gap-2 border-t bg-muted/40 px-4 py-1.5 text-xs font-medium text-muted-foreground first:border-t-0",
                      part(c) === 0 && "text-fail-ink",
                    )}
                  >
                    <h3>
                      {PARTS[part(c)]}
                      <span className="ml-2 font-normal tabular-nums opacity-70">
                        <span className="sr-only">, </span>
                        {ordered.filter((x) => part(x) === part(c)).length}
                      </span>
                    </h3>
                  </li>
                )}
                <ChangeRow c={c} now={now} stale={stale} followed={followed === c.key} />
              </Fragment>
            ))}
          </ul>
        ) : (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">
            {all.length ? "Nothing matches." : "No jobs have run on these runners yet."}
          </p>
        )}
        {changes.length > shown.length && (
          <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
            <span>
              Showing {shown.length} of {changes.length}
            </span>
            <Button variant="outline" size="sm" onClick={() => setLimit(limit + PAGE)}>
              Show {Math.min(PAGE, changes.length - shown.length)} more
            </Button>
          </div>
        )}
      </Card>
      <p className="text-xs text-muted-foreground">
        From GitHub's last 30 runs per repo. A push with no pull request is listed by its branch.
      </p>
    </>
  );
}
