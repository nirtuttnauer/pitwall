// Machine: one target host's health and performance over time, opened from its node in the
// sidebar. A header with the host's facts, live meters, then a card per graph from the health
// samples Pitwall keeps (one a minute, 30 days). Laid out after Beszel's system page. A graph
// holds one measure, or two of the same unit on one scale (network in and out), never two scales.

import { Boxes, Clock, Cpu, HardDrive, MemoryStick, Server, Thermometer, Zap } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { dur, hourLabel, pct, timeLabel } from "../format.js";
import { bucketHealth, healthSummary, stepFor } from "../machine.js";
import { Section } from "./bits";
import { openMachine, readHealth, saved, useStore } from "./store";
import type { HealthSample, Model, Target, Vitals } from "./types";

const MIN = 60_000,
  HOUR = 3600_000,
  DAY = 864e5;
const RANGES = { "1h": HOUR, "6h": 6 * HOUR, "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY } as const;
type RangeKey = keyof typeof RANGES;
const NO_CONFIG: ChartConfig = {};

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

type Mode = "avg" | "max";
interface Line {
  field: string;
  label: string;
  /** A CSS colour: var(--series-1) or var(--series-2). */
  color: string;
}
const BLUE = "var(--series-1)",
  AQUA = "var(--series-2)";

/** A graph in its own card: title, a line on what it shows, and a legend when it has two series. */
function ChartCard({
  title,
  description,
  lines,
  children,
}: {
  title: string;
  description: ReactNode;
  lines?: Line[];
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 gap-4 px-4 py-5 sm:px-6 @3xl/main:odd:last:col-span-full">
      <CardHeader className="relative gap-1.5 p-0">
        <CardTitle className="text-[15px]">{title}</CardTitle>
        <CardDescription className="text-xs">{description}</CardDescription>
        {lines && lines.length > 1 && (
          <div className="flex gap-3 text-xs text-muted-foreground sm:absolute sm:top-0 sm:right-0">
            {lines.map((l) => (
              <span key={l.field} className="flex items-center gap-1.5">
                <i aria-hidden="true" className="size-2.5 rounded-[3px]" style={{ background: l.color }} />
                {l.label}
              </span>
            ))}
          </div>
        )}
      </CardHeader>
      <div className="-ml-2 h-44 sm:h-48">{children}</div>
    </Card>
  );
}

/** One measure (or two of the same unit) over the range as soft areas; mode picks average or peak. */
function Graph({
  lines,
  rows,
  fmt,
  axis = fmt,
  from,
  to,
  range,
  mode,
  top,
  limit,
  integer = false,
}: {
  lines: Line[];
  rows: Row[];
  fmt: Fmt;
  axis?: Fmt;
  from: number;
  to: number;
  range: number;
  mode: Mode;
  /** The scale's upper end when it is fixed (1 for fractions). */
  top?: number;
  /** A line to watch, such as the Pi's soft temperature limit. */
  limit?: { y: number; label: string };
  /** A count: whole-number ticks only. */
  integer?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const key = (f: string) => (mode === "max" ? `${f}Max` : f);
  const data = rows.map((r) => ({
    t: r.t,
    ...Object.fromEntries(lines.map((l) => [l.field, r[key(l.field)] as number | null])),
  })) as ({ t: number } & Record<string, number | null>)[];
  if (!data.some((d) => lines.some((l) => d[l.field] !== null))) return <NoValues />;
  const tick = (ms: number) => (range > DAY ? day(ms) : range > 6 * HOUR ? hourLabel(ms) : timeLabel(ms));
  return (
    <ChartContainer config={NO_CONFIG} className="aspect-auto h-full w-full">
      <AreaChart data={data} margin={{ left: 0, right: 6, top: 6, bottom: 0 }} accessibilityLayer>
        <defs>
          {lines.map((l, i) => (
            <linearGradient key={l.field} id={`${id}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={l.color} stopOpacity={0.4} />
              <stop offset="100%" stopColor={l.color} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={[from, to]}
          tickFormatter={tick}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={44}
        />
        <YAxis
          width={48}
          tickLine={false}
          axisLine={false}
          tickCount={4}
          ticks={top === 1 ? [0, 0.25, 0.5, 0.75, 1] : undefined}
          tickFormatter={axis}
          domain={[0, top ?? ((max: number) => Math.max(max, limit?.y ?? 0) * 1.1 || 1)]}
          allowDecimals={!integer}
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
          cursor={{ stroke: "var(--ring)", strokeWidth: 1 }}
          content={({ active, payload }) => {
            const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
            if (!d) return null;
            return (
              <div className="grid min-w-36 gap-1 rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg">
                <span className="text-muted-foreground">
                  {when(d.t, range)}
                  {mode === "max" ? " · peak" : ""}
                </span>
                {lines.map((l) => (
                  <span key={l.field} className="flex items-center justify-between gap-4">
                    <span className="flex items-center gap-1.5">
                      <i aria-hidden="true" className="size-2 rounded-full" style={{ background: l.color }} />
                      {l.label}
                    </span>
                    <b className="font-medium tabular-nums">
                      {d[l.field] === null ? "not watched" : fmt(d[l.field] ?? 0)}
                    </b>
                  </span>
                ))}
              </div>
            );
          }}
        />
        {lines.map((l, i) => (
          <Area
            key={l.field}
            dataKey={l.field}
            name={l.label}
            type="monotoneX"
            stroke={l.color}
            strokeWidth={1.75}
            fill={`url(#${id}-${i})`}
            dot={false}
            activeDot={{ r: 3.5, strokeWidth: 0, fill: l.color }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    </ChartContainer>
  );
}

function NoValues() {
  return (
    <div className="grid h-full place-items-center text-xs text-muted-foreground">Nothing recorded in this range.</div>
  );
}

/** A tiny line of a measure across the range, for the meters. */
function MiniLine({ values, top, color = BLUE }: { values: (number | null)[]; top: number; color?: string }) {
  const pts = values.map((v, i) => (v === null ? null : [i / Math.max(1, values.length - 1), Math.min(1, v / top)]));
  const segs: string[] = [];
  let open = false;
  for (const p of pts) {
    if (!p) {
      open = false;
      continue;
    }
    segs.push(`${open ? "L" : "M"}${(p[0] * 100).toFixed(2)} ${(30 - p[1] * 28).toFixed(2)}`);
    open = true;
  }
  if (segs.length < 2) return null;
  return (
    <svg aria-hidden="true" viewBox="0 0 100 30" preserveAspectRatio="none" className="h-7 w-full">
      <path
        d={segs.join(" ")}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        opacity="0.85"
      />
    </svg>
  );
}

const TONE_TEXT = { ok: "", warm: "text-run-ink", hot: "text-fail-ink" } as const;
const TONE_BAR = { ok: "bg-[var(--series-1)]", warm: "bg-run", hot: "bg-fail" } as const;
type Tone = keyof typeof TONE_TEXT;
const toneOf = (x: number, warm: number, hot: number): Tone => (x >= hot ? "hot" : x >= warm ? "warm" : "ok");

/** A live reading: icon and name, the value, a meter, and its line across the range. */
function Meter({
  icon,
  label,
  value,
  detail,
  fill,
  tone = "ok",
  history,
  top = 1,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  /** 0 to 1, for the meter bar. */
  fill?: number;
  tone?: Tone;
  history?: (number | null)[];
  top?: number;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 bg-card px-[18px] pt-4 pb-3">
      <div className="flex items-center gap-2 text-[12.5px] text-dim [&_svg]:size-3.5 [&_svg]:opacity-70">
        {icon}
        {label}
      </div>
      <div
        className={cn(
          "text-[26px] leading-tight font-medium tracking-[-0.02em]",
          // Readings in mono so they line up; a word (OK, Throttled) in the text face.
          typeof value === "string" && /^[\d—]/.test(value) && "font-mono",
          TONE_TEXT[tone],
        )}
      >
        {value}
      </div>
      {fill !== undefined && Number.isFinite(fill) && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn("h-full rounded-full transition-[width] duration-(--duration-slow)", TONE_BAR[tone])}
            style={{ width: `${Math.max(2, Math.min(100, fill * 100))}%` }}
          />
        </div>
      )}
      {detail && <div className="truncate text-[11.5px] text-muted-foreground">{detail}</div>}
      {history && (
        <MiniLine
          values={history}
          top={top}
          color={tone === "ok" ? BLUE : `var(--${tone === "hot" ? "fail" : "run"})`}
        />
      )}
    </div>
  );
}

/** Power and heat trouble across the range: one cell per bucket, red for under-voltage, amber for throttling. */
function Events({ rows, range }: { rows: Row[]; range: number }) {
  return (
    <div>
      <div className="flex h-6 w-full gap-[2px]" role="img" aria-label="Power and heat events">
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
                "min-w-0 flex-1 rounded-[2px]",
                kind === "none" && "bg-muted",
                kind === "ok" && "bg-pass/30",
                kind === "heat" && "bg-run",
                kind === "under" && "bg-fail",
                kind === "restart" && "bg-foreground/70",
              )}
            />
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {(
          [
            ["bg-pass/30", "fine"],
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
    <Card className="gap-0 py-0">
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
  const v = saved.get("pitwall:machine-range", "24h");
  return v in RANGES ? (v as RangeKey) : "24h";
};

/** Facts in the header: an icon and a value, divided by thin rules. */
function Fact({ icon, children, title }: { icon: ReactNode; children: ReactNode; title?: string }) {
  return (
    <>
      <Separator orientation="vertical" className="h-4 data-[orientation=vertical]:h-4" />
      <span className="flex items-center gap-1.5 whitespace-nowrap [&_svg]:size-4 [&_svg]:opacity-70" title={title}>
        {icon}
        {children}
      </span>
    </>
  );
}

export function MachineScreen({ m, now }: { m: Model; now: number }) {
  const machine = useStore((s) => s.machine);
  const [range, setRange] = useState<RangeKey>(savedRange);
  const [mode, setMode] = useState<Mode>(() => (saved.get("pitwall:machine-mode", "avg") === "max" ? "max" : "avg"));
  const { samples: all, error } = useSamples(range);
  const T = m.targets.find((t) => t.id === machine) ?? m.targets[0];
  const span = RANGES[range];
  const step = stepFor(span);
  // Quantize the window to the bucket step so samples, buckets, and charts update once per step instead of every second.
  const bucketEnd = Math.floor(now / step) * step;
  const bucketFrom = bucketEnd - span;
  const samples = useMemo(
    () => (all ?? []).filter((x) => x.target === T?.id && x.t >= bucketFrom),
    [all, T?.id, bucketFrom],
  );
  const rows = useMemo(
    () => bucketHealth(samples, bucketFrom, bucketEnd, step) as Row[],
    [samples, bucketFrom, bucketEnd, step],
  );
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
  const diskFrac = disk ? disk[1] / disk[0] : NaN;
  // The live reading first, so the meter agrees with the sidebar; the last minute's average otherwise.
  const cpuNow = host?.usage ? host.usage.cpuM / host.cpuM : (latest?.cpu ?? NaN);
  const pods = T.nodes.reduce((n, x) => n + x.bays.filter((b) => b.pod).length, 0);
  const graph = { rows, from: bucketFrom, to: bucketEnd, range: span, mode };
  const watched = rows.filter((r) => r.n).length;
  const hist = (f: string) => rows.map((r) => r[f] as number | null);
  // A host that doesn't report a reading (no sensor, no swap) gets no card for it.
  const has = (...fs: string[]) => rows.some((r) => fs.some((f) => r[f] !== null && r[f] !== undefined));
  const up = T.ok;

  const powerMeter = !power
    ? { value: "—", detail: "not a Raspberry Pi", tone: "ok" as Tone }
    : power.under
      ? { value: "Low", detail: "under-voltage now", tone: "hot" as Tone }
      : power.throttled || power.soft || power.capped
        ? {
            value: power.throttled ? "Throttled" : power.soft ? "Hot" : "Capped",
            detail: "slowed to keep cool",
            tone: "warm" as Tone,
          }
        : {
            value: "OK",
            detail:
              power.everUnder || power.everThrottled || power.everSoft
                ? `since boot: ${[power.everUnder && "under-voltage", (power.everThrottled || power.everSoft) && "throttled"].filter(Boolean).join(", ")}`
                : "no trouble since boot",
            tone: "ok" as Tone,
          };

  const hostName = v?.hostname ?? host?.name ?? T.name;
  const busyNow = `${pods} of ${T.slots} bay${T.slots === 1 ? "" : "s"} busy`;
  const verdict = !up
    ? { head: "isn't answering.", sub: "Pitwall can't reach it over SSH right now." }
    : power?.under
      ? { head: "is short of power.", sub: "It reports under-voltage right now. Check the supply and cable." }
      : power && (power.throttled || power.soft || power.capped)
        ? { head: "is running hot.", sub: `It is slowing itself down to keep cool, with ${busyNow}.` }
        : toneOf(cpuNow, 0.75, 0.9) === "hot" || toneOf(memFrac, 0.8, 0.92) === "hot"
          ? { head: "is working hard.", sub: `CPU ${pct(cpuNow)} and memory ${pct(memFrac)}, with ${busyNow}.` }
          : {
              head: "is healthy.",
              sub:
                power && (power.everUnder || power.everThrottled || power.everSoft)
                  ? `It had ${[power.everUnder && "under-voltage", (power.everThrottled || power.everSoft) && "throttling"].filter(Boolean).join(" and ")} since boot, but none now.`
                  : power
                    ? `No power or heat trouble since boot, with ${busyNow}.`
                    : `CPU ${pct(cpuNow)}, with ${busyNow}.`,
            };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        {/* The machine in one sentence: is it well, and what has troubled it. */}
        <div className="grid min-w-0 max-w-[960px] gap-3">
          <span className="cap text-muted-foreground">{T.name}</span>
          <h2 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.03em] text-balance @2xl/main:text-[34px]">
            {hostName} {verdict.head} <span className="block text-muted-foreground">{verdict.sub}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-mono text-[12.5px] text-dim">
            <span className="flex items-center gap-2" title={up ? `Reached over ${T.host}` : (T.error ?? "")}>
              <span className="relative flex size-2.5">
                {up && (
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-pass opacity-60 [animation-duration:1.6s]" />
                )}
                <span className={cn("relative inline-flex size-2.5 rounded-full", up ? "bg-pass" : "bg-fail")} />
              </span>
              {up ? "Up" : "Not reachable"}
            </span>
            <Fact icon={<Server />} title="Target and SSH host">
              {T.name}
              {T.host && T.host !== (v?.hostname ?? host?.name) ? ` via ${T.host}` : ""}
            </Fact>
            {Number.isFinite(v?.uptime) && (
              <Fact icon={<Clock />} title="Uptime">
                up {uptime(v?.uptime ?? 0)}
              </Fact>
            )}
            {host && (
              <Fact icon={<Cpu />} title="Architecture and cores">
                {host.arch ? `${host.arch} · ` : ""}
                {Math.round(host.cpuM / 1000)} cores
              </Fact>
            )}
            {v?.memTotal ? (
              <Fact icon={<MemoryStick />} title="Memory">
                {(v.memTotal / GB).toFixed(0)} GB
              </Fact>
            ) : null}
            {disk && (
              <Fact icon={<HardDrive />} title="Root filesystem">
                {(disk[0] / 1e9).toFixed(0)} GB disk
              </Fact>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {m.targets.length > 1 && (
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={T.id}
              onValueChange={(id) => id && openMachine(id)}
              aria-label="Target"
            >
              {m.targets.map((t) => (
                <ToggleGroupItem key={t.id} value={t.id} className="h-8 px-2.5 text-xs">
                  {t.name}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={mode}
            onValueChange={(v) => {
              if (!v) return;
              saved.set("pitwall:machine-mode", v);
              setMode(v as Mode);
            }}
            aria-label="Show"
          >
            <ToggleGroupItem
              value="avg"
              className="h-8 px-2.5 text-xs"
              title="Each point is the average of its minutes"
            >
              Average
            </ToggleGroupItem>
            <ToggleGroupItem value="max" className="h-8 px-2.5 text-xs" title="Each point is the highest minute in it">
              Peak
            </ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={range}
            onValueChange={(r) => {
              if (!r) return;
              saved.set("pitwall:machine-range", r);
              setRange(r as RangeKey);
            }}
            aria-label="Time range"
          >
            {Object.keys(RANGES).map((k) => (
              <ToggleGroupItem key={k} value={k} className="h-8 px-2.5 text-xs">
                {k}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
      {!T.ok && T.error && <p className="text-sm text-fail-ink">{T.error}</p>}

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border bg-border shadow-lift @2xl/main:grid-cols-3 @5xl/main:grid-cols-6">
        <Meter
          icon={<Cpu />}
          label="CPU"
          value={pct(cpuNow)}
          fill={cpuNow}
          tone={toneOf(cpuNow, 0.75, 0.9)}
          detail={v ? `load ${v.load.toFixed(1)} on ${v.cpus} cores` : undefined}
          history={hist("cpu")}
        />
        <Meter
          icon={<MemoryStick />}
          label="Memory"
          value={pct(memFrac)}
          fill={memFrac}
          tone={toneOf(memFrac, 0.8, 0.92)}
          detail={
            v?.memTotal && v.memAvailable != null
              ? `${((v.memTotal - v.memAvailable) / GB).toFixed(1)} of ${(v.memTotal / GB).toFixed(1)} GB`
              : undefined
          }
          history={hist("mem")}
        />
        <Meter
          icon={<HardDrive />}
          label="Disk"
          value={pct(diskFrac)}
          fill={diskFrac}
          tone={toneOf(diskFrac, 0.8, 0.9)}
          detail={disk ? `${(disk[1] / 1e9).toFixed(0)} of ${(disk[0] / 1e9).toFixed(0)} GB on /` : undefined}
          history={hist("disk")}
        />
        <Meter
          icon={<Thermometer />}
          label="Temperature"
          value={Number.isFinite(temp) ? `${Math.round(temp)}°C` : "—"}
          fill={Number.isFinite(temp) ? temp / 85 : undefined}
          tone={Number.isFinite(temp) ? toneOf(temp, 70, 80) : "ok"}
          detail={latest?.freq ? `clock ${(latest.freq / 1000).toFixed(1)} GHz` : "no sensor"}
          history={hist("temp")}
          top={85}
        />
        <Meter
          icon={<Boxes />}
          label="Runner pods"
          value={String(pods)}
          fill={T.slots ? pods / T.slots : undefined}
          detail={`of ${T.slots} bay${T.slots === 1 ? "" : "s"} on ${T.nodes.length} node${T.nodes.length === 1 ? "" : "s"}`}
          history={hist("runners")}
          top={Math.max(1, T.slots)}
        />
        <Meter
          icon={<Zap />}
          label="Power"
          value={powerMeter.value}
          detail={powerMeter.detail}
          tone={powerMeter.tone}
        />
      </div>

      {error && <p className="text-sm text-fail-ink">Couldn't read the health history: {error}</p>}
      {all === null ? (
        <Skeleton className="h-72 w-full rounded-xl" />
      ) : samples.length < 2 ? (
        <Card className="px-6 text-sm text-muted-foreground">
          The graphs fill in as Pitwall watches {T.name}: it takes one reading a minute and keeps 30 days.
        </Card>
      ) : (
        <>
          <Card className="gap-4 px-4 py-5 sm:px-6">
            <CardHeader className="gap-1.5 p-0">
              <CardTitle className="text-[15px]">Power and heat</CardTitle>
              <CardDescription className="text-xs">
                {sum.hasFlags ? (
                  <>
                    under-voltage <b className={sum.under ? "text-fail-ink" : "text-foreground"}>{sum.under} min</b> ·
                    throttled{" "}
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
                {" · "}
                {watched ? `${step / MIN} min per point` : ""}
              </CardDescription>
            </CardHeader>
            <Events rows={rows} range={span} />
          </Card>

          <div className="grid gap-4 @3xl/main:grid-cols-2">
            {has("cpu") && (
              <ChartCard title="CPU usage" description="Share of time the CPU was busy">
                <Graph lines={[{ field: "cpu", label: "CPU", color: BLUE }]} fmt={percent} top={1} {...graph} />
              </ChartCard>
            )}
            {has("load") && (
              <ChartCard title="Load average" description="Per core; above 1, jobs wait for CPU">
                <Graph
                  lines={[{ field: "load", label: "Load per core", color: BLUE }]}
                  fmt={(x) => x.toFixed(2)}
                  axis={(x) => x.toFixed(1)}
                  limit={{ y: 1, label: "1 per core" }}
                  {...graph}
                />
              </ChartCard>
            )}
            {has("temp") && (
              <ChartCard title="Temperature" description="CPU sensor; the Pi slows itself down at 80°C">
                <Graph
                  lines={[{ field: "temp", label: "CPU", color: BLUE }]}
                  fmt={(x) => `${Math.round(x)}°C`}
                  axis={(x) => `${Math.round(x)}°`}
                  limit={{ y: 80, label: "soft limit" }}
                  {...graph}
                />
              </ChartCard>
            )}
            {has("freq") && (
              <ChartCard title="CPU clock" description="Drops when the Pi is idle, hot or short of power">
                <Graph
                  lines={[{ field: "freq", label: "Clock", color: BLUE }]}
                  fmt={(x) => `${(x / 1000).toFixed(2)} GHz`}
                  axis={(x) => `${(x / 1000).toFixed(1)}G`}
                  {...graph}
                />
              </ChartCard>
            )}
            {has("mem") && (
              <ChartCard title="Memory usage" description="Share of memory in use, not counting caches">
                <Graph lines={[{ field: "mem", label: "Memory", color: BLUE }]} fmt={percent} top={1} {...graph} />
              </ChartCard>
            )}
            {has("swap") && (
              <ChartCard title="Swap usage" description="Share of swap in use; steady growth means memory is short">
                <Graph lines={[{ field: "swap", label: "Swap", color: BLUE }]} fmt={percent} top={1} {...graph} />
              </ChartCard>
            )}
            {has("rd", "wr") && (
              <ChartCard
                title="Disk I/O"
                description="Bytes read from and written to the disks"
                lines={[
                  { field: "rd", label: "Read", color: BLUE },
                  { field: "wr", label: "Write", color: AQUA },
                ]}
              >
                <Graph
                  lines={[
                    { field: "rd", label: "Read", color: BLUE },
                    { field: "wr", label: "Write", color: AQUA },
                  ]}
                  fmt={rate}
                  axis={shortRate}
                  {...graph}
                />
              </ChartCard>
            )}
            {has("rx", "tx") && (
              <ChartCard
                title="Network"
                description="Traffic on the physical interfaces"
                lines={[
                  { field: "rx", label: "In", color: BLUE },
                  { field: "tx", label: "Out", color: AQUA },
                ]}
              >
                <Graph
                  lines={[
                    { field: "rx", label: "In", color: BLUE },
                    { field: "tx", label: "Out", color: AQUA },
                  ]}
                  fmt={rate}
                  axis={shortRate}
                  {...graph}
                />
              </ChartCard>
            )}
            {has("disk") && (
              <ChartCard title="Disk usage" description="Share of the root filesystem in use">
                <Graph lines={[{ field: "disk", label: "Used", color: BLUE }]} fmt={percent} top={1} {...graph} />
              </ChartCard>
            )}
            {has("runners") && (
              <ChartCard title="Runner pods" description="Runner pods running at once">
                <Graph
                  lines={[{ field: "runners", label: "Pods", color: BLUE }]}
                  fmt={(x) => (Number.isInteger(x) ? String(x) : x.toFixed(1))}
                  axis={(x) => String(Math.round(x))}
                  integer
                  {...graph}
                />
              </ChartCard>
            )}
            {has("runnerCpu") && (
              <ChartCard title="Runner CPU" description="CPU the runner pods used together">
                <Graph
                  lines={[{ field: "runnerCpu", label: "Runners", color: BLUE }]}
                  fmt={(x) => `${(x / 1000).toFixed(2)} cores`}
                  axis={(x) => (x / 1000).toFixed(1)}
                  {...graph}
                />
              </ChartCard>
            )}
            {has("runnerMem") && (
              <ChartCard title="Runner memory" description="Memory the runner pods used together">
                <Graph
                  lines={[{ field: "runnerMem", label: "Runners", color: BLUE }]}
                  fmt={(x) => `${(x / GB).toFixed(1)} GB`}
                  axis={(x) => `${(x / GB).toFixed(1)}G`}
                  {...graph}
                />
              </ChartCard>
            )}
          </div>
        </>
      )}

      <Section title="Runner pods now" note="live usage per pod, since Pitwall first saw it">
        <Pods T={T} />
      </Section>
    </>
  );
}
