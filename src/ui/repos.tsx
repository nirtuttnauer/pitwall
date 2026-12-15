// Repos: one row per repo with its recent results; a row opens to the jobs that ran.

import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ago, approx, dur, pct } from "../format.js";
import { runMs, stepInfo, waitMs } from "../model.js";
import { AuthorChip } from "./authors";
import { ExtLink, JobActions, KIND_FILL, label, Reason, StatusBadge } from "./bits";
import { setQueueOpen } from "./store";
import type { Job, Model, Repo } from "./types";

const STRIP = 16;
const JOBS_SHOWN = 10;

function Strip({ jobs }: { jobs: Job[] }) {
  const counts = new Map<string, number>();
  for (const j of jobs.slice(0, STRIP)) counts.set(j.kind, (counts.get(j.kind) ?? 0) + 1);
  const summary = `Last ${Math.min(STRIP, jobs.length)} jobs, newest last: ${[...counts].map(([k, c]) => `${c} ${k}`).join(", ")}`;
  return (
    <div className="flex gap-[3px]" role="img" aria-label={summary}>
      {Array.from({ length: STRIP }, (_, i) => jobs[STRIP - 1 - i]).map((j, i) => (
        <i
          key={i}
          title={j ? `${j.name} · ${label(j.kind)}` : undefined}
          className={cn(
            "h-[18px] w-[7px] rounded-sm",
            j ? KIND_FILL[j.kind] : "ring-1 ring-border ring-inset",
            j?.kind === "running" && "animate-pulse",
          )}
        />
      ))}
    </div>
  );
}

/** One job in an opened repo or pull request. Under a pull request the branch is already said, so it is left out. */
export function JobRow({ j, now, branch = true }: { j: Job; now: number; branch?: boolean }) {
  const failed = stepInfo(j)?.failed;
  const never = !j.startedAt && j.kind !== "queued"; // cancelled before it got a runner: kept, quietly
  const dim = never ? "opacity-55" : "";
  const waited = never
    ? "never started"
    : j.kind === "queued"
      ? `waiting ${dur(now - Date.parse(j.createdAt))}`
      : `waited ${dur(waitMs(j))}`;
  const ran = j.completedAt
    ? `ran ${dur(runMs(j))}`
    : j.startedAt
      ? `running ${dur(now - Date.parse(j.startedAt))}`
      : "";
  const times = [ran, waited, ago(Date.parse(j.createdAt), now)].filter(Boolean).join(" · ");
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,2fr)_minmax(0,1fr)_auto] items-center gap-3 px-4 py-1.5 pl-10 text-[13px] @4xl/main:grid-cols-[5.5rem_minmax(0,2fr)_minmax(0,1fr)_7.5rem_4.5rem_4rem_10.5rem]">
      <span className={dim}>
        <StatusBadge kind={j.kind} />
      </span>
      <div className={cn("min-w-0", !branch && "col-span-2", dim)}>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 @md/main:flex-nowrap @md/main:whitespace-nowrap">
          <ExtLink href={j.url} className="truncate font-medium">
            {j.name}
          </ExtLink>
          <AuthorChip job={j} className="self-center" />
          {failed && <span className="truncate text-fail-ink">at {failed}</span>}
          <Reason job={j} />
        </div>
        {/* Where the time columns do not fit, the same facts sit under the name. */}
        <div className="truncate text-xs text-muted-foreground tabular-nums @4xl/main:hidden">{times}</div>
      </div>
      {branch && (
        <span className={cn("truncate font-mono text-xs text-muted-foreground", dim)} title={j.title}>
          {j.branch}
        </span>
      )}
      <span className={cn("hidden text-right text-xs text-muted-foreground tabular-nums @4xl/main:block", dim)}>
        {waited}
      </span>
      <span className={cn("hidden text-right text-xs tabular-nums @4xl/main:block", dim)}>
        {j.completedAt ? dur(runMs(j)) : j.startedAt ? `${dur(now - Date.parse(j.startedAt))}…` : ""}
      </span>
      <span className={cn("hidden text-right text-xs text-muted-foreground @4xl/main:block", dim)}>
        {ago(Date.parse(j.createdAt), now)}
      </span>
      <span className="flex justify-end gap-1.5">
        <JobActions job={j} />
      </span>
    </div>
  );
}

function RepoRows({ r, now }: { r: Repo; now: number }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const shown = all ? r.ran : r.ran.slice(0, JOBS_SHOWN);
  const toggle = () => {
    setOpen(!open);
    setAll(false);
  };
  return (
    <Fragment>
      <TableRow
        className="h-[50px] cursor-pointer"
        tabIndex={0}
        data-row
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <TableCell className="pl-4 font-semibold">
          <span className="flex items-center gap-2">
            <ChevronRight className={cn("size-3.5 text-muted-foreground turn", open && "rotate-90")} />
            {r.name}
            {r.running > 0 && (
              <Badge variant="outline" className="border-transparent bg-run/15 text-run-ink">
                {r.running} running
              </Badge>
            )}
            {r.queued > 0 && (
              <Badge
                variant="outline"
                className={cn(
                  "text-muted-foreground",
                  // Waiting over an hour: nothing is draining this repo's queue.
                  now - r.oldestQueuedAt > 3600e3 && "border-fail/40 text-fail-ink",
                )}
                title={
                  Number.isFinite(r.oldestQueuedAt)
                    ? `The oldest has waited ${approx(now - r.oldestQueuedAt)}`
                    : undefined
                }
              >
                {r.queued} queued
                {Number.isFinite(r.oldestQueuedAt) && now - r.oldestQueuedAt > 15 * 60e3 && (
                  <span className="font-normal opacity-80">· {approx(now - r.oldestQueuedAt)}</span>
                )}
              </Badge>
            )}
          </span>
        </TableCell>
        <TableCell className="hidden @2xl/main:table-cell">
          <span className="flex min-w-0 items-center gap-2">
            <StatusBadge kind={r.last.kind} />
            <span className="max-w-40 truncate font-mono text-xs text-muted-foreground">{r.last.branch}</span>
          </span>
        </TableCell>
        <TableCell>
          <Strip jobs={r.started} />
        </TableCell>
        <TableCell className="text-right tabular-nums">{pct(r.passRate)}</TableCell>
        <TableCell className="hidden text-right tabular-nums @4xl/main:table-cell">{dur(r.runP50)}</TableCell>
        <TableCell className="hidden pr-4 text-right text-muted-foreground @2xl/main:table-cell">
          {ago(r.lastAt, now)}
        </TableCell>
      </TableRow>
      {open && (
        <TableRow className="reveal bg-muted/40 hover:bg-muted/40">
          <TableCell colSpan={6} className="p-0 py-2">
            {/* Waiting jobs are listed once, in the queue; this list is what ran. */}
            {r.queued > 0 && (
              <Button
                variant="link"
                size="sm"
                className="h-7 pl-10 text-xs text-muted-foreground"
                onClick={() => setQueueOpen(true)}
              >
                {r.queued} waiting in the queue
              </Button>
            )}
            {shown.map((j) => (
              <JobRow key={j.id} j={j} now={now} />
            ))}
            {r.ran.length > shown.length && (
              <Button
                variant="link"
                size="sm"
                className="h-7 pl-10 text-xs text-muted-foreground"
                onClick={() => setAll(true)}
              >
                Show all {r.ran.length} jobs
              </Button>
            )}
          </TableCell>
        </TableRow>
      )}
    </Fragment>
  );
}

export function Repos({ m, now }: { m: Model; now: number }) {
  const head = (
    <TableHeader className="bg-muted/50">
      <TableRow className="hover:bg-transparent">
        <TableHead className="pl-4">Repo</TableHead>
        <TableHead className="hidden @2xl/main:table-cell">Latest</TableHead>
        <TableHead>Last {STRIP} jobs</TableHead>
        <TableHead className="text-right">Passed</TableHead>
        <TableHead className="hidden text-right @4xl/main:table-cell">Typical run</TableHead>
        <TableHead className="hidden pr-4 text-right @2xl/main:table-cell">Last job</TableHead>
      </TableRow>
    </TableHeader>
  );
  if (m.loading) {
    return (
      <Card className="overflow-hidden py-0">
        <Table>
          {head}
          <TableBody>
            {Array.from({ length: 4 }, (_, i) => (
              <TableRow key={i} className="h-[50px] hover:bg-transparent">
                <TableCell colSpan={6} className="px-4">
                  <Skeleton className="h-4 w-full" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    );
  }
  if (!m.activeRepos.length && !m.quietRepos.length)
    return <Card className="px-5 py-6 text-sm text-muted-foreground">No repos use these runners yet.</Card>;
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <Table>
        {head}
        <TableBody>
          {m.activeRepos.map((r) => (
            <RepoRows key={`${r.owner}/${r.name}`} r={r} now={now} />
          ))}
        </TableBody>
      </Table>
      {m.quietRepos.length > 0 && (
        <p className="border-t px-4 py-3 text-xs text-muted-foreground">
          No recent jobs:{" "}
          {m.quietRepos.map((r, i) => (
            <Fragment key={`${r.owner}/${r.name}`}>
              {i > 0 && <span className="mx-1.5 opacity-60">·</span>}
              <ExtLink href={r.url} className="text-foreground/80">
                {r.name}
              </ExtLink>
            </Fragment>
          ))}
        </p>
      )}
    </Card>
  );
}
