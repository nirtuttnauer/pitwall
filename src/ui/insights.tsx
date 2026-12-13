// Insights: is CI getting slower or flakier? Charts are single-series small multiples
// (never two scales on one plot); every charted value is also in the "Daily numbers" table.

import {
  Check,
  CircleCheck,
  Copy,
  Hourglass,
  ListChecks,
  ScrollText,
  Timer,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn, errorText } from "@/lib/utils";
import { ago, dur, pct } from "../format.js";
import { Section } from "./bits";
import { StatCard } from "./headline";
import { InsightsLoading } from "./loading";
import { buildInsights, type Fix, failureReasons, fixFirst, REASON_LABEL, replay, rightSize } from "./logic";
import { latestJob, openLog, readHealth, readHistory, now as storeNow } from "./store";
import type {
  Insights as Data,
  HealthSample,
  HistoryRecord,
  RightSize,
  RightSizeRepo,
  RightSizeVerdict,
  Summary,
  Target,
} from "./types";

const dayLabel = (ms: number) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
const repoName = (full: string) => full.split("/")[1] ?? full;
/** A short duration for an axis: 45s, 3m, 1.5h. */
const minutes = (ms: number) =>
  ms < 60e3 ? `${Math.round(ms / 1000)}s` : ms < 3600e3 ? `${Math.round(ms / 60e3)}m` : `${(ms / 3600e3).toFixed(1)}h`;
const cores = (m: number) => (m / 1000).toFixed(m < 995 ? 2 : 1);
// The same blue as every Machine health chart.
const series: ChartConfig = { v: { label: "Value", color: "var(--series-1)" } };
type Day = Data["daily"][number];

/** Headline card: the recent half of the window against the half before it. */
function Trend({
  icon,
  title,
  pick,
  fmt,
  higherIsBetter,
  ins,
}: {
  icon: React.ReactNode;
  title: string;
  pick: (s: Summary) => number;
  fmt: (x: number) => string;
  higherIsBetter: boolean;
  ins: Data;
}) {
  const cur = pick(ins.recent),
    before = pick(ins.before);
  let note: React.ReactNode = "no earlier period yet";
  if (Number.isFinite(cur) && Number.isFinite(before)) {
    const diff = cur - before;
    const better = diff > 0 === higherIsBetter;
    note =
      Math.abs(diff) < Math.max(Math.abs(before) * 0.05, 1e-9) ? (
        "about the same as before"
      ) : (
        <>
          <b className={cn("inline-flex items-center gap-1 font-medium", better ? "text-pass-ink" : "text-fail-ink")}>
            {diff > 0 ? (
              <TrendingUp aria-hidden="true" className="size-3.5" />
            ) : (
              <TrendingDown aria-hidden="true" className="size-3.5" />
            )}
            {better ? "better" : "worse"}
          </b>{" "}
          · was {fmt(before)} before
        </>
      );
  }
  return (
    <StatCard
      icon={icon}
      title={`${title} · last ${ins.half} days`}
      value={Number.isFinite(cur) ? fmt(cur) : "—"}
      note={note}
    />
  );
}

interface BarRow {
  label: string;
  v: number | null;
  note: string;
  /** Drawn in amber: an hour the host reported under-voltage. */
  flag?: boolean;
}

/** One measure over time as thin bars on its own scale, drawn like the Machine health charts. */
function Bars({
  title,
  rows,
  fmt,
  axis = fmt,
  none,
  limit,
  max,
}: {
  title: string;
  rows: BarRow[];
  fmt: (x: number) => string;
  axis?: (x: number) => string;
  none: string;
  limit?: { y: number; label: string };
  /** A fixed top for the scale, such as 1 for a share. */
  max?: number;
}) {
  const top = Math.max(0, ...rows.map((r) => r.v ?? 0));
  const shown = rows.filter((r) => r.v !== null);
  // The chart is a picture to a screen reader; the "Daily numbers" table and the tooltips carry every value.
  const summary = shown.length
    ? `${title}, ${rows[0].label} to ${rows[rows.length - 1].label}: highest ${fmt(top)}${limit ? `, limit ${fmt(limit.y)}` : ""}`
    : `${title}: ${none}`;
  return (
    <figure className="min-w-0" role="img" aria-label={summary}>
      <figcaption className="mb-2 text-xs text-muted-foreground">{title}</figcaption>
      <ChartContainer config={series} className="aspect-auto h-36 w-full">
        <BarChart data={rows} margin={{ left: 0, right: 4, top: 6, bottom: 0 }} accessibilityLayer={false}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} minTickGap={28} />
          <YAxis
            width={40}
            tickLine={false}
            axisLine={false}
            tickCount={3}
            ticks={max ? [0, max / 2, max] : undefined}
            tickFormatter={axis}
            domain={[0, max ?? ((most: number) => Math.max(most, limit?.y ?? 0) * 1.1 || 1)]}
          />
          {limit && (
            <ReferenceLine
              y={limit.y}
              stroke="var(--fail)"
              strokeDasharray="4 4"
              strokeOpacity={0.55}
              label={{ value: limit.label, position: "insideTopLeft", fontSize: 10, fill: "var(--muted-foreground)" }}
            />
          )}
          <ChartTooltip
            cursor={{ fill: "var(--muted)" }}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as BarRow | undefined) : undefined;
              if (!row) return null;
              return (
                <div className="grid gap-0.5 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md">
                  <span className="text-muted-foreground">{row.label}</span>
                  <b className="text-sm tabular-nums">{row.v === null ? none : fmt(row.v)}</b>
                  {row.note && <span className="text-muted-foreground">{row.note}</span>}
                </div>
              );
            }}
          />
          <Bar dataKey="v" fill="var(--color-v)" radius={[3, 3, 0, 0]} maxBarSize={8} isAnimationActive={false}>
            {rows.map((r, i) => (
              <Cell key={i} fill={r.flag ? "var(--run)" : "var(--color-v)"} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </figure>
  );
}

/** One measure per day. */
function Daily({
  title,
  days,
  pick,
  fmt,
  axis,
  max,
}: {
  title: string;
  days: Day[];
  pick: (d: Day) => number;
  fmt: (x: number) => string;
  axis?: (x: number) => string;
  max?: number;
}) {
  const rows = days.map((d) => ({
    label: dayLabel(d.day),
    v: Number.isFinite(pick(d)) ? pick(d) : null,
    note: `${d.jobs} job${d.jobs === 1 ? "" : "s"}${d.failed ? `, ${d.failed} failed` : ""}`,
  }));
  return <Bars title={title} rows={rows} fmt={fmt} axis={axis} max={max} none="no jobs" />;
}

function DailyTable({ days }: { days: Day[] }) {
  return (
    <details className="mt-4 text-xs">
      <summary className="w-max cursor-pointer text-muted-foreground">Daily numbers</summary>
      <Table className="mt-2">
        <TableHeader>
          <TableRow>
            <TableHead>Day</TableHead>
            <TableHead className="text-right">Jobs</TableHead>
            <TableHead className="text-right">Failed</TableHead>
            <TableHead className="text-right">Passed</TableHead>
            <TableHead className="text-right">Typical wait</TableHead>
            <TableHead className="text-right">Typical run</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {days
            .filter((d) => d.jobs)
            .reverse()
            .map((d) => (
              <TableRow key={d.day} className="tabular-nums">
                <TableCell>{dayLabel(d.day)}</TableCell>
                <TableCell className="text-right">{d.jobs}</TableCell>
                <TableCell className="text-right">{d.failed}</TableCell>
                <TableCell className="text-right">{pct(d.passRate)}</TableCell>
                <TableCell className="text-right">{dur(d.waitP50)}</TableCell>
                <TableCell className="text-right">{dur(d.runP50)}</TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
    </details>
  );
}

/** A section with nothing to show yet says so in one quiet line, without a box around it. */
const Empty = ({ children }: { children: React.ReactNode }) => (
  <p className="text-[13px] text-muted-foreground">{children}</p>
);
/** A list row; when GitHub still lists a matching job, the row opens that job's log. */
function Row({
  children,
  repo,
  job,
  failedOnly,
}: {
  children: React.ReactNode;
  repo?: string;
  job?: string;
  failedOnly?: boolean;
}) {
  const target = repo && job ? latestJob(repo, job, failedOnly) : null;
  // A fixed figure column, so the bars on every row end at the same place; the last slot shows
  // which rows open a log, and stays empty on the ones that cannot.
  const base =
    "grid w-full grid-cols-[minmax(0,1fr)_9rem_1rem] items-start gap-4 py-2.5 text-left text-[13px] [&>*:nth-child(2)]:min-w-0";
  return (
    <li className="border-t first:border-t-0 first:[&>*]:pt-0 last:[&>*]:pb-0">
      {target ? (
        <button
          type="button"
          title="Open the latest log"
          className={cn(base, "group -mx-2 w-[calc(100%+1rem)] rounded-md px-2 hover:bg-accent")}
          onClick={() => openLog(target)}
        >
          {children}
          <ScrollText
            aria-hidden="true"
            className="mt-0.5 size-3.5 text-muted-foreground/60 transition-colors group-hover:text-foreground"
          />
        </button>
      ) : (
        <div className={base}>
          {children}
          <span />
        </div>
      )}
    </li>
  );
}

function Flaky({ ins, now }: { ins: Data; now: number }) {
  if (!ins.flaky.length) return <Empty>No flaky jobs: nothing both failed and passed on the same commit.</Empty>;
  return (
    <ul>
      {ins.flaky.slice(0, 8).map((f) => (
        <Row key={`${f.repo}/${f.name}`} repo={f.repo} job={f.name} failedOnly>
          <div className="min-w-0">
            <b>{repoName(f.repo)}</b> · {f.name}
            {f.step && <div className="text-xs text-muted-foreground">usually fails at {f.step}</div>}
          </div>
          <div className="grid justify-items-end gap-0.5 text-right text-xs">
            <span className="text-[13px] tabular-nums">
              {f.flakyCommits} of {f.commits}
            </span>
            <span className="text-muted-foreground">commits · last {ago(f.lastAt, now)}</span>
          </div>
        </Row>
      ))}
    </ul>
  );
}

function Steps({ ins }: { ins: Data }) {
  if (!ins.steps.length) return <Empty>Step timings appear once the same job has passed twice.</Empty>;
  const top = Math.max(...ins.steps.map((s) => s.p50));
  return (
    <ul>
      {ins.steps.slice(0, 6).map((s) => {
        const moved = Number.isFinite(s.before) && Math.abs(s.p50 - s.before) > s.before * 0.1;
        return (
          <Row key={`${s.repo}/${s.job}/${s.step}`} repo={s.repo} job={s.job}>
            <div className="min-w-0 flex-1">
              {s.step}
              <div className="text-xs text-muted-foreground">
                {repoName(s.repo)} · {s.job}
              </div>
              <Progress value={(s.p50 / top) * 100} className="mt-1.5 h-1 [&>div]:bg-(--series-1)" />
            </div>
            <div className="grid content-start justify-items-end gap-0.5 text-right text-xs">
              <span className="text-[13px] tabular-nums">{dur(s.p50)}</span>
              {moved ? (
                <span>
                  <b className={s.p50 > s.before ? "text-fail-ink" : "text-pass-ink"}>
                    {s.p50 > s.before ? "▲ slower" : "▼ faster"}
                  </b>
                  <span className="text-muted-foreground"> was {dur(s.before)}</span>
                </span>
              ) : (
                <span className="text-muted-foreground">{s.runs} runs</span>
              )}
            </div>
          </Row>
        );
      })}
    </ul>
  );
}

/** Typical wait by hour of day: one hue, darker for longer. */
function Hours({ ins }: { ins: Data }) {
  const top = Math.max(0, ...ins.hours.map((h) => (Number.isFinite(h.waitP50) ? h.waitP50 : 0)));
  // One tab stop for the whole day; the arrow keys walk the hours (each one's tooltip follows focus).
  const [at, setAt] = useState(0);
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: 23 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(23, to));
    setAt(next);
    (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <>
      <div
        role="toolbar"
        aria-label="Typical wait by hour of day. Use the arrow keys to move between hours."
        onKeyDown={move}
        className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-0.5"
      >
        {ins.hours.map((h) => {
          const lvl = h.jobs && top > 0 && Number.isFinite(h.waitP50) ? 12 + Math.round((h.waitP50 / top) * 88) : 0;
          const text = `${String(h.hour).padStart(2, "0")}:00`;
          const i = ins.hours.indexOf(h);
          return (
            <Tooltip key={h.hour}>
              <TooltipTrigger asChild>
                <i
                  role="img"
                  // Focus is how the keyboard reaches each hour's tooltip.
                  tabIndex={i === at ? 0 : -1}
                  onFocus={() => setAt(i)}
                  aria-label={`${text}, ${h.jobs ? `typical wait ${dur(h.waitP50)}` : "no jobs"}`}
                  className="h-7 rounded-[3px] ring-inset data-[empty=true]:ring-1 data-[empty=true]:ring-border"
                  data-empty={!h.jobs}
                  style={
                    h.jobs ? { background: `color-mix(in srgb, var(--series-1) ${lvl}%, var(--muted))` } : undefined
                  }
                />
              </TooltipTrigger>
              <TooltipContent>
                <b>{text}</b> · {h.jobs ? `typical wait ${dur(h.waitP50)}` : "no jobs"} · {h.jobs} job
                {h.jobs === 1 ? "" : "s"} started
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[11px] text-muted-foreground">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
      <div className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span>shorter wait</span>
        <span
          className="h-1.5 w-20 rounded-full"
          style={{
            background:
              "linear-gradient(90deg, color-mix(in srgb, var(--series-1) 12%, var(--muted)), var(--series-1))",
          }}
        />
        <span>longer wait{top > 0 ? ` (up to ${dur(top)})` : ""}</span>
      </div>
    </>
  );
}

function Usage({ ins }: { ins: Data }) {
  if (!ins.usage.length)
    return <Empty>CPU and memory per job appear after Pitwall has watched a job run from start to finish.</Empty>;
  return (
    <Card className="overflow-hidden py-0">
      <Table>
        <TableHeader className="bg-muted/50">
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-4">Job</TableHead>
            <TableHead className="hidden text-right @lg/main:table-cell">Typical CPU</TableHead>
            <TableHead className="text-right">Peak CPU</TableHead>
            <TableHead className="text-right">Peak memory</TableHead>
            <TableHead className="pr-4 text-right">Runs</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ins.usage.slice(0, 8).map((u) => (
            <TableRow key={`${u.repo}/${u.name}`} className="h-[50px] tabular-nums">
              <TableCell className="pl-4">
                <b>{repoName(u.repo)}</b> · {u.name}
              </TableCell>
              <TableCell className="hidden text-right @lg/main:table-cell">{cores(u.cpuAvg)} cores</TableCell>
              <TableCell className="text-right">{cores(u.cpuPeak)} cores</TableCell>
              <TableCell className="text-right">{(u.memPeak / 2 ** 30).toFixed(1)} GB</TableCell>
              <TableCell className="pr-4 text-right">{u.runs}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

type Sample = HealthSample;
const HOUR = 3600e3;

/** The last two days of the hosts' health, hour by hour: the worst load and temperature in each. */
function Health({ samples, now }: { samples: Sample[]; now: number }) {
  const from = Math.floor((now - 47 * HOUR) / HOUR) * HOUR;
  const recent = samples.filter((s) => s.t >= from);
  if (recent.length < 10)
    return (
      <Empty>
        Runner health appears after Pitwall has watched the host for a little while: it takes one sample a minute.
      </Empty>
    );
  const hours = Array.from({ length: 48 }, (_, i) => {
    const start = from + i * HOUR,
      inside = recent.filter((s) => s.t >= start && s.t < start + HOUR);
    const max = (xs: (number | undefined)[]) => {
      const v = xs.filter((x): x is number => Number.isFinite(x));
      return v.length ? Math.max(...v) : null;
    };
    return {
      label: new Date(start).toLocaleString([], { weekday: "short", hour: "numeric" }),
      load: max(inside.map((s) => s.load)),
      temp: max(inside.map((s) => s.temp)),
      under: inside.some((s) => s.under),
      n: inside.length,
    };
  });
  // The service manager's restart counter only moves when k3s was restarted.
  let restarts = 0;
  const counts = recent.filter((s) => Number.isFinite(s.restarts)).sort((a, b) => a.t - b.t);
  for (let i = 1; i < counts.length; i++)
    if (counts[i].target === counts[i - 1].target && counts[i].restarts !== counts[i - 1].restarts) restarts++;
  const watched = hours.filter((h) => h.n).length,
    under = hours.filter((h) => h.under).length;
  const note = (h: (typeof hours)[number]) => (h.under ? "under-voltage" : "");
  return (
    <Card>
      <CardContent>
        <div className="grid gap-6 @3xl/main:grid-cols-2">
          <Bars
            title="Highest load per core, by hour"
            rows={hours.map((h) => ({ label: h.label, v: h.load, note: note(h), flag: h.under }))}
            fmt={(x) => x.toFixed(1)}
            none="not watched"
            limit={{ y: 1, label: "1 per core" }}
          />
          <Bars
            title="Highest temperature, by hour"
            rows={hours.map((h) => ({ label: h.label, v: h.temp, note: note(h), flag: h.under }))}
            fmt={(x) => `${Math.round(x)}°`}
            none="not watched"
            limit={{ y: 80, label: "soft limit" }}
          />
        </div>
        {under > 0 && (
          <div className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground">
            <i aria-hidden="true" className="size-2 rounded-[2px] bg-run" />
            an hour the host reported under-voltage
          </div>
        )}
        <p className="mt-4 text-xs text-muted-foreground">
          In the {watched} hour{watched === 1 ? "" : "s"} watched: k3s restarted{" "}
          <b className={restarts ? "text-fail-ink" : "text-foreground"}>
            {restarts} time{restarts === 1 ? "" : "s"}
          </b>{" "}
          and the host reported under-voltage in{" "}
          <b className={under ? "text-run-ink" : "text-foreground"}>{under} of them</b>. A load per core above 1 means
          jobs are waiting for CPU.
        </p>
      </CardContent>
    </Card>
  );
}

/** What to fix first: failures ranked by the bay time they burned. */
function FixFirst({ list }: { list: Fix[] }) {
  if (!list.length) return <Empty>No failures in the last 30 days.</Empty>;
  return (
    <Card>
      <CardContent>
        <ul>
          {list.slice(0, 6).map((g) => (
            <Row key={`${g.repo}/${g.name}/${g.step}`} repo={g.repo} job={g.name} failedOnly>
              <div className="min-w-0 flex-1">
                <b>{repoName(g.repo)}</b> · {g.name}
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span>{g.step ? `fails at ${g.step}` : "fails before its first step"}</span>
                  {g.reason && (
                    <span className="rounded-md border px-1.5 text-[11px] leading-[18px]">
                      {REASON_LABEL[g.reason]}
                    </span>
                  )}
                </div>
                {/* The cost of each against the costliest, so the ranking reads at a glance. */}
                <Progress value={(g.lostMs / list[0].lostMs) * 100} className="mt-1.5 h-1 [&>div]:bg-(--series-1)" />
              </div>
              <div className="grid content-start justify-items-end gap-0.5 text-right text-xs">
                <span className="text-[13px] tabular-nums">{dur(g.lostMs)} of bay time</span>
                <span className="text-muted-foreground">
                  {g.count} failure{g.count === 1 ? "" : "s"}
                </span>
              </div>
            </Row>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** The same 30 days of jobs replayed through more bays. It reports; it changes nothing. */
function MoreBays({
  history,
  bays,
  nodeMem,
  now,
}: {
  history: HistoryRecord[];
  bays: number;
  nodeMem: number;
  now: number;
}) {
  if (!bays) return <Empty>Waiting for the cluster to say how many bays it has.</Empty>;
  const rows = [bays, bays + 1, bays + 2].map((n) => ({ n, ...replay(history, n, now, { nodeMem: nodeMem || NaN }) }));
  if (rows[0].jobs < 10) return <Empty>This needs at least ten finished jobs in history.</Empty>;
  // What jobs really waited, start to finish: the replay only counts waiting for a free bay.
  const since = now - 30 * 864e5;
  const real = history
    .flatMap((r) => (r.created && r.started && r.created >= since ? [r.started - r.created] : []))
    .sort((a, b) => a - b);
  const measured = real.length ? real[Math.floor(real.length / 2)] : NaN;
  // When no job ever waited for a bay, three identical rows of zeros say less than one sentence.
  const same = rows.every((r) => r.waitP90 === rows[0].waitP90 && r.memOver === rows[0].memOver);
  if (same && rows[0].waitP90 < 1000)
    return (
      <Card className="px-5 py-4 text-[13px]">
        <p>
          With {bays} bay{bays === 1 ? "" : "s"}, none of the last {rows[0].jobs} jobs had to wait for a free one, so
          more bays would not shorten waits.
          {Number.isFinite(measured) && measured >= 1000 && (
            <span className="text-muted-foreground">
              {" "}
              The typical wait of {dur(measured)} is GitHub and the runner getting a job started.
            </span>
          )}
        </p>
      </Card>
    );
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <Table>
        <TableHeader className="bg-muted/50">
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-4">Bays</TableHead>
            <TableHead className="text-right">Typical wait</TableHead>
            <TableHead className="hidden text-right @lg/main:table-cell">Slowest 10% wait</TableHead>
            <TableHead
              className="pr-4 text-right"
              title="Job starts at which the jobs running together needed more memory than the node has"
            >
              Over memory
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={r.n} className="h-11 tabular-nums">
              <TableCell className="pl-4">
                <b>{r.n}</b>
                {i === 0 && (
                  <span className="text-muted-foreground">
                    {" "}
                    · as now{Number.isFinite(measured) ? `, really waited ${dur(measured)}` : ""}
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right">{dur(r.waitP50)}</TableCell>
              <TableCell className="hidden text-right @lg/main:table-cell">{dur(r.waitP90)}</TableCell>
              <TableCell className={`pr-4 text-right ${r.memOver > 0.05 ? "text-fail-ink" : ""}`}>
                {pct(r.memOver)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        {rows[0].jobs} jobs from the last 30 days, each taking as long as it really did. On an overloaded host more bays
        also make every job slower, which this does not count, so read the gains as a best case.
      </p>
    </Card>
  );
}

const gb = (b: number) => `${(b / 2 ** 30).toFixed(1)} GB`;
const VALUES = "selectable min-w-0 flex-1 overflow-x-auto rounded-md bg-muted/50 px-3 py-2 font-mono leading-[1.55]";
const VERDICT: Record<RightSizeVerdict, { text: string; tone: string }> = {
  over: { text: "asks for too much", tone: "text-pass-ink" },
  under: { text: "asks for too little", tone: "text-fail-ink" },
  "no-request": { text: "asks for nothing", tone: "text-fail-ink" },
  fits: { text: "fits", tone: "text-muted-foreground" },
  "few-runs": { text: "too few runs yet", tone: "text-muted-foreground" },
};

/** A quiet button that copies the scale set's values. */
function CopyValues({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
      onClick={() =>
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {})
      }
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy values"}
    </Button>
  );
}

const asked = (r: RightSizeRepo) =>
  Number.isFinite(r.request.cpuM)
    ? `${cores(r.request.cpuM)} cores${Number.isFinite(r.request.mem) ? ` · ${gb(r.request.mem)}` : ""}`
    : "nothing";

/** What the suggestions would do to the target's bays. */
function bayLine(t: RightSize["targets"][number], changing: boolean) {
  if (t.manualBays) return "Bays on this target are set by hand, so requests don't change how many it has.";
  if (!changing) return "Every repo fits its request, so the bays stay as they are.";
  if (!Number.isFinite(t.baysAfter)) return "";
  if (!Number.isFinite(t.baysNow)) return `With the suggested requests it would have ${t.baysAfter} bays.`;
  if (t.baysAfter === t.baysNow) return `With the suggested requests it keeps ${t.baysNow} bays.`;
  return `With the suggested requests it would have ${t.baysAfter} bays instead of ${t.baysNow}.`;
}

/** Each repo's runner request against what its jobs really used, with a suggestion. It changes nothing. */
function RightSizing({ targets, history, now }: { targets: Target[]; history: HistoryRecord[]; now: number }) {
  const rs = rightSize(targets, history, now);
  const shown = rs.targets.filter((t) => t.repos.length);
  if (!shown.some((t) => t.repos.some((r) => r.suggest)))
    return (
      <Empty>
        Suggestions appear once Pitwall has watched {rs.minRuns} jobs of a repo run in the last {rs.days} days.
      </Empty>
    );
  return (
    <div className="grid gap-4">
      {shown.map((t) => {
        const fixes = t.repos.filter((r) => r.yaml && r.verdict !== "fits");
        return (
          <Card key={t.id} className="gap-0 overflow-hidden py-0">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4">{shown.length > 1 ? t.name : "Repo"}</TableHead>
                  <TableHead className="hidden text-right @lg/main:table-cell">Asks for</TableHead>
                  <TableHead className="text-right" title="The 95th percentile of each job's peak">
                    Jobs used
                  </TableHead>
                  <TableHead className="text-right">Suggested</TableHead>
                  <TableHead className="pr-4 text-right">Request</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.repos.map((r) => (
                  <TableRow key={r.repo} className="h-11 tabular-nums">
                    <TableCell className="pl-4">
                      <b>{repoName(r.repo)}</b>
                      <span className="text-muted-foreground"> · {r.runs} runs</span>
                    </TableCell>
                    <TableCell className="hidden text-right @lg/main:table-cell">
                      {asked(r)}
                      {r.request.assumed && <span className="text-muted-foreground"> (largest)</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.runs ? `${cores(r.used.cpuP95)} cores · ${gb(r.used.memMax)}` : "–"}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.suggest ? `${cores(r.suggest.cpuM)} cores · ${gb(r.suggest.mem)}` : "–"}
                    </TableCell>
                    <TableCell className={`pr-4 text-right ${VERDICT[r.verdict].tone}`}>
                      {VERDICT[r.verdict].text}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="grid gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
              <p>
                {bayLine(t, fixes.length > 0)} Suggestions add 20% over the busiest typical peak for CPU and 25% for
                memory.
              </p>
              {fixes.map((r) => (
                <details key={r.repo}>
                  <summary className="w-max cursor-pointer">Values for {repoName(r.repo)}</summary>
                  <div className="mt-2 flex items-start gap-2">
                    <pre className={VALUES}>{r.yaml}</pre>
                    <CopyValues text={r.yaml ?? ""} />
                  </div>
                </details>
              ))}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

// Charts don't need the clock, so this redraws only when history is re-read.
const View = memo(function View({
  ins,
  now,
  history,
  samples,
  bays,
  nodeMem,
  targets,
}: {
  ins: Data;
  now: number;
  history: HistoryRecord[];
  samples: Sample[];
  bays: number;
  nodeMem: number;
  targets: Target[];
}) {
  if (!ins.total.jobs) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>No history yet</CardTitle>
          <CardDescription>
            Pitwall records each job as it finishes. Trends, flaky jobs and slow steps appear here as history builds up.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const covered = Math.min(ins.daysOfData, ins.days);
  // Draw from the first day that has jobs (two weeks at least), so young history isn't a row of gaps.
  const first = ins.daily.findIndex((d) => d.jobs);
  const days = ins.daily.slice(Math.max(0, Math.min(first, ins.daily.length - 14)));
  return (
    <>
      <div className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-4">
        <StatCard
          icon={<ListChecks />}
          title="Jobs recorded"
          value={ins.total.jobs}
          note={`over ${covered} day${covered === 1 ? "" : "s"}, of 90 kept`}
        />
        <Trend icon={<CircleCheck />} title="Pass rate" pick={(s) => s.passRate} fmt={pct} higherIsBetter ins={ins} />
        <Trend
          icon={<Hourglass />}
          title="Typical wait"
          pick={(s) => s.waitP50}
          fmt={dur}
          higherIsBetter={false}
          ins={ins}
        />
        <Trend icon={<Timer />} title="Typical run" pick={(s) => s.runP50} fmt={dur} higherIsBetter={false} ins={ins} />
      </div>
      <Section title="Fix first" note="failures in the last 30 days, by the bay time they burned">
        <FixFirst list={fixFirst(history, failureReasons(history, samples), now)} />
      </Section>
      {ins.etaError.jobs >= 5 && (
        <p className="-mt-3 text-xs text-muted-foreground">
          Start estimates in the queue were off by a typical {dur(ins.etaError.typical)}, over {ins.etaError.jobs} jobs
          that waited.
        </p>
      )}
      <Section title="Day by day" note={`last ${days.length} days`}>
        <Card>
          <CardContent>
            <div className="grid gap-6 @3xl/main:grid-cols-3">
              <Daily title="Pass rate" days={days} pick={(d) => d.passRate} fmt={pct} max={1} />
              <Daily title="Typical wait" days={days} pick={(d) => d.waitP50} fmt={dur} axis={minutes} />
              <Daily title="Typical run" days={days} pick={(d) => d.runP50} fmt={dur} axis={minutes} />
            </div>
            <DailyTable days={days} />
          </CardContent>
        </Card>
      </Section>
      <div className="grid items-start gap-x-6 gap-y-7 @3xl/main:grid-cols-2">
        <div className="grid gap-7">
          <Section title="Flaky jobs" note="failed and passed on the same commit">
            {ins.flaky.length ? (
              <Card>
                <CardContent>
                  <Flaky ins={ins} now={now} />
                </CardContent>
              </Card>
            ) : (
              <Empty>None: nothing both failed and passed on the same commit.</Empty>
            )}
          </Section>
          <Section title="When jobs wait" note="by hour a job was queued">
            <Card>
              <CardContent>
                <Hours ins={ins} />
              </CardContent>
            </Card>
          </Section>
        </div>
        <Section title="Slowest steps" note="typical time in passing jobs">
          {ins.steps.length ? (
            <Card>
              <CardContent>
                <Steps ins={ins} />
              </CardContent>
            </Card>
          ) : (
            <Empty>Step timings appear once the same job has passed twice.</Empty>
          )}
        </Section>
      </div>
      <Section title="Runner health" note="the last two days">
        <Health samples={samples} now={now} />
      </Section>
      <Section title="More bays?" note="the last 30 days replayed">
        <MoreBays history={history} bays={bays} nodeMem={nodeMem} now={now} />
      </Section>
      <Section title="What jobs use" note="sampled from the runner pod while it ran">
        <Usage ins={ins} />
      </Section>
      <Section title="Right-size runners" note="each repo's runner request against what its jobs used, last 14 days">
        <RightSizing targets={targets} history={history} now={now} />
      </Section>
    </>
  );
});

/** What right-sizing reads of the targets, so the charts don't redraw on every poll. */
const sizingShape = (targets: Target[]) =>
  JSON.stringify(
    targets.map((t) => [
      t.id,
      t.name,
      t.runnerCpuM,
      t.slotsPerNode,
      t.runnerRequests,
      t.repos?.map((r) => `${r.owner}/${r.name}`),
      t.nodes.map((n) => [n.cpuM, n.mem, n.ready, n.schedulable]),
    ]),
  );

export function Insights({ bays, nodeMem, targets }: { bays: number; nodeMem: number; targets: Target[] }) {
  const shape = sizingShape(targets);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` is what right-sizing reads of `targets`
  const steady = useMemo(() => targets, [shape]);
  const [view, setView] = useState<
    { ins: Data; now: number; history: HistoryRecord[]; samples: Sample[] } | { failed: string } | null
  >(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry button: bumping it loads again
  useEffect(() => {
    let live = true;
    const load = () =>
      Promise.all([readHistory(), readHealth()])
        .then(([history, samples]) => {
          if (live) setView({ ins: buildInsights(history, storeNow()), now: storeNow(), history, samples });
        })
        .catch((e) => {
          if (live) setView({ failed: errorText(e) });
        });
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [attempt]);
  if (!view) {
    // The same shape as the screen, so nothing jumps when the numbers arrive.
    return <InsightsLoading />;
  }
  if ("failed" in view) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Couldn't load history</CardTitle>
          <CardDescription className="selectable">{view.failed}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setView(null);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        </CardContent>
      </Card>
    );
  }
  return (
    <View
      ins={view.ins}
      now={view.now}
      history={view.history}
      samples={view.samples}
      bays={bays}
      nodeMem={nodeMem}
      targets={steady}
    />
  );
}
