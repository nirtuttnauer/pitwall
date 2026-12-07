// Runners: each node with its vitals, and a card for every bay that has a runner in it.

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, approx, clock, dur, pct } from "../format.js";
import { stepInfo } from "../model.js";
import { ActionButton, ChangeChip, ExtLink, KIND_INK, label } from "./bits";
import { startsIn } from "./changes";
import { openSettings } from "./store";
import type { Bay, Model, NodeInfo, Step, Target } from "./types";

const level = (x: number, warm: number, hot: number) => (x > hot ? "hot" : x > warm ? "warm" : "");
const TONE: Record<string, string> = { hot: "text-fail-ink", warm: "text-run-ink", "": "" };

/**
 * A node's vitals in two short lines, for the sidebar: CPU and memory in use, then load and
 * temperature. Colour only appears when a reading is running warm or hot.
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
  ]
    .filter(Boolean)
    .join(" · ");
  const pair = "flex items-baseline justify-between gap-1.5";
  const key = "text-sidebar-foreground/55";
  const pctCell = (name: string, frac: number, warm: number, hot: number, title: string) => (
    <span className={pair} title={title}>
      <span className={key}>{name}</span>
      <span className={cn("tabular-nums", TONE[level(frac, warm, hot)])}>{pct(frac)}</span>
    </span>
  );
  return (
    <div className="grid gap-0.5 pl-[18px] text-[11px] leading-4 text-sidebar-foreground/80" title={facts}>
      {named && (
        <div className="truncate font-mono">
          {n.name}
          {!n.ready ? <span className="text-fail-ink"> · not ready</span> : !n.schedulable ? " · cordoned" : ""}
        </div>
      )}
      {!named && !n.ready && <div className="text-fail-ink">not ready</div>}
      <div className="grid grid-cols-2 gap-x-4">
        {u &&
          pctCell(
            "cpu",
            u.cpuM / n.cpuM,
            0.85,
            0.95,
            `${(u.cpuM / 1000).toFixed(1)} of ${(n.cpuM / 1000).toFixed(0)} cores in use`,
          )}
        {u &&
          pctCell(
            "mem",
            u.mem / n.mem,
            0.8,
            0.92,
            `${(u.mem / 2 ** 30).toFixed(1)} of ${(n.mem / 2 ** 30).toFixed(1)} GB in use`,
          )}
        {v && (
          <span className={pair} title={`1-minute load average on ${v.cpus} cores`}>
            <span className={key}>load</span>
            <span className={cn("tabular-nums", TONE[level(v.load / v.cpus, 0.9, 1.5)])}>{v.load.toFixed(1)}</span>
          </span>
        )}
        {Number.isFinite(temp) && (
          <span className={pair} title="CPU temperature">
            <span className={key}>temp</span>
            <span className={cn("tabular-nums", TONE[level(temp, 65, 75)])}>{Math.round(temp)}°</span>
          </span>
        )}
      </div>
    </div>
  );
}

/** How long a step took, or has taken so far; null when it hasn't started or GitHub gave no times. */
function stepMs(s: Step, now: number): number | null {
  if (s.status === "in_progress") {
    const at = Date.parse(s.at ?? "");
    return Number.isFinite(at) ? Math.max(0, now - at) : null;
  }
  return s.status === "completed" && Number.isFinite(s.ms) ? (s.ms as number) : null;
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
      className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[58%] w-full text-idle"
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
          className={cn("absolute bottom-0 left-0 h-0.5 transition-[width] duration-1000 ease-linear", fillTone)}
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
 * A running job's steps, drawn in time. Steps that ran are as wide as they took (a sliver at
 * least: 3% of the time so far). Steps still to come share the time the job typically has left
 * (`left`), so the filled part is also how far through the job is; with no typical run, each
 * gets an average step.
 */
function StepBar({
  st,
  now,
  left,
}: {
  st: NonNullable<ReturnType<typeof stepInfo>>;
  now: number;
  left: number | null;
}) {
  const spent = st.steps.reduce((sum: number, x: Step) => sum + (stepMs(x, now) ?? 0), 0);
  const slim = Math.max(1, spent * 0.03);
  const toCome = st.steps.filter((x: Step) => stepMs(x, now) === null).length;
  const ran = st.total - toCome;
  const ahead = toCome ? Math.max(slim, left !== null ? left / toCome : spent / Math.max(1, ran)) : slim;
  return (
    <div className="flex h-1.5 gap-[3px]" role="img" aria-label={`Step ${st.currentIndex + 1} of ${st.total}`}>
      {st.steps.map((s: Step, k: number) => {
        const took = stepMs(s, now);
        return (
          <Tooltip key={k}>
            <TooltipTrigger asChild>
              <i
                style={{ flexGrow: took === null ? ahead : Math.max(took, slim) }}
                className={cn(
                  "min-w-1.5 basis-0 rounded-sm transition-[flex-grow] duration-1000 ease-linear",
                  s.status === "in_progress"
                    ? "animate-pulse bg-run"
                    : s.conclusion === "failure"
                      ? "bg-fail"
                      : s.status === "completed"
                        ? "bg-run/70"
                        : "bg-run/15",
                )}
              />
            </TooltipTrigger>
            <TooltipContent>
              {s.name}
              {took !== null ? ` · ${dur(took)}${s.status === "in_progress" ? " so far" : ""}` : " · not started"}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

/**
 * A bay with a runner in it. It reads top to bottom as three answers: whose job this is,
 * how far along it is, and when the bay will be free.
 */
/** A command to copy, with a button that copies it. */
function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2">
      <code className="selectable min-w-0 flex-1 truncate font-mono text-[11px]" title={text}>
        {text}
      </code>
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-6 shrink-0"
        aria-label="Copy the command"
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
      </Button>
    </div>
  );
}

/**
 * A bay whose runner pod has no job yet. Usually that lasts seconds; when it lasts minutes the
 * card says what is likely wrong and how to look, instead of "picking up a job" forever.
 */
function StartingBody({ b, T, now }: { b: Bay; T: Target; now: number }) {
  const waitingHere = T.queue.filter((q) => q.job.repo === b.repo).length;
  const pod = b.pod;
  const pending = pod?.phase === "Pending";
  const logs = pod?.namespace && pod.name ? `kubectl logs -n ${pod.namespace} ${pod.name} -c runner --tail=50` : null;
  const describe = pod?.namespace && pod.name ? `kubectl describe pod -n ${pod.namespace} ${pod.name}` : null;
  if (!b.stuck)
    return (
      <div className="grid gap-2">
        <Progress value={0} className="h-1.5 animate-pulse bg-run/15 [&>div]:bg-run" />
        <span className="text-[13px] text-muted-foreground">
          {pending ? "Pod starting: pulling its image or waiting for the node" : "Picking up a job"}
        </span>
      </div>
    );
  return (
    <div className="grid gap-2">
      <Progress value={0} className="h-1.5 bg-run/25 [&>div]:bg-run" />
      <p className="text-[13px] leading-snug text-run-ink">
        {pending
          ? `The pod has been starting for ${approx(now - b.since)}. Its events say what it's waiting for.`
          : waitingHere > 0
            ? `${waitingHere} ${b.repo} job${waitingHere === 1 ? " is" : "s are"} waiting, but GitHub hasn't given this runner one in ${approx(now - b.since)}. It may not have registered; its log says why.`
            : `Nothing is waiting for it, and it has had no job for ${approx(now - b.since)}. ARC normally removes a runner like this.`}
      </p>
      {(pending ? describe : logs) && <CopyCommand text={(pending ? describe : logs) as string} />}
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
    <Card className="gap-0 overflow-hidden py-0">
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
              <span className={b.stuck ? "text-run-ink" : "text-muted-foreground"}>
                {loading
                  ? "Loading job…"
                  : b.stuck
                    ? `No job after ${approx(now - b.since)}`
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
          <StartingBody b={b} T={T} now={now} />
        ) : (
          <div className="grid gap-2">
            {st ? (
              <StepBar st={st} now={now} left={known ? Math.max(0, left) : null} />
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
            {st?.current && (
              <p className="-mt-1 truncate text-xs text-muted-foreground">
                {nextStep ? <>then {nextStep.name}</> : "the last step"}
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
          tone="text-run-ink"
          note={`since ${started}`}
        />
        {!j ? (
          <Fact
            label="Pod"
            value={b.pod?.phase ?? "—"}
            tone={b.stuck ? "text-run-ink" : undefined}
            note={b.pod?.phase === "Pending" ? "containers starting" : "no job yet"}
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
              ? `${(u.mem / 2 ** 30).toFixed(1)} GB${reservedM > 0 ? ` · ${(reservedM / 1000).toFixed(1)} reserved` : ""}`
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
              <Alert variant="destructive">
                <AlertTitle>Can't reach {T.name}</AlertTitle>
                <AlertDescription className="selectable font-mono text-xs break-words">{T.error}</AlertDescription>
                {T.lastOkAt ? (
                  <AlertDescription className="text-xs">
                    Below is what it last said, {ago(T.lastOkAt, now)}. Pitwall keeps trying.
                  </AlertDescription>
                ) : null}
              </Alert>
            ) : (
              <Alert>
                <AlertTitle>Connecting to {T.name}…</AlertTitle>
              </Alert>
            ))}
          {T.ok && T.stuck && (
            <Alert className="border-run/40">
              <AlertTitle className="text-run-ink">
                {T.stuck.runners === 1 ? "A runner has" : `${T.stuck.runners} runners have`} had no job for{" "}
                {approx(now - T.stuck.since)}
                {T.stuck.queued > 0 ? ` while ${T.stuck.queued} job${T.stuck.queued === 1 ? " waits" : "s wait"}` : ""}
              </AlertTitle>
              <AlertDescription className="text-xs">
                {T.stuck.queued > 0
                  ? "GitHub isn't handing them the waiting jobs. Usually the runner failed to register (an expired token, an outdated runner version, or a label mismatch) or the host is too busy to finish starting it. The runner's log on its card says which."
                  : "They are holding bays without work. ARC normally scales idle runners away; deleting the pods frees the bays."}
              </AlertDescription>
            </Alert>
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
                    {/* Vitals live in the sidebar; here a node only needs its name, and only when there are several. */}
                    {T.nodes.length > 1 && <div className="font-mono text-xs font-semibold">{n.name}</div>}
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
