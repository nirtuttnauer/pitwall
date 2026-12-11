// Runners: each node with its vitals, and a card for every bay that has a runner in it.

import { Check, ChevronRight, Copy, Server } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, approx, clock, dur, pct } from "../format.js";
import { stepInfo } from "../model.js";
import { AuthorChip } from "./authors";
import { ActionButton, ChangeChip, ExtLink, KIND_INK, label, Notice } from "./bits";
import { startsIn } from "./changes";
import { ghostGap, stepLayout } from "./logic";
import { openMachine, openSettings } from "./store";
import type { Bay, Ghost, Model, NodeInfo, Step, Target } from "./types";

const level = (x: number, warm: number, hot: number) => (x > hot ? "hot" : x > warm ? "warm" : "");
const TONE: Record<string, string> = { hot: "text-fail-ink", warm: "text-run-ink", "": "" };

/**
 * A node's vitals for the sidebar, in one line under its name: CPU and memory as small meters.
 * Load and temperature are in the tooltip, and on the node's heading on Now. Colour only appears
 * when a reading runs warm or hot.
 */
export function NodeVitals({ n, named }: { n: NodeInfo; named: boolean }) {
  const u = n.usage,
    v = n.vitals;
  const temp = Number.isFinite(v?.tempMilliC) ? (v?.tempMilliC ?? NaN) / 1000 : NaN;
  const facts = [
    n.arch,
    `${Math.round(n.cpuM / 1000)} cores`,
    `${(n.mem / 2 ** 30).toFixed(0)} GB`,
    n.control && "control plane",
    v && `load ${v.load.toFixed(1)}`,
    Number.isFinite(temp) && `${Math.round(temp)}°C`,
  ]
    .filter(Boolean)
    .join(" · ");
  const cell = (name: string, frac: number, warm: number, hot: number, title: string) => {
    const tone = level(frac, warm, hot);
    return (
      <span className="flex min-w-0 items-center gap-2" title={title}>
        <span className="w-7 shrink-0 text-sidebar-foreground/55">{name}</span>
        <span aria-hidden="true" className="h-1 min-w-2 flex-1 overflow-hidden rounded-full bg-sidebar-foreground/10">
          <span
            className={cn("block h-full rounded-full", tone ? BAR[tone] : "bg-sidebar-foreground/45")}
            style={{ width: `${Math.max(4, Math.min(100, frac * 100))}%` }}
          />
        </span>
        <span className={cn("w-8 shrink-0 text-right tabular-nums", TONE[tone])}>{pct(frac)}</span>
      </span>
    );
  };
  return (
    <div className="grid gap-0.5 pl-6 text-[11px] leading-4 text-sidebar-foreground/80" title={facts}>
      {named && (
        <div className="truncate font-mono">
          {n.name}
          {!n.ready ? <span className="text-fail-ink"> · not ready</span> : !n.schedulable ? " · cordoned" : ""}
        </div>
      )}
      {!named && !n.ready && <div className="text-fail-ink">not ready</div>}
      {u && (
        <div className="grid gap-0.5">
          {cell(
            "cpu",
            u.cpuM / n.cpuM,
            0.85,
            0.95,
            `${(u.cpuM / 1000).toFixed(1)} of ${(n.cpuM / 1000).toFixed(0)} cores in use`,
          )}
          {cell(
            "mem",
            u.mem / n.mem,
            0.8,
            0.92,
            `${(u.mem / 2 ** 30).toFixed(1)} of ${(n.mem / 2 ** 30).toFixed(1)} GB in use`,
          )}
        </div>
      )}
    </div>
  );
}

const BAR: Record<string, string> = { hot: "bg-fail", warm: "bg-run", "": "bg-[var(--series-1)]" };

/** A reading the size of a word: its name, a short meter in the machine page's blue, and the value. */
function MicroMeter({
  name,
  frac,
  text,
  tone,
  title,
}: {
  name: string;
  frac: number;
  text: string;
  tone: string;
  title: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <span className="text-muted-foreground">{name}</span>
      <span aria-hidden="true" className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10">
        <span
          className={cn("block h-full rounded-full transition-[width] duration-(--duration-slow)", BAR[tone])}
          style={{ width: `${Math.max(4, Math.min(100, frac * 100))}%` }}
        />
      </span>
      <span className={cn("font-medium tabular-nums", TONE[tone] || "text-foreground")}>{text}</span>
    </span>
  );
}

/**
 * A node's heading on Now, in the machine page's host-header grammar: its name, a few readings as
 * small meters, how many bays are busy, and the way into its machine health.
 */
function NodeHeader({ n, target }: { n: NodeInfo; target: string }) {
  const u = n.usage,
    v = n.vitals;
  const temp = Number.isFinite(v?.tempMilliC) ? (v?.tempMilliC ?? NaN) / 1000 : NaN;
  const busy = n.bays.filter((b) => !b.idle).length;
  const ok = n.ready && n.schedulable;
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
      <span className="flex min-w-0 items-center gap-2">
        <Server aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 className="truncate font-mono text-sm font-semibold">{n.name}</h3>
        <span className={cn("shrink-0", ok ? "text-muted-foreground" : "font-medium text-fail-ink")}>
          {!n.ready ? "not ready" : !n.schedulable ? "cordoned" : `${busy} of ${n.bays.length} bays busy`}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {u && (
          <MicroMeter
            name="cpu"
            frac={u.cpuM / n.cpuM}
            text={pct(u.cpuM / n.cpuM)}
            tone={level(u.cpuM / n.cpuM, 0.85, 0.95)}
            title={`${(u.cpuM / 1000).toFixed(1)} of ${(n.cpuM / 1000).toFixed(0)} cores in use`}
          />
        )}
        {u && (
          <MicroMeter
            name="mem"
            frac={u.mem / n.mem}
            text={pct(u.mem / n.mem)}
            tone={level(u.mem / n.mem, 0.8, 0.92)}
            title={`${(u.mem / 2 ** 30).toFixed(1)} of ${(n.mem / 2 ** 30).toFixed(1)} GB in use`}
          />
        )}
        {Number.isFinite(temp) && (
          <MicroMeter
            name="temp"
            frac={temp / 85}
            text={`${Math.round(temp)}°`}
            tone={level(temp, 65, 75)}
            title="CPU temperature"
          />
        )}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => openMachine(target)}
      >
        Machine health
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}

/**
 * A reading over time as a soft filled area, drawn behind a fact's text. It keeps to the lower
 * part of the cell so the label above stays clear; `top` is the value at the graph's upper
 * edge, and the newest reading is on the right.
 */
function Spark({ series, top }: { series: number[]; top: number }) {
  if (series.length < 2 || !(top > 0)) return null;
  const x = (i: number) => (i / (series.length - 1)) * 100;
  const y = (v: number) => 100 - Math.min(1, v / top) * 100;
  const line = series.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(2)} ${y(v).toFixed(2)}`).join(" ");
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[38%] w-full text-idle"
    >
      <path d={`${line} L100 100 L0 100 Z`} fill="currentColor" opacity="0.16" />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        opacity="0.55"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * One of the three facts along the bottom of a bay card. fill (0 to 1) draws a hairline
 * meter along the cell's lower edge: how much of something has been used.
 */
function Fact({
  label,
  value,
  note,
  tone,
  fill,
  fillTone = "bg-run",
  behind,
}: {
  label: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  tone?: string;
  fill?: number;
  fillTone?: string;
  behind?: React.ReactNode;
}) {
  return (
    <div className="relative isolate min-w-0 overflow-hidden px-5 py-3">
      {behind}
      {Number.isFinite(fill) && (
        <i
          aria-hidden="true"
          className={cn(
            "absolute bottom-0 left-0 h-1 rounded-r-full transition-[width] duration-1000 ease-linear",
            fillTone,
          )}
          style={{ width: `${Math.round(Math.min(1, Math.max(0, fill ?? 0)) * 100)}%` }}
        />
      )}
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn("mt-0.5 truncate text-[15px] leading-tight font-semibold tabular-nums", tone)}>{value}</div>
      {/* A narrow card cuts the note short; the whole of it is a hover away. */}
      {note && (
        <div
          className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums"
          title={typeof note === "string" ? note : undefined}
        >
          {note}
        </div>
      )}
    </div>
  );
}

/**
 * A running job's steps, drawn in time along one axis (see stepLayout): steps that ran are as wide
 * as they took, steps still to come share the time the job typically has left. When the same job
 * has passed before, its fastest run rides along as a ghost: a faint tick where it finished each
 * step, so a step that ends right of its tick is where this run is losing time.
 */
function StepBar({
  st,
  now,
  left,
  ghost,
}: {
  st: NonNullable<ReturnType<typeof stepInfo>>;
  now: number;
  left: number | null;
  ghost?: Ghost | null;
}) {
  const { total, segments, ticks } = stepLayout(st.steps, now, left, ghost);
  const pos = (ms: number) => `${((ms / total) * 100).toFixed(3)}%`;
  return (
    <div
      className="relative h-1.5"
      role="img"
      aria-label={`Step ${st.currentIndex + 1} of ${st.total}${ticks.length ? ", with the best run's steps marked" : ""}`}
    >
      {st.steps.map((s: Step, k: number) => {
        const { start, len, took, ghost: best } = segments[k];
        const slower =
          took !== null && best !== null && s.status === "completed" && took - best > Math.max(5e3, best * 0.2);
        return (
          <Tooltip key={k}>
            <TooltipTrigger asChild>
              <i
                style={{ left: pos(start), width: `max(2px, calc(${pos(len)} - 3px))` }}
                className={cn(
                  "absolute inset-y-0 rounded-sm transition-[left,width] duration-1000 ease-linear",
                  s.status === "in_progress"
                    ? "animate-pulse bg-run"
                    : s.conclusion === "failure"
                      ? "bg-fail"
                      : s.status === "completed"
                        ? slower
                          ? "bg-run/70 ring-1 ring-fail/60 ring-inset"
                          : "bg-run/70"
                        : "bg-run/15",
                )}
              />
            </TooltipTrigger>
            <TooltipContent>
              {s.name}
              {took !== null ? ` · ${dur(took)}${s.status === "in_progress" ? " so far" : ""}` : " · not started"}
              {best !== null && (
                <span className="opacity-70">
                  {" · best "}
                  {dur(best)}
                  {took !== null && s.status !== "pending" && took - best >= 1e3
                    ? ` (+${dur(took - best)})`
                    : took !== null && s.status === "completed" && best - took >= 1e3
                      ? ` (−${dur(best - took)})`
                      : ""}
                </span>
              )}
            </TooltipContent>
          </Tooltip>
        );
      })}
      {/* The ghost: where the best run had finished each step. The last tick is its finish line. */}
      {ticks.map((t, n) => (
        <i
          key={`g${t.index}`}
          aria-hidden="true"
          data-ghost-tick
          style={{ left: `calc(${pos(t.at)} - 2px)` }}
          className={cn(
            "pointer-events-none absolute -top-1 -bottom-1 w-px rounded-full transition-[left] duration-1000 ease-linear",
            n === ticks.length - 1 ? "bg-foreground/55" : "bg-foreground/30",
          )}
        />
      ))}
    </div>
  );
}

/** How this run compares with its ghost so far, as one short phrase with the details on hover. */
function GhostGap({ st, now, ghost }: { st: NonNullable<ReturnType<typeof stepInfo>>; now: number; ghost: Ghost }) {
  const gap = ghostGap(st.steps, now, ghost);
  if (!gap) return null;
  const behind = gap.ms >= 1e3;
  const ahead = gap.ms <= -1e3;
  const when = new Date(ghost.completed).toLocaleDateString([], { month: "short", day: "numeric" });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-ghost-gap
          className={cn(
            "ml-auto shrink-0 pl-2 tabular-nums",
            behind && gap.ms > Math.max(30e3, ghost.ms * 0.1) ? "text-fail-ink" : ahead ? "text-pass-ink" : undefined,
          )}
        >
          {behind ? `${dur(gap.ms)} behind best` : ahead ? `${dur(-gap.ms)} ahead of best` : "level with best"}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        Racing the fastest passing run{ghost.sameBranch ? " on this branch" : ` (on ${ghost.branch})`}: {dur(ghost.ms)},{" "}
        {when}. The ticks on the bar mark where it finished each step.
        {gap.worst && (
          <>
            {" "}
            Most time lost in {gap.worst.name} (+{dur(gap.worst.ms)}).
          </>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A bay with a runner in it. It reads top to bottom as three answers: whose job this is,
 * how far along it is, and when the bay will be free.
 */
/** A quiet button that copies a shell command; the command itself is in its tooltip. */
function CopyCommand({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground"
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
          {copied ? "Copied" : label}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="font-mono">{text}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A bay whose runner pod has no job yet. Usually that lasts seconds; when it lasts minutes the
 * card says so in one line and offers the command that shows why.
 */
function StartingBody({ b, T }: { b: Bay; T: Target }) {
  const waitingHere = T.queue.filter((q) => q.job.repo === b.repo).length;
  const pod = b.pod;
  const pending = pod?.phase === "Pending";
  const named = pod?.namespace && pod.name;
  if (!b.stuck)
    return (
      <div className="grid gap-2">
        <Progress value={0} className="h-1.5 animate-pulse bg-run/15 [&>div]:bg-run" />
        <span className="text-[13px] text-muted-foreground">
          {pending ? "Pulling its image or waiting for the node" : "Picking up a job"}
        </span>
      </div>
    );
  return (
    <div className="flex min-h-7 items-center gap-3 border-t border-dashed pt-3 text-[13px] text-muted-foreground">
      <span className="min-w-0 flex-1">
        {pending
          ? "Its pod is still starting."
          : waitingHere > 0
            ? "GitHub hasn't assigned it a job."
            : "Nothing is waiting for it."}
      </span>
      {named &&
        (pending ? (
          <CopyCommand label="Copy describe" text={`kubectl describe pod -n ${pod.namespace} ${pod.name}`} />
        ) : (
          <CopyCommand
            label="Copy log command"
            text={`kubectl logs -n ${pod.namespace} ${pod.name} -c runner --tail=50`}
          />
        ))}
    </div>
  );
}

function BayCard({
  b,
  i,
  T,
  loading,
  now,
  reservedM,
}: {
  b: Bay;
  i: number;
  T: Target;
  loading: boolean;
  now: number;
  reservedM: number;
}) {
  const j = b.job;
  const st = j ? stepInfo(j) : null;
  const elapsed = now - b.since;
  const known = Number.isFinite(b.expected) && b.expected > 0;
  const over = known && elapsed > b.expected;
  const left = b.expected - elapsed;
  const u = b.pod?.usage;
  // How long the step in progress has been going, when GitHub says when it began.
  const stepAt = st && st.currentIndex >= 0 ? Date.parse(st.steps[st.currentIndex].at ?? "") : NaN;
  const started = new Date(b.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const nextStep = st && st.currentIndex >= 0 ? (st.steps[st.currentIndex + 1] as Step | undefined) : undefined;
  return (
    <Card
      className={cn("gap-0 overflow-hidden py-0 transition-opacity", b.muted && "opacity-45")}
      title={b.muted ? "Not by the authors the wall is filtered to" : undefined}
    >
      <div className="grid gap-3.5 px-5 pt-4 pb-5">
        {/* Whose: bay, repo, pull request; the two actions sit quietly on the right. */}
        <div className="flex h-6 items-center gap-2 text-xs text-muted-foreground">
          <i
            className={cn("size-1.5 shrink-0 rounded-full bg-run", b.stuck ? "ring-2 ring-run/30" : "animate-pulse")}
            aria-hidden="true"
          />
          <span className="shrink-0 font-semibold tracking-wider uppercase">Bay {i + 1}</span>
          <span className="shrink-0 font-medium text-foreground">{b.repo}</span>
          {j && <ChangeChip job={j} className="-mx-1" />}
          {j && <AuthorChip job={j} className="ml-1" />}
          {j && (
            <span className="-mr-2 ml-auto flex shrink-0 items-center has-[[data-armed]]:mr-0">
              {j.runner && <ActionButton action="log" job={j} icon />}
              <ActionButton action="cancelRun" job={j} icon />
            </span>
          )}
        </div>
        <div className="min-w-0">
          <h3 className="truncate text-xl leading-tight font-semibold tracking-tight">
            {j ? (
              <ExtLink href={j.url}>{j.name}</ExtLink>
            ) : (
              <span className={b.stuck ? undefined : "text-muted-foreground"}>
                {loading
                  ? "Loading job…"
                  : b.stuck
                    ? `No job for ${approx(now - b.since)}`
                    : b.pod?.phase === "Pending"
                      ? "Starting runner…"
                      : "Waiting for a job…"}
              </span>
            )}
          </h3>
          <p className={cn("mt-1 truncate text-[13px] text-muted-foreground", !j && "font-mono text-xs")}>
            {j ? j.title : b.pod?.name}
          </p>
        </div>
        {/* How far: steps are the truest progress; without them, elapsed against the typical run. */}
        {!j && !loading ? (
          <StartingBody b={b} T={T} />
        ) : (
          <div className="grid gap-2">
            {st ? (
              <StepBar st={st} now={now} left={known ? Math.max(0, left) : null} ghost={b.ghost} />
            ) : (
              <Progress
                value={known ? Math.min(100, (elapsed / b.expected) * 100) : 0}
                className={cn("h-1.5 bg-run/15 [&>div]:bg-run", !known && "animate-pulse")}
              />
            )}
            <div className="flex min-w-0 items-baseline gap-2 text-[13px] whitespace-nowrap">
              {st?.current ? (
                <>
                  <span className="shrink-0 text-run-ink tabular-nums">
                    Step {st.currentIndex + 1} of {st.total}
                  </span>
                  <span className="truncate">{st.current}</span>
                  {Number.isFinite(stepAt) && (
                    <span
                      className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground tabular-nums"
                      title="How long this step has been running"
                    >
                      {clock(now - stepAt)}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">
                  {!j ? "Picking up a job" : st && st.done > 0 ? "Between steps" : "Waiting for its first step"}
                </span>
              )}
            </div>
            {(st?.current || (st && b.ghost)) && (
              <p className="-mt-1 flex min-w-0 text-xs whitespace-nowrap text-muted-foreground">
                {st?.current && (
                  <span className="truncate">{nextStep ? <>then {nextStep.name}</> : "the last step"}</span>
                )}
                {st && b.ghost && <GhostGap st={st} now={now} ghost={b.ghost} />}
              </p>
            )}
          </div>
        )}
      </div>
      {/* When: how long it has run, how long it should still take, and what it is using. */}
      <div className="grid grid-cols-3 divide-x border-t bg-muted/40">
        <Fact
          label={j ? "Running for" : "Up for"}
          value={<span className="font-mono font-medium">{clock(elapsed)}</span>}
          tone={j ? "text-run-ink" : undefined}
          note={`since ${started}`}
        />
        {!j ? (
          <Fact
            label="Waiting"
            value={(() => {
              const n = T.queue.filter((q) => q.job.repo === b.repo).length;
              return n ? `${n} job${n === 1 ? "" : "s"}` : "none";
            })()}
            note={b.pod?.phase === "Pending" ? "pod starting" : `for ${b.repo}`}
          />
        ) : (
          <Fact
            label={over ? "Over typical by" : "Time left"}
            tone={over ? "text-fail-ink" : undefined}
            fill={known ? elapsed / b.expected : undefined}
            fillTone={over ? "bg-fail" : "bg-run"}
            value={
              !known ? "—" : over ? approx(elapsed - b.expected) : left < 60e3 ? "under a minute" : `~${approx(left)}`
            }
            note={known ? `typically ${approx(b.expected)}` : "no history yet"}
          />
        )}
        <Fact
          label="Using now"
          value={u ? `${(u.cpuM / 1000).toFixed(2)} cores` : "—"}
          note={
            u
              ? reservedM > 0
                ? `of ${(reservedM / 1000).toFixed(1)} reserved`
                : `${(u.mem / 2 ** 30).toFixed(1)} GB memory`
              : undefined
          }
          // Behind it: the pod's CPU since Pitwall first saw it, against what it reserves (or its own peak).
          behind={
            u?.cpuSeries && (
              <Spark series={u.cpuSeries} top={Math.max(reservedM > 0 ? reservedM : 0, ...u.cpuSeries) * 1.08} />
            )
          }
          fill={u && reservedM > 0 && (u.cpuSeries?.length ?? 0) < 2 ? u.cpuM / reservedM : undefined}
          fillTone="bg-idle"
        />
      </div>
    </Card>
  );
}

/**
 * A node with nothing running. One calm card that confirms it at a glance: the bays are
 * free, how the last job went, and what is next.
 */
function IdleCard({
  bays,
  nodes = 1,
  T,
  m,
  now,
  blocked,
}: {
  bays: number;
  nodes?: number;
  T: Target;
  m: Model;
  now: number;
  blocked: boolean;
}) {
  const last = m.lastFinished;
  const next = T.queue.length ? T.queue.reduce((a, b) => (b.startsAt < a.startsAt ? b : a)) : null;
  const waitingJobs = next ? T.queue.filter((q) => q.job.runId === next.job.runId).length : 0;
  const free = bays === 1 ? "The bay is free" : bays === 2 ? "Both bays are free" : `All ${bays} bays are free`;
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="grid gap-1 px-5 py-5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <i
            className={cn("size-1.5 shrink-0 rounded-full", blocked ? "animate-pulse bg-run" : "bg-idle/60")}
            aria-hidden="true"
          />
          <span className="font-semibold tracking-wider uppercase">
            {nodes > 1 ? `${bays} bays on ${nodes} nodes` : bays === 1 ? "Bay 1" : `Bays 1 to ${bays}`}
          </span>
        </div>
        <h3 className="text-xl leading-tight font-semibold tracking-tight">{blocked ? "Waiting for CPU" : free}</h3>
        <p className="text-[13px] text-muted-foreground">
          {blocked
            ? "A runner is queued and starts once the node has its reserved CPU to give."
            : m.loading
              ? "Checking GitHub for what is waiting…"
              : next
                ? "A job is waiting and should be picked up in a moment."
                : "New jobs start as soon as they are queued."}
        </p>
      </div>
      <div className="grid grid-cols-2 divide-x border-t bg-muted/40">
        <Fact
          label="Last finished"
          value={
            last ? (
              <span className={cn((last.kind === "success" || last.kind === "failure") && KIND_INK[last.kind])}>
                {label(last.kind)}
              </span>
            ) : (
              "—"
            )
          }
          note={
            last
              ? `${last.repo} · ${last.name}, ${ago(Date.parse(last.completedAt ?? ""), now)}`
              : m.loading
                ? "loading…"
                : "nothing yet"
          }
        />
        <Fact
          label="Next"
          value={next ? startsIn(next, now, false) : "Nothing waiting"}
          note={
            next
              ? `${next.job.repo} ${next.job.pr ? `#${next.job.pr}` : next.job.branch} · ${waitingJobs} job${waitingJobs === 1 ? "" : "s"}`
              : undefined
          }
        />
      </div>
    </Card>
  );
}

/** Busy bays are cards; free ones are a quiet row of chips, so running work dominates. */
function NodeBays({ n, T, m, now }: { n: NodeInfo; T: Target; m: Model; now: number }) {
  if (!n.bays.length)
    return <p className="py-3 text-sm text-muted-foreground">No bays: this node isn't taking runner pods.</p>;
  const all = n.bays.map((b, i) => ({ b, i }));
  const busy = all.filter((x) => !x.b.idle),
    free = all.filter((x) => x.b.idle);
  // A runner pod the scheduler can't place yet means a "free" bay is really waiting for CPU.
  const blocked = T.waiting.length > 0;
  const lastDone = free[0]?.b.lastDone;
  if (!busy.length) return <IdleCard bays={n.bays.length} T={T} m={m} now={now} blocked={blocked} />;
  return (
    <>
      {busy.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-4">
          {busy.map((x) => (
            <BayCard key={x.i} b={x.b} i={x.i} T={T} loading={m.loading} now={now} reservedM={T.runnerCpuM} />
          ))}
        </div>
      )}
      {free.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("mr-1 font-semibold", blocked ? "text-run-ink" : "text-foreground/80")}>
            {blocked ? "Waiting for CPU" : free.length === n.bays.length ? "All free" : "Free"}
          </span>
          {free.map((x) => (
            <Badge
              key={x.i}
              variant="outline"
              className={cn("border-dashed font-normal text-muted-foreground", blocked && "border-run/50")}
            >
              Bay {x.i + 1}
            </Badge>
          ))}
          {blocked ? (
            <span className="ml-1.5">a runner is queued and starts once a running pod frees its reserved CPU</span>
          ) : !busy.length && Number.isFinite(lastDone) ? (
            <span className="ml-1.5">last job finished {ago(lastDone, now)}</span>
          ) : null}
        </div>
      )}
    </>
  );
}

export function Fleet({ m, now }: { m: Model; now: number }) {
  if (!m.targets.length) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Add a runner target to get started</CardTitle>
          <CardDescription className="max-w-prose">
            A target is a Kubernetes cluster running Actions Runner Controller, reached over SSH. Pitwall reads its
            nodes, runner pods and repos from there.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button onClick={() => openSettings(true)}>Add a target</Button>
        </CardFooter>
      </Card>
    );
  }
  return (
    <div className="grid gap-6">
      {m.targets.map((T) => (
        <div key={T.id} className="grid gap-3">
          {(m.multi || !T.ok) && (
            <div className="flex flex-wrap items-baseline gap-2.5 text-xs text-muted-foreground">
              <h3 className="text-[15px] font-semibold text-foreground">{T.name}</h3>
              <Badge variant="outline" className="font-mono font-normal">
                {T.host ?? T.hosts[0]}
              </Badge>
              <span>
                runs-on: <span className="font-mono">{T.label}</span>
              </span>
              {T.ok && (
                <span className="ml-auto tabular-nums">
                  {T.runningCount} of {T.slots} busy
                </span>
              )}
            </div>
          )}
          {!T.ok &&
            (T.checkedAt ? (
              <Notice
                tone={T.lastOkAt ? "warn" : "bad"}
                pulse={!!T.askedAt}
                title={`${T.name} isn't answering`}
                detail={
                  <>
                    {T.lastOkAt
                      ? `Showing what it reported ${ago(T.lastOkAt, now)}. Trying again.`
                      : "Pitwall keeps trying."}
                    {T.error && (
                      <span className="selectable ml-1.5 font-mono opacity-80">
                        {T.error.replace(/^[^:]+:\s*/, "")}
                      </span>
                    )}
                  </>
                }
              />
            ) : (
              <Notice pulse title={`Connecting to ${T.name}…`} />
            ))}
          {T.ok && T.stuck && (
            <Notice
              tone="warn"
              title={`${T.stuck.runners === 1 ? "A runner has" : `${T.stuck.runners} runners have`} had no job for ${approx(now - T.stuck.since)}${T.stuck.queued > 0 ? `, with ${T.stuck.queued} waiting` : ""}`}
              detail={
                T.stuck.queued > 0
                  ? "Likely a runner that couldn't register, or a host too busy to start it. Each card can copy its log command."
                  : "They hold bays without work. Deleting the pods frees them."
              }
            />
          )}
          {(T.ok || T.lastOkAt) && (
            // Last known picture while the target is unreachable: shown, but faded so it doesn't pass for live.
            <div className={cn("grid gap-3", !T.ok && "opacity-55 saturate-50")} aria-hidden={!T.ok || undefined}>
              {/* With every node idle, one card speaks for the whole target; the last job and the next are the same for all of them. */}
              {T.nodes.length > 1 && T.slots > 0 && T.nodes.every((n) => n.bays.every((b) => b.idle)) ? (
                <IdleCard
                  bays={T.slots}
                  nodes={T.nodes.filter((n) => n.bays.length).length}
                  T={T}
                  m={m}
                  now={now}
                  blocked={T.waiting.length > 0}
                />
              ) : (
                T.nodes.map((n, k) => (
                  <div key={n.name} className={cn("grid gap-3", k > 0 && "border-t border-dashed pt-4")}>
                    <NodeHeader n={n} target={T.id} />
                    <NodeBays n={n} T={T} m={m} now={now} />
                  </div>
                ))
              )}
              {T.waiting.length > 0 && (
                <p className="text-xs text-run-ink">
                  {T.waiting.length} runner pod{T.waiting.length > 1 ? "s" : ""} waiting for room on a node
                </p>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
