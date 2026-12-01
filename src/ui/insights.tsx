// Insights: is CI getting slower or flakier? Charts are single-series small multiples
// (never two scales on one plot); every charted value is also in the "Daily numbers" table.

import { memo, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ago, dur, pct } from "../format.js";
import { buildInsights } from "../insights.js";
import { Section } from "./bits";
import { StatCard } from "./headline";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { latestJob, now as storeNow, openLog, readHistory } from "./store";
import type { Insights as Data, Summary } from "./types";

const dayLabel = (ms: number) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
const repoName = (full: string) => full.split("/")[1] ?? full;
const cores = (m: number) => (m / 1000).toFixed(m < 995 ? 2 : 1);
const series: ChartConfig = { v: { label: "Value", color: "var(--chart-1)" } };
type Day = Data["daily"][number];

/** Headline card: the recent half of the window against the half before it. */
function Trend({ title, pick, fmt, higherIsBetter, ins }: { title: string; pick: (s: Summary) => number; fmt: (x: number) => string; higherIsBetter: boolean; ins: Data }) {
  const cur = pick(ins.recent), before = pick(ins.before);
  let note: React.ReactNode = "nothing earlier to compare yet";
  if (Number.isFinite(cur) && Number.isFinite(before)) {
    const diff = cur - before;
    const better = diff > 0 === higherIsBetter;
    note = Math.abs(diff) < Math.max(Math.abs(before) * 0.05, 1e-9)
      ? "about the same as before"
      : <><b className={better ? "text-pass-ink" : "text-fail-ink"}>{diff > 0 ? "▲" : "▼"} {better ? "better" : "worse"}</b> · was {fmt(before)} before</>;
  }
  return <StatCard title={`${title} · last ${ins.half} days`} value={Number.isFinite(cur) ? fmt(cur) : "—"} note={note} />;
}

/** One measure per day as thin bars on its own scale. */
function Daily({ title, days, pick, fmt }: { title: string; days: Day[]; pick: (d: Day) => number; fmt: (x: number) => string }) {
  const rows = days.map((d) => ({ day: dayLabel(d.day), v: Number.isFinite(pick(d)) ? pick(d) : null, d }));
  const top = Math.max(0, ...rows.map((r) => r.v ?? 0));
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 flex justify-between text-xs text-muted-foreground"><span>{title}</span><span className="font-mono tabular-nums">{top > 0 ? fmt(top) : ""}</span></figcaption>
      <ChartContainer config={series} className="aspect-auto h-32 w-full">
        <BarChart data={rows} margin={{ left: 0, right: 0, top: 4, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={6} minTickGap={28} />
          <ChartTooltip cursor={{ fill: "var(--muted)" }} content={({ active, payload }) => {
            const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
            if (!row) return null;
            return (
              <div className="grid gap-0.5 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md">
                <span className="text-muted-foreground">{row.day}</span>
                <b className="text-sm tabular-nums">{row.v === null ? "no jobs" : fmt(row.v)}</b>
                <span className="text-muted-foreground">{row.d.jobs} job{row.d.jobs === 1 ? "" : "s"}{row.d.failed ? `, ${row.d.failed} failed` : ""}</span>
              </div>
            );
          }} />
          <Bar dataKey="v" fill="var(--color-v)" radius={[3, 3, 0, 0]} maxBarSize={8} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
    </figure>
  );
}

function DailyTable({ days }: { days: Day[] }) {
  return (
    <details className="mt-4 text-xs">
      <summary className="w-max cursor-pointer text-muted-foreground">Daily numbers</summary>
      <Table className="mt-2">
        <TableHeader><TableRow><TableHead>Day</TableHead><TableHead className="text-right">Jobs</TableHead><TableHead className="text-right">Failed</TableHead><TableHead className="text-right">Passed</TableHead><TableHead className="text-right">Typical wait</TableHead><TableHead className="text-right">Typical run</TableHead></TableRow></TableHeader>
        <TableBody>
          {days.filter((d) => d.jobs).reverse().map((d) => (
            <TableRow key={d.day} className="tabular-nums"><TableCell>{dayLabel(d.day)}</TableCell><TableCell className="text-right">{d.jobs}</TableCell><TableCell className="text-right">{d.failed}</TableCell><TableCell className="text-right">{pct(d.passRate)}</TableCell><TableCell className="text-right">{dur(d.waitP50)}</TableCell><TableCell className="text-right">{dur(d.runP50)}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
    </details>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;
/** A list row; when GitHub still lists a matching job, the row opens that job's log. */
function Row({ children, repo, job, failedOnly }: { children: React.ReactNode; repo?: string; job?: string; failedOnly?: boolean }) {
  const target = repo && job ? latestJob(repo, job, failedOnly) : null;
  const base = "flex w-full justify-between gap-4 py-2.5 text-left text-[13px]";
  return (
    <li className="border-t first:border-t-0 first:[&>*]:pt-0 last:[&>*]:pb-0">
      {target ? <button type="button" title="Open the latest log" className={cn(base, "-mx-2 w-[calc(100%+1rem)] rounded-md px-2 hover:bg-accent")} onClick={() => openLog(target)}>{children}</button> : <div className={base}>{children}</div>}
    </li>
  );
}

function Flaky({ ins, now }: { ins: Data; now: number }) {
  if (!ins.flaky.length) return <Empty>No flaky jobs: nothing both failed and passed on the same commit.</Empty>;
  return (
    <ul>{ins.flaky.slice(0, 8).map((f) => (
      <Row key={`${f.repo}/${f.name}`} repo={f.repo} job={f.name} failedOnly>
        <div className="min-w-0"><b>{repoName(f.repo)}</b> · {f.name}{f.step && <div className="text-xs text-muted-foreground">usually fails at {f.step}</div>}</div>
        <div className="grid justify-items-end gap-0.5 text-xs whitespace-nowrap"><span className="text-[13px] tabular-nums">{f.flakyCommits} of {f.commits}</span><span className="text-muted-foreground">commits · last {ago(f.lastAt, now)}</span></div>
      </Row>
    ))}</ul>
  );
}

function Steps({ ins }: { ins: Data }) {
  if (!ins.steps.length) return <Empty>Step timings appear once the same job has passed twice.</Empty>;
  const top = Math.max(...ins.steps.map((s) => s.p50));
  return (
    <ul>{ins.steps.map((s) => {
      const moved = Number.isFinite(s.before) && Math.abs(s.p50 - s.before) > s.before * 0.1;
      return (
        <Row key={`${s.repo}/${s.job}/${s.step}`} repo={s.repo} job={s.job}>
          <div className="min-w-0 flex-1">{s.step}<div className="text-xs text-muted-foreground">{repoName(s.repo)} · {s.job}</div><Progress value={(s.p50 / top) * 100} className="mt-1.5 h-1 [&>div]:bg-chart-1" /></div>
          <div className="grid content-start justify-items-end gap-0.5 text-xs whitespace-nowrap">
            <span className="text-[13px] tabular-nums">{dur(s.p50)}</span>
            {moved ? <span><b className={s.p50 > s.before ? "text-fail-ink" : "text-pass-ink"}>{s.p50 > s.before ? "▲ slower" : "▼ faster"}</b><span className="text-muted-foreground"> was {dur(s.before)}</span></span>
              : <span className="text-muted-foreground">{s.runs} runs</span>}
          </div>
        </Row>
      );
    })}</ul>
  );
}

/** Typical wait by hour of day: one hue, darker for longer. */
function Hours({ ins }: { ins: Data }) {
  const top = Math.max(0, ...ins.hours.map((h) => (Number.isFinite(h.waitP50) ? h.waitP50 : 0)));
  return (
    <>
      <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-0.5">
        {ins.hours.map((h) => {
          const lvl = h.jobs && top > 0 && Number.isFinite(h.waitP50) ? 12 + Math.round((h.waitP50 / top) * 88) : 0;
          const text = `${String(h.hour).padStart(2, "0")}:00`;
          return (
            <Tooltip key={h.hour}>
              <TooltipTrigger asChild>
                <i tabIndex={0} aria-label={`${text}, ${h.jobs ? `typical wait ${dur(h.waitP50)}` : "no jobs"}`} className="h-7 rounded-[3px] ring-inset data-[empty=true]:ring-1 data-[empty=true]:ring-border"
                  data-empty={!h.jobs} style={h.jobs ? { background: `color-mix(in srgb, var(--chart-1) ${lvl}%, var(--muted))` } : undefined} />
              </TooltipTrigger>
              <TooltipContent><b>{text}</b> · {h.jobs ? `typical wait ${dur(h.waitP50)}` : "no jobs"} · {h.jobs} job{h.jobs === 1 ? "" : "s"} started</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[11px] text-muted-foreground"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
      <div className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span>shorter wait</span>
        <span className="h-1.5 w-20 rounded-full" style={{ background: "linear-gradient(90deg, color-mix(in srgb, var(--chart-1) 12%, var(--muted)), var(--chart-1))" }} />
        <span>longer wait{top > 0 ? ` (up to ${dur(top)})` : ""}</span>
      </div>
    </>
  );
}

function Usage({ ins }: { ins: Data }) {
  if (!ins.usage.length) return <Card><CardContent><Empty>CPU and memory per job appear after Pitwall has watched a job run from start to finish.</Empty></CardContent></Card>;
  return (
    <Card className="overflow-hidden py-0">
      <Table>
        <TableHeader className="bg-muted/50"><TableRow className="hover:bg-transparent"><TableHead className="pl-4">Job</TableHead><TableHead className="text-right">Typical CPU</TableHead><TableHead className="text-right">Peak CPU</TableHead><TableHead className="text-right">Peak memory</TableHead><TableHead className="pr-4 text-right">Runs</TableHead></TableRow></TableHeader>
        <TableBody>
          {ins.usage.slice(0, 8).map((u) => (
            <TableRow key={`${u.repo}/${u.name}`} className="h-[50px] tabular-nums"><TableCell className="pl-4"><b>{repoName(u.repo)}</b> · {u.name}</TableCell><TableCell className="text-right">{cores(u.cpuAvg)} cores</TableCell><TableCell className="text-right">{cores(u.cpuPeak)} cores</TableCell><TableCell className="text-right">{(u.memPeak / 2 ** 30).toFixed(1)} GB</TableCell><TableCell className="pr-4 text-right">{u.runs}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

// Charts don't need the clock, so this redraws only when history is re-read.
const View = memo(function View({ ins, now }: { ins: Data; now: number }) {
  if (!ins.total.jobs) {
    return <Card><CardHeader><CardTitle>No history yet</CardTitle><CardDescription>Pitwall records each job as it finishes. Trends, flaky jobs and slow steps appear here as history builds up.</CardDescription></CardHeader></Card>;
  }
  const covered = Math.min(ins.daysOfData, ins.days);
  // Draw from the first day that has jobs (two weeks at least), so young history isn't a row of gaps.
  const first = ins.daily.findIndex((d) => d.jobs);
  const days = ins.daily.slice(Math.max(0, Math.min(first, ins.daily.length - 14)));
  return (
    <>
      <div className="grid grid-cols-2 gap-4 @4xl/main:grid-cols-4">
        <StatCard title="Jobs recorded" value={ins.total.jobs} note={`over ${covered} day${covered === 1 ? "" : "s"} · Pitwall keeps 90`} />
        <Trend title="Pass rate" pick={(s) => s.passRate} fmt={pct} higherIsBetter ins={ins} />
        <Trend title="Typical wait" pick={(s) => s.waitP50} fmt={dur} higherIsBetter={false} ins={ins} />
        <Trend title="Typical run" pick={(s) => s.runP50} fmt={dur} higherIsBetter={false} ins={ins} />
      </div>
      {ins.etaError.jobs >= 5 && (
        <p className="-mt-3 text-xs text-muted-foreground">Start estimates in the queue were off by a typical {dur(ins.etaError.typical)}, over {ins.etaError.jobs} jobs that waited.</p>
      )}
      <Section title="Day by day" note={`last ${days.length} days`}>
        <Card><CardContent>
          <div className="grid gap-6 @3xl/main:grid-cols-3">
            <Daily title="Pass rate" days={days} pick={(d) => d.passRate} fmt={pct} />
            <Daily title="Typical wait" days={days} pick={(d) => d.waitP50} fmt={dur} />
            <Daily title="Typical run" days={days} pick={(d) => d.runP50} fmt={dur} />
          </div>
          <DailyTable days={days} />
        </CardContent></Card>
      </Section>
      <div className="grid items-start gap-x-6 gap-y-7 @3xl/main:grid-cols-2">
        <div className="grid gap-7">
          <Section title="Flaky jobs" note="failed and passed on the same commit"><Card><CardContent><Flaky ins={ins} now={now} /></CardContent></Card></Section>
          <Section title="When jobs wait" note="by hour a job was queued"><Card><CardContent><Hours ins={ins} /></CardContent></Card></Section>
        </div>
        <Section title="Slowest steps" note="typical time in passing jobs"><Card><CardContent><Steps ins={ins} /></CardContent></Card></Section>
      </div>
      <Section title="What jobs use" note="sampled from the runner pod while it ran"><Usage ins={ins} /></Section>
    </>
  );
});

export function Insights() {
  const [view, setView] = useState<{ ins: Data; now: number } | { failed: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => readHistory()
      .then((history) => { if (live) setView({ ins: buildInsights(history, storeNow()) as unknown as Data, now: storeNow() }); })
      .catch((e) => { if (live) setView({ failed: String(e?.message ?? e) }); });
    load();
    const timer = setInterval(load, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [attempt]);
  if (!view) {
    // The same shape as the screen, so nothing jumps when the numbers arrive.
    return (
      <>
        <div className="grid grid-cols-2 gap-4 @4xl/main:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Card key={i} className="gap-2 py-5"><CardHeader><Skeleton className="h-4 w-28" /><Skeleton className="h-8 w-20" /></CardHeader></Card>)}</div>
        <Card><CardContent><Skeleton className="h-40 w-full" /></CardContent></Card>
      </>
    );
  }
  if ("failed" in view) {
    return (
      <Card>
        <CardHeader><CardTitle>Couldn't load history</CardTitle><CardDescription className="selectable">{view.failed}</CardDescription></CardHeader>
        <CardContent><Button variant="outline" size="sm" onClick={() => { setView(null); setAttempt(attempt + 1); }}>Try again</Button></CardContent>
      </Card>
    );
  }
  return <View ins={view.ins} now={view.now} />;
}
