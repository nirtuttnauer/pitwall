// Pull requests: the changes that triggered jobs. Each row is one pull request (or one
// branch, for pushes without a pull request) with its latest run; it opens to that run's
// jobs and to the runs before it.

import { Fragment, useMemo, useState } from "react";
import { ChevronRight, GitBranch, GitPullRequest, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { ago } from "../format.js";
import { ActionButton, ExtLink, KIND_FILL, StatusBadge, label } from "./bits";
import { JobRow } from "./repos";
import type { Job, Kind, Model } from "./types";

type Filter = "all" | "running" | "queued" | "failure" | "success" | "cancelled";
const FILTERS: [Filter, string][] = [["all", "All"], ["running", "Running"], ["queued", "Queued"], ["failure", "Failed"], ["success", "Passed"], ["cancelled", "Cancelled"]];
const PAGE = 30;

/** One workflow run: the jobs a single push started. */
interface Run { id: number; title: string; at: number; jobs: Job[]; kind: Exclude<Filter, "all"> }
/** A pull request, or a branch that was pushed to without one. */
interface Change { key: string; repo: string; repoFull: string; branch: string; pr: number | null; runs: Run[] }

/** A run's overall state: anything still moving wins, then failure, then success. */
function rollup(jobs: Job[]): Run["kind"] {
  const has = (k: Kind) => jobs.some((j) => j.kind === k);
  if (has("running")) return "running";
  if (has("queued")) return "queued";
  if (has("failure")) return "failure";
  return has("success") ? "success" : "cancelled";
}

function group(jobs: Job[]): Change[] {
  const changes = new Map<string, Change & { byRun: Map<number, Run> }>();
  for (const j of jobs) {
    const key = `${j.repoFull}#${j.pr ?? `branch:${j.branch}`}`;
    let c = changes.get(key);
    if (!c) changes.set(key, (c = { key, repo: j.repo, repoFull: j.repoFull, branch: j.branch, pr: j.pr ?? null, runs: [], byRun: new Map() }));
    let run = c.byRun.get(j.runId);
    if (!run) {
      run = { id: j.runId, title: j.title, at: Date.parse(j.createdAt), jobs: [], kind: "cancelled" };
      c.byRun.set(j.runId, run);
      c.runs.push(run);
    }
    run.jobs.push(j);
    run.at = Math.min(run.at, Date.parse(j.createdAt));
  }
  for (const c of changes.values()) {
    for (const r of c.runs) r.kind = rollup(r.jobs);
    c.runs.sort((a, b) => b.at - a.at);
  }
  return [...changes.values()].sort((a, b) => b.runs[0].at - a.runs[0].at);
}

/** One square per job in a run, so its shape is readable before opening it. */
function JobDots({ jobs }: { jobs: Job[] }) {
  return (
    <span className="flex gap-[3px]">
      {jobs.map((j) => (
        <Tooltip key={j.id}>
          <TooltipTrigger asChild><i className={cn("size-3 rounded-[3px]", KIND_FILL[j.kind], j.kind === "running" && "animate-pulse")} aria-label={`${j.name}: ${label(j.kind)}`} /></TooltipTrigger>
          <TooltipContent>{j.name} · {label(j.kind)}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

function RunJobs({ run, now }: { run: Run; now: number }) {
  return <>{run.jobs.map((j) => <JobRow key={j.id} j={j} now={now} branch={false} />)}</>;
}

function ChangeRow({ c, now }: { c: Change; now: number }) {
  const [open, setOpen] = useState(false);
  const [older, setOlder] = useState<number | null>(null);
  const latest = c.runs[0];
  const active = latest.kind === "running" || latest.kind === "queued";
  const href = c.pr ? `https://github.com/${c.repoFull}/pull/${c.pr}` : `https://github.com/${c.repoFull}/tree/${encodeURIComponent(c.branch)}`;
  const Icon = c.pr ? GitPullRequest : GitBranch;
  return (
    <li className="border-t first:border-t-0">
      <div role="button" tabIndex={0} aria-expanded={open} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(!open); } }}
        className="group grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-3 hover:bg-muted/50 @2xl/main:grid-cols-[auto_minmax(0,1fr)_auto_5rem_auto]">
        <ChevronRight className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-90")} />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-label={c.pr ? "Pull request" : "Branch"} />
            <ExtLink href={href} className="truncate text-sm font-semibold">{latest.title}</ExtLink>
            {c.pr && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">#{c.pr}</span>}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0 font-medium text-foreground/80">{c.repo}</span>
            <span className="truncate font-mono">{c.branch}</span>
            {c.runs.length > 1 && <span className="shrink-0">· {c.runs.length} runs</span>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden @xl/main:block"><JobDots jobs={latest.jobs} /></span>
          <StatusBadge kind={latest.kind} />
        </div>
        <span className="hidden text-right text-xs text-muted-foreground @2xl/main:block">{ago(latest.at, now)}</span>
        {/* The row's action stays out of the way until the row is pointed at or focused. */}
        <span className="hidden min-w-[6.5rem] justify-end opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-armed]]:opacity-100 @2xl/main:flex">{active ? <ActionButton action="cancelRun" job={latest.jobs[0]} /> : latest.kind === "failure" ? <ActionButton action="rerunFailed" job={latest.jobs[0]} /> : null}</span>
      </div>
      {open && (
        <div className="border-t bg-muted/40 py-2">
          <RunJobs run={latest} now={now} />
          {c.runs.slice(1).map((r) => (
            <Fragment key={r.id}>
              <button type="button" aria-expanded={older === r.id} onClick={() => setOlder(older === r.id ? null : r.id)}
                className="flex w-full items-center gap-2.5 px-4 py-1.5 pl-10 text-left text-xs text-muted-foreground hover:text-foreground">
                <ChevronRight className={cn("size-3 transition-transform", older === r.id && "rotate-90")} />
                <span>Earlier run · {ago(r.at, now)}</span>
                <JobDots jobs={r.jobs} />
                <span>{label(r.kind)}</span>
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
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const all = useMemo(() => group(m.activeRepos.flatMap((r) => r.jobs)), [m.activeRepos]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: all.length };
    for (const x of all) c[x.runs[0].kind] = (c[x.runs[0].kind] ?? 0) + 1;
    return c;
  }, [all]);
  const query = search.trim().toLowerCase();
  const changes = all.filter((c) => (filter === "all" || c.runs[0].kind === filter)
    && (!query || `${c.repo} ${c.branch} #${c.pr ?? ""} ${c.runs.map((r) => r.title).join(" ")}`.toLowerCase().includes(query)));
  const shown = changes.slice(0, limit);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} placeholder="Search titles, repos, branches" aria-label="Search pull requests" className="h-8 w-64 bg-card pl-8 text-[13px]" spellCheck={false} />
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={filter} aria-label="Status of the latest run" onValueChange={(v) => { if (v) { setFilter(v as Filter); setLimit(PAGE); } }}>
          {FILTERS.map(([k, text]) => (
            <ToggleGroupItem key={k} value={k} className="h-8 gap-1.5 px-2.5 text-xs">{text}<span className="text-muted-foreground tabular-nums">{counts[k] ?? 0}</span></ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <Card className="gap-0 overflow-hidden py-0">
        {m.loading ? (
          <ul>{Array.from({ length: 6 }, (_, i) => <li key={i} className="border-t px-4 py-4 first:border-t-0"><Skeleton className="h-4 w-2/3" /><Skeleton className="mt-2 h-3 w-1/3" /></li>)}</ul>
        ) : shown.length ? (
          <ul>{shown.map((c) => <ChangeRow key={c.key} c={c} now={now} />)}</ul>
        ) : (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">{all.length ? "Nothing matches." : "No jobs have run on these runners yet."}</p>
        )}
        {changes.length > shown.length && (
          <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
            <span>Showing {shown.length} of {changes.length}</span>
            <Button variant="outline" size="sm" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, changes.length - shown.length)} more</Button>
          </div>
        )}
      </Card>
      <p className="text-xs text-muted-foreground">From GitHub's last 30 runs per repo. A push with no pull request is listed by its branch.</p>
    </>
  );
}
