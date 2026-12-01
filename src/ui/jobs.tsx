// Jobs: every job the runners have seen lately, across all repos, searchable and filterable.

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { ago, dur } from "../format.js";
import { runMs, stepInfo, waitMs } from "../model.js";
import { ExtLink, JobActions, StatusBadge } from "./bits";
import type { Job, Kind, Model } from "./types";

type Filter = "all" | "running" | "queued" | "failure" | "success" | "cancelled";
const FILTERS: [Filter, string][] = [["all", "All"], ["running", "Running"], ["queued", "Queued"], ["failure", "Failed"], ["success", "Passed"], ["cancelled", "Cancelled"]];
const PAGE = 50;

/** Skipped jobs sit with the cancelled ones: neither ran to a result. */
const bucket = (k: Kind): Filter => (k === "skipped" ? "cancelled" : k);

function Row({ j, now }: { j: Job; now: number }) {
  const failed = stepInfo(j)?.failed;
  return (
    <TableRow className="h-12">
      <TableCell className="pl-4"><StatusBadge kind={j.kind} /></TableCell>
      <TableCell className="max-w-0 w-[34%]">
        <div className="flex min-w-0 items-baseline gap-2">
          <ExtLink href={j.url} className="truncate font-medium">{j.name}</ExtLink>
          {failed && <span className="truncate text-xs text-fail-ink">at {failed}</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground" title={j.title}>{j.title}</div>
      </TableCell>
      <TableCell className="font-medium">{j.repo}</TableCell>
      <TableCell className="hidden max-w-0 w-[18%] @3xl/main:table-cell"><div className="truncate font-mono text-xs text-muted-foreground">{j.branch}</div></TableCell>
      <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums @4xl/main:table-cell">{j.startedAt ? dur(waitMs(j)) : j.kind === "queued" ? `${dur(now - Date.parse(j.createdAt))}…` : "—"}</TableCell>
      <TableCell className="hidden text-right text-xs tabular-nums @2xl/main:table-cell">{j.completedAt && j.startedAt ? dur(runMs(j)) : j.startedAt ? `${dur(now - Date.parse(j.startedAt))}…` : "—"}</TableCell>
      <TableCell className="hidden text-right text-xs text-muted-foreground @2xl/main:table-cell">{ago(Date.parse(j.createdAt), now)}</TableCell>
      <TableCell className="pr-4"><span className="flex justify-end gap-1.5"><JobActions job={j} /></span></TableCell>
    </TableRow>
  );
}

export function JobsScreen({ m, now }: { m: Model; now: number }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const all = useMemo(() => m.activeRepos.flatMap((r) => r.jobs).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), [m.activeRepos]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: all.length };
    for (const j of all) c[bucket(j.kind)] = (c[bucket(j.kind)] ?? 0) + 1;
    return c;
  }, [all]);
  const query = search.trim().toLowerCase();
  const jobs = all.filter((j) => (filter === "all" || bucket(j.kind) === filter) && (!query || `${j.repo} ${j.name} ${j.branch} ${j.title}`.toLowerCase().includes(query)));
  const shown = jobs.slice(0, limit);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} placeholder="Search jobs, repos, branches" aria-label="Search jobs" className="h-8 w-64 bg-card pl-8 text-[13px]" spellCheck={false} />
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={filter} aria-label="Status" onValueChange={(v) => { if (v) { setFilter(v as Filter); setLimit(PAGE); } }}>
          {FILTERS.map(([k, text]) => (
            <ToggleGroupItem key={k} value={k} className="h-8 gap-1.5 px-2.5 text-xs">{text}<span className="text-muted-foreground tabular-nums">{counts[k] ?? 0}</span></ToggleGroupItem>
          ))}
        </ToggleGroup>
        <span className="ml-auto text-xs text-muted-foreground">GitHub's last 30 runs per repo</span>
      </div>
      <Card className="gap-0 overflow-hidden py-0">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4">Status</TableHead>
              <TableHead>Job</TableHead>
              <TableHead>Repo</TableHead>
              <TableHead className="hidden @3xl/main:table-cell">Branch</TableHead>
              <TableHead className="hidden text-right @4xl/main:table-cell">Waited</TableHead>
              <TableHead className="hidden text-right @2xl/main:table-cell">Ran</TableHead>
              <TableHead className="hidden text-right @2xl/main:table-cell">Queued</TableHead>
              <TableHead className="pr-4" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {m.loading
              ? Array.from({ length: 6 }, (_, i) => <TableRow key={i} className="h-12 hover:bg-transparent"><TableCell colSpan={8} className="px-4"><Skeleton className="h-4 w-full" /></TableCell></TableRow>)
              : shown.map((j) => <Row key={j.id} j={j} now={now} />)}
          </TableBody>
        </Table>
        {!m.loading && !jobs.length && <p className="px-5 py-8 text-center text-sm text-muted-foreground">{all.length ? "No jobs match." : "No jobs have run on these runners yet."}</p>}
        {jobs.length > shown.length && (
          <div className={cn("flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground")}>
            <span>Showing {shown.length} of {jobs.length}</span>
            <Button variant="outline" size="sm" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, jobs.length - shown.length)} more</Button>
          </div>
        )}
      </Card>
    </>
  );
}
