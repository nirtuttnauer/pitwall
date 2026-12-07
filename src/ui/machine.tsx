// Machine: one target host's health and performance over time, opened from its node in the
// sidebar. Live readings up top, then graphs from the health samples Pitwall keeps (one a
// minute, 30 days). Every graph is a single measure on its own scale, like Insights.

import { useEffect, useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { dur, hourLabel, pct, timeLabel } from "../format.js";
import { bucketHealth, healthSummary, stepFor } from "../machine.js";
import { Section } from "./bits";
import { StatCard } from "./headline";
import { openMachine, readHealth, useStore } from "./store";
import type { HealthSample, Model, Target, Vitals } from "./types";

const MIN = 60_000,
  HOUR = 3600_000,
  DAY = 864e5;
const RANGES = { "1h": HOUR, "6h": 6 * HOUR, "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY } as const;
type RangeKey = keyof typeof RANGES;
const series: ChartConfig = { v: { label: "Value", color: "var(--chart-1)" } };

type Row = ReturnType<typeof bucketHealth>[number] & Record<string, number | null>;
type Fmt = (x: number) => string;

const GB = 2 ** 30;
const percent: Fmt = (x) => pct(x);
const rate: Fmt = (x) =>
  x >= 1e6
    ? `${(x / 1e6).toFixed(x >= 1e7 ? 0 : 1)} MB/s`
    : x >= 1e3
      ? `${Math.round(x / 1e3)} KB/s`
      : `${Math.round(x)} B/s`;
const shortRate: Fmt = (x) =>
  x >= 1e6 ? `${Math.round(x / 1e6)}M` : x >= 1e3 ? `${Math.round(x / 1e3)}K` : `${Math.round(x)}`;
const uptime = (secs: number) =>
  secs >= 86400 ? `${Math.floor(secs / 86400)}d ${Math.floor((secs % 86400) / 3600)}h` : dur(secs * 1000);
const day = (ms: number) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
const when = (ms: number, range: number) => (range > DAY ? `${day(ms)}, ${timeLabel(ms)}` : timeLabel(ms));

/** Throttle bits from `vcgencmd get_throttled`: 0-3 are "now", 16-19 "since boot". */
function powerFlags(v: Vitals | null) {
  const f = typeof v?.throttled === "string" ? parseInt(v.throttled, 16) : NaN;
  if (!Number.isFinite(f)) return null;
  const bit = (b: number) => (f & (1 << b)) !== 0;
  return {
    under: bit(0),
    capped: bit(1),
    throttled: bit(2),
    soft: bit(3),
    everUnder: bit(16),
    everCapped: bit(17),
    everThrottled: bit(18),
    everSoft: bit(19),
  };
}

/** The target's samples for the range, topped up once a minute while the page is open. */
function useSamples(range: RangeKey) {
  const [samples, setSamples] = useState<HealthSample[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let have: HealthSample[] = [];
    const span = RANGES[range];
    setSamples(null);
    const load = async (since: number) => {
      try {
        const more = await readHealth(since);
        if (!alive) return;
        const cut = Date.now() - span - stepFor(span);
        have = [...have, ...more].filter((s) => s.t >= cut);
        setSamples(have);
        setError(null);
      } catch (e) {
        if (alive) setError(String((e as Error)?.message ?? e));
      }
    };
    load(Date.now() - span - stepFor(span));
    const id = setInterval(() => load(have.at(-1)?.t ?? Date.now() - span), MIN);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [range]);
  return { samples, error };
}

/** One measure over the range, as a thin area on its own scale, with its latest value. */
function Graph({
  title,
  rows,
  field,
  fmt,
  axis = fmt,
  from,
  to,
  range,
  top,
  limit,
  peak = true,
  integer = false,
}: {
  title: string;
  rows: Row[];
  field: string;
  fmt: Fmt;
  axis?: Fmt;
  from: number;
  to: number;
  range: number;
  /** The scale's upper end when it is fixed (1 for fractions). */
  top?: number;
  /** A line to watch, such as the Pi's soft temperature limit. */
  limit?: { y: number; label: string };
  /** Whether the tooltip also gives each bucket's peak. */
  peak?: boolean;
  /** A count: whole-number ticks only. */
  integer?: boolean;
}) {
  const data = rows.map((r) => ({ t: r.t, v: r[field] as number | null, max: r[`${field}Max`] as number | null }));
  const latest = [...data].reverse().find((d) => d.v !== null)?.v;
  const highest = Math.max(-Infinity, ...data.map((d) => d.max ?? -Infinity));
  // A host that doesn't report this (no sensor, no swap) gets no empty graph.
  if (!data.some((d) => d.v !== null)) return null;
  const tick = (ms: number) => (range > DAY ? day(ms) : range > 6 * HOUR ? hourLabel(ms) : timeLabel(ms));
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span>{title}</span>
        <span className="font-mono tabular-nums">
          {Number.isFinite(highest) && <span className="mr-2">peak {fmt(highest)}</span>}
          <b className="font-medium text-foreground">{latest != null ? fmt(latest) : "—"}</b>
        </span>
      </figcaption>
      <ChartContainer config={series} className="aspect-auto h-32 w-full">
        <AreaChart data={data} margin={{ left: 0, right: 4, top: 4, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={[from, to]}
            tickFormatter={tick}
            tickLine={false}
            axisLine={false}
            tickMargin={6}
            minTickGap={40}
          />
          <YAxis
            width={44}
            tickLine={false}
            axisLine={false}
            tickCount={3}
            tickFormatter={axis}
            domain={[0, top ?? ((max: number) => Math.max(max, limit?.y ?? 0) * 1.1 || 1)]}
            allowDecimals={!integer}
          />
          {limit && (
            <ReferenceLine
              y={limit.y}
              stroke="var(--fail)"
              strokeDasharray="3 3"
              strokeOpacity={0.6}
              label={{ value: limit.label, position: "insideTopLeft", fontSize: 10, fill: "var(--muted-foreground)" }}
            />
          )}
          <ChartTooltip
            cursor={{ stroke: "var(--ring)", strokeWidth: 1 }}
            content={({ active, payload }) => {
              const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
              if (!d) return null;
              return (
                <div className="grid gap-0.5 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md">
                  <span className="text-muted-foreground">{when(d.t, range)}</span>
                  <b className="text-sm tabular-nums">{d.v === null ? "not watched" : fmt(d.v)}</b>
                  {peak && d.max !== null && d.v !== null && fmt(d.max) !== fmt(d.v) && (
                    <span className="text-muted-foreground tabular-nums">peak {fmt(d.max)}</span>
                  )}
                </div>
              );
            }}
          />
          <Area
            dataKey="v"
            type="monotone"
            stroke="var(--color-v)"
            strokeWidth={1.5}
            fill="var(--color-v)"
            fillOpacity={0.12}
            dot={false}
            activeDot={{ r: 3 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ChartContainer>
    </figure>
  );
}

/** Power and heat trouble across the range: one cell per bucket, red for under-voltage, amber for throttling. */
function Events({ rows, range }: { rows: Row[]; range: number }) {
  return (
    <div>
      <div className="flex h-5 w-full gap-px overflow-hidden rounded-sm" role="img" aria-label="Power and heat events">
        {rows.map((r) => {
          const kind = !r.n
            ? "none"
            : r.under
              ? "under"
              : r.throttled || r.soft || r.capped
                ? "heat"
                : r.restarted
                  ? "restart"
                  : "ok";
          const words = [
            r.under && `under-voltage ${r.under} min`,
            r.throttled && `throttled ${r.throttled} min`,
            r.soft && `at the soft temperature limit ${r.soft} min`,
            r.capped && !r.throttled && `clock capped ${r.capped} min`,
            r.restarted && "k3s restarted",
          ].filter(Boolean);
          return (
            <span
              key={r.t}
              title={`${when(r.t, range)}: ${!r.n ? "not watched" : words.length ? words.join(", ") : "fine"}`}
              className={cn(
                "min-w-0 flex-1",
                kind === "none" && "bg-muted",
                kind === "ok" && "bg-pass/25",
                kind === "heat" && "bg-run",
                kind === "under" && "bg-fail",
                kind === "restart" && "bg-foreground/70",
              )}
            />
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {(
          [
            ["bg-pass/25", "fine"],
            ["bg-run", "throttled or hot"],
            ["bg-fail", "under-voltage"],
            ["bg-foreground/70", "k3s restarted"],
            ["bg-muted", "not watched"],
          ] as const
        ).map(([c, l]) => (
          <span key={l} className="flex items-center gap-1.5">
            <i aria-hidden="true" className={cn("size-2.5 rounded-[2px]", c)} />
            {l}
          </span>
        ))}
      </div>
    </div>
  );
}

/** A runner pod's CPU readings since Pitwall first saw it, as a tiny line. */
function Spark({ series: s, top }: { series: number[]; top: number }) {
  if (s.length < 2 || !(top > 0)) return null;
  const pts = s.map(
    (v, i) => `${((i / (s.length - 1)) * 60).toFixed(1)},${(18 - Math.min(1, v / top) * 16).toFixed(1)}`,
  );
  return (
    <svg aria-hidden="true" viewBox="0 0 60 20" className="h-5 w-16 text-idle">
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    </svg>
  );
}

function Pods({ T }: { T: Target }) {
  const bays = T.nodes.flatMap((n) => n.bays.filter((b) => b.pod).map((b) => ({ b, node: n.name })));
  if (!bays.length)
    return <p className="text-sm text-muted-foreground">No runner pods are running on {T.name} right now.</p>;
  const top = Math.max(1, ...bays.flatMap(({ b }) => b.pod?.usage?.cpuSeries ?? [b.pod?.usage?.cpuM ?? 0]));
  return (
    <Card className="py-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">Runner pod</TableHead>
            <TableHead>Job</TableHead>
            {T.nodes.length > 1 && <TableHead>Node</TableHead>}
            <TableHead className="text-right">CPU</TableHead>
            <TableHead />
            <TableHead className="pr-4 text-right">Memory</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bays.map(({ b, node }) => {
            const u = b.pod?.usage;
            return (
              <TableRow key={b.pod?.name}>
                <TableCell className="pl-4 font-mono text-xs">{b.pod?.name}</TableCell>
                <TableCell className="max-w-64 truncate">
                  {b.job ? `${b.repo ?? b.job.repo} · ${b.job.name}` : (b.pod?.repo ?? "starting")}
                </TableCell>
                {T.nodes.length > 1 && <TableCell className="font-mono text-xs">{node}</TableCell>}
                <TableCell className="text-right tabular-nums">
                  {u ? `${(u.cpuM / 1000).toFixed(2)} cores` : "—"}
                </TableCell>
                <TableCell className="w-20">{u?.cpuSeries && <Spark series={u.cpuSeries} top={top} />}</TableCell>
                <TableCell className="pr-4 text-right tabular-nums">
                  {u ? `${(u.mem / GB).toFixed(1)} GB` : "—"}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}

const savedRange = (): RangeKey => {
  const v = localStorage.getItem("pitwall:machine-range");
  return v && v in RANGES ? (v as RangeKey) : "24h";
};

export function MachineScreen({ m, now }: { m: Model; now: number }) {
  const s = useStore();
  const [range, setRange] = useState<RangeKey>(savedRange);
  const { samples: all, error } = useSamples(range);
  const T = m.targets.find((t) => t.id === s.machine) ?? m.targets[0];
  const span = RANGES[range];
  const from = now - span;
  const step = stepFor(span);
  const samples = useMemo(() => (all ?? []).filter((x) => x.target === T?.id && x.t >= from), [all, T?.id, from]);
  // Buckets move with the clock only once a step, not every second.
  const bucketKey = Math.floor(now / step);
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt per step, not per second
  const rows = useMemo(() => bucketHealth(samples, from, now, step) as Row[], [samples, bucketKey, step]);
  const sum = useMemo(() => healthSummary(samples), [samples]);

  if (!T)
    return <p className="text-sm text-muted-foreground">Add a target in Settings to see its machine's health here.</p>;

  const host = T.nodes.find((n) => n.vitals) ?? T.nodes[0];
  const v = host?.vitals ?? null;
  const power = powerFlags(v);
  const latest = samples.at(-1);
  const temp = Number.isFinite(v?.tempMilliC) ? (v?.tempMilliC ?? 0) / 1000 : NaN;
  const memFrac = v?.memTotal && v.memAvailable != null ? 1 - v.memAvailable / v.memTotal : NaN;
  const disk = v?.disk ?? null;
  // The live reading first, so the tile agrees with the sidebar; the last minute's average otherwise.
  const cpuNow = host?.usage ? host.usage.cpuM / host.cpuM : (latest?.cpu ?? NaN);
  const graph = { rows, from, to: now, range: span };
  const watched = rows.filter((r) => r.n).length;

  const powerTile = !power
    ? { value: "—", note: "Not a Raspberry Pi, or vcgencmd isn't available", tone: undefined }
    : power.under
      ? { value: "Under-voltage", note: "The power supply can't keep up right now", tone: "text-fail-ink" }
      : power.throttled || power.soft || power.capped
        ? {
            value: power.throttled ? "Throttled" : power.soft ? "Hot" : "Capped",
            note: "The CPU is slowed to keep cool",
            tone: "text-run-ink",
          }
        : {
            value: "OK",
            note:
              power.everUnder || power.everThrottled || power.everSoft
                ? `Since boot: ${[power.everUnder && "under-voltage", (power.everThrottled || power.everSoft) && "throttled"].filter(Boolean).join(" and ")}`
                : "No under-voltage or throttling since boot",
            tone: "text-pass-ink",
          };

  return (
    <>
      <Section
        title={v?.hostname ?? host?.name ?? T.name}
        note={
          <>
            {T.name}
            {T.host ? ` · reached over ${T.host}` : ""}
            {Number.isFinite(v?.uptime) ? ` · up ${uptime(v?.uptime ?? 0)}` : ""}
            {host
              ? ` · ${host.arch ?? ""} ${Math.round(host.cpuM / 1000)} cores, ${(host.mem / GB).toFixed(0)} GB`
              : ""}
          </>
        }
        action={
          m.targets.length > 1 && (
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={T.id}
              onValueChange={(id) => id && openMachine(id)}
              aria-label="Target"
            >
              {m.targets.map((t) => (
                <ToggleGroupItem key={t.id} value={t.id} className="h-7 px-2.5 text-xs">
                  {t.name}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )
        }
      >
        {!T.ok && T.error && <p className="text-sm text-fail-ink">{T.error}</p>}
        <div className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-3 @5xl/main:grid-cols-6">
          <StatCard
            title="CPU busy"
            value={pct(cpuNow)}
            note={v ? `load ${v.load.toFixed(1)} on ${v.cpus} cores` : undefined}
            tone={cpuNow > 0.9 ? "text-fail-ink" : cpuNow > 0.75 ? "text-run-ink" : undefined}
          />
          <StatCard
            title="Memory in use"
            value={pct(memFrac)}
            note={
              v?.memTotal && v.memAvailable != null
                ? `${((v.memTotal - v.memAvailable) / GB).toFixed(1)} of ${(v.memTotal / GB).toFixed(1)} GB`
                : undefined
            }
            tone={memFrac > 0.92 ? "text-fail-ink" : memFrac > 0.8 ? "text-run-ink" : undefined}
          />
          <StatCard
            title="Temperature"
            value={Number.isFinite(temp) ? `${Math.round(temp)}°C` : "—"}
            note={latest?.freq ? `clock ${(latest.freq / 1000).toFixed(1)} GHz` : "CPU sensor"}
            tone={temp >= 80 ? "text-fail-ink" : temp >= 70 ? "text-run-ink" : undefined}
          />
          <StatCard
            title="Disk used"
            value={disk ? pct(disk[1] / disk[0]) : "—"}
            note={disk ? `${(disk[1] / 1e9).toFixed(0)} of ${(disk[0] / 1e9).toFixed(0)} GB on /` : undefined}
            tone={
              disk && disk[1] / disk[0] > 0.9
                ? "text-fail-ink"
                : disk && disk[1] / disk[0] > 0.8
                  ? "text-run-ink"
                  : undefined
            }
          />
          <StatCard
            title="Runner pods"
            value={String(T.nodes.reduce((n, x) => n + x.bays.filter((b) => b.pod).length, 0))}
            note={`${T.slots} bay${T.slots === 1 ? "" : "s"} on ${T.nodes.length} node${T.nodes.length === 1 ? "" : "s"}`}
          />
          <StatCard title="Power" value={powerTile.value} note={powerTile.note} tone={powerTile.tone} />
        </div>
      </Section>

      <Section
        title="Over time"
        note={all === null ? "loading…" : `${watched ? `one reading a minute, ${step / MIN} min per point` : ""}`}
        action={
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={range}
            onValueChange={(r) => {
              if (!r) return;
              localStorage.setItem("pitwall:machine-range", r);
              setRange(r as RangeKey);
            }}
            aria-label="Time range"
          >
            {Object.keys(RANGES).map((k) => (
              <ToggleGroupItem key={k} value={k} className="h-7 px-2.5 text-xs">
                {k}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        }
      >
        {error && <p className="text-sm text-fail-ink">Couldn't read the health history: {error}</p>}
        {all === null ? (
          <Skeleton className="h-64 w-full" />
        ) : samples.length < 2 ? (
          <Card>
            <CardContent className="text-sm text-muted-foreground">
              The graphs fill in as Pitwall watches {T.name}: it takes one reading a minute and keeps 30 days.
            </CardContent>
          </Card>
        ) : (
          <>
            <Card>
              <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="font-medium">Power and heat</span>
                  <span className="text-xs text-muted-foreground">
                    {sum.hasFlags ? (
                      <>
                        under-voltage <b className={sum.under ? "text-fail-ink" : "text-foreground"}>{sum.under} min</b>{" "}
                        · throttled{" "}
                        <b className={sum.throttled || sum.soft ? "text-run-ink" : "text-foreground"}>
                          {Math.max(sum.throttled, sum.soft)} min
                        </b>{" "}
                        ·{" "}
                      </>
                    ) : null}
                    k3s restarted{" "}
                    <b className={sum.restarts ? "text-fail-ink" : "text-foreground"}>
                      {sum.restarts} time{sum.restarts === 1 ? "" : "s"}
                    </b>
                    {sum.hottest && (
                      <>
                        {" "}
                        · hottest {Math.round(sum.hottest.v)}°C at {when(sum.hottest.t, span)}
                      </>
                    )}
                  </span>
                </div>
                <Events rows={rows} range={span} />
              </CardContent>
            </Card>

            <Card>
              <CardContent className="grid gap-x-8 gap-y-6 @3xl/main:grid-cols-2">
                <Graph title="CPU busy" field="cpu" fmt={percent} top={1} {...graph} />
                <Graph
                  title="Load per core"
                  field="load"
                  fmt={(x) => x.toFixed(2)}
                  axis={(x) => x.toFixed(1)}
                  limit={{ y: 1, label: "jobs wait for CPU above 1" }}
                  {...graph}
                />
                <Graph
                  title="Temperature"
                  field="temp"
                  fmt={(x) => `${Math.round(x)}°C`}
                  axis={(x) => `${Math.round(x)}°`}
                  limit={{ y: 80, label: "soft limit, the Pi slows down" }}
                  {...graph}
                />
                <Graph
                  title="CPU clock"
                  field="freq"
                  fmt={(x) => `${(x / 1000).toFixed(2)} GHz`}
                  axis={(x) => `${(x / 1000).toFixed(1)}G`}
                  {...graph}
                />
                <Graph title="Memory in use" field="mem" fmt={percent} top={1} {...graph} />
                <Graph title="Swap in use" field="swap" fmt={percent} top={1} {...graph} />
              </CardContent>
            </Card>

            <Card>
              <CardContent className="grid gap-x-8 gap-y-6 @3xl/main:grid-cols-2">
                <Graph title="Disk used (/)" field="disk" fmt={percent} top={1} peak={false} {...graph} />
                <Graph title="Disk writes" field="wr" fmt={rate} axis={shortRate} {...graph} />
                <Graph title="Disk reads" field="rd" fmt={rate} axis={shortRate} {...graph} />
                <Graph title="Network in" field="rx" fmt={rate} axis={shortRate} {...graph} />
                <Graph title="Network out" field="tx" fmt={rate} axis={shortRate} {...graph} />
                <Graph
                  title="Runner pods running"
                  field="runners"
                  fmt={(x) => (Number.isInteger(x) ? String(x) : x.toFixed(1))}
                  axis={(x) => String(Math.round(x))}
                  integer
                  {...graph}
                />
                <Graph
                  title="CPU used by runner pods"
                  field="runnerCpu"
                  fmt={(x) => `${(x / 1000).toFixed(2)} cores`}
                  axis={(x) => (x / 1000).toFixed(1)}
                  {...graph}
                />
                <Graph
                  title="Memory used by runner pods"
                  field="runnerMem"
                  fmt={(x) => `${(x / GB).toFixed(1)} GB`}
                  axis={(x) => `${(x / GB).toFixed(1)}G`}
                  {...graph}
                />
              </CardContent>
            </Card>
          </>
        )}
      </Section>

      <Section title="Runner pods now" note="live usage per pod, since Pitwall first saw it">
        <Pods T={T} />
      </Section>
    </>
  );
}
