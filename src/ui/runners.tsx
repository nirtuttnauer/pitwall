// Runners as a timing tower: each node with its vitals, and a row for every bay that has a runner in it.

import { Check, ChevronRight, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, approx, clock, dur, pct } from "../format.js";
import { stepInfo } from "../model.js";
import { AuthorChip } from "./authors";
import { ActionButton, ChangeChip, ExtLink, KIND_INK, label, Notice } from "./bits";
import { startsIn } from "./changes";
import { ghostGap, stepLayout } from "./logic";
import { openMachine, openSettings, startPreview, tauri } from "./store";
import type { Bay, Ghost, Model, NodeInfo, Step, Target } from "./types";

const level = (x: number, warm: number, hot: number) => (x > hot ? "hot" : x > warm ? "warm" : "");
const TONE: Record<string, string> = { hot: "text-fail-ink", warm: "text-run-ink", "": "" };

/**
 * A node's vitals for the sidebar, in one line under its name: CPU and memory as small meters.
 * Load and temperature are in the tooltip; the node's heading on Now warns when one runs hot. Colour only appears
 * when a reading runs warm or hot.
 */
export function NodeVitals({ n, named }: { n: NodeInfo; named: boolean }) {
  const u = n.usage,
    v = n.vitals;
  const temp = Number.isFinite(v?.tempMilliC) ? (v?.tempMilliC ?? NaN) / 1000 : NaN;
  const facts = [
    n.arch,
    Number.isFinite(n.cpuM) && `${Math.round(n.cpuM / 1000)} cores`,
    Number.isFinite(n.mem) && `${(n.mem / 2 ** 30).toFixed(0)} GB`,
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
          {!n.ready ? (
            <span className="text-fail-ink"> · {n.runner ? "offline" : "not ready"}</span>
          ) : !n.schedulable ? (
            " · cordoned"
          ) : (
            ""
          )}
        </div>
      )}
      {!named && !n.ready && <div className="text-fail-ink">{n.runner ? "offline" : "not ready"}</div>}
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

/** A delta against the best run as a timing screen writes it: +1:13 behind, −1:52 ahead. */
const signed = (ms: number) => `${ms < 0 ? "−" : "+"}${clock(Math.abs(ms))}`;

/**
 * A node's heading on Now: its name in mono, then one line of how it is doing, then the way
 * into its machine health. A reading is only coloured when it runs warm or hot.
 */
function NodeHeader({ n, target }: { n: NodeInfo; target: string }) {
  const u = n.usage,
    v = n.vitals;
  const temp = Number.isFinite(v?.tempMilliC) ? (v?.tempMilliC ?? NaN) / 1000 : NaN;
  const busy = n.bays.filter((b) => !b.idle).length;
  const readings = [
    u && { name: "cpu", tone: level(u.cpuM / n.cpuM, 0.85, 0.95), text: pct(u.cpuM / n.cpuM) },
    u && { name: "mem", tone: level(u.mem / n.mem, 0.8, 0.92), text: pct(u.mem / n.mem) },
    Number.isFinite(temp) && { name: "", tone: level(temp, 65, 75), text: `${Math.round(temp)}°C` },
  ].filter((w): w is { name: string; tone: string; text: string } => !!w);
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-x-3.5 gap-y-1 px-0.5">
      <h3 className="truncate font-mono text-[13.5px] font-semibold">{n.name}</h3>
      {n.local && <span className="text-[11.5px] text-muted-foreground">this machine</span>}
      <span className="flex min-w-0 flex-wrap gap-x-1.5 font-mono text-[11.5px] text-muted-foreground">
        {!n.ready ? (
          <span className="font-medium text-fail-ink">{n.runner ? "offline" : "not ready"}</span>
        ) : !n.schedulable ? (
          <span className="font-medium text-fail-ink">cordoned</span>
        ) : (
          <span>
            {busy} of {n.bays.length} bays
          </span>
        )}
        {readings.map((w) => (
          <span key={w.name || "temp"} className={cn(w.tone && `font-medium ${TONE[w.tone]}`)}>
            · {w.name} {w.text}
          </span>
        ))}
      </span>
      <button
        type="button"
        className="ml-auto flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs text-dim transition-colors hover:bg-accent hover:text-foreground"
        onClick={() => openMachine(target)}
      >
        Machine health
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}

/** How a finished or running step went against the best run's time for it. */
function stepTone(s: Step, took: number | null, best: number | null) {
  if (s.conclusion === "failure") return "bg-fail";
  if (s.status === "pending" || took === null || s.conclusion === "skipped") return "bg-todo";
  if (s.status === "in_progress") return best !== null && took <= best ? "bg-pass" : "bg-run";
  if (best === null) return "bg-pass";
  if (took < best - 1e3) return "bg-best";
  return took - best > Math.max(5e3, best * 0.2) ? "bg-run" : "bg-pass";
}

/**
 * A running job's steps as sectors of a lap, drawn in time along one axis (see stepLayout):
 * steps that ran are as wide as they took, steps to come share the time the job usually has
 * left. A sector is violet when it beat the best run, green when it kept pace and amber where
 * it lost time. What the best run still spent on the step in progress is hatched, and its
 * finish of each step is a faint tick, the last one its finish line.
 */
function Track({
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
  const { total: base, segments, ticks } = stepLayout(st.steps, now, left, ghost);
  const cur = st.currentIndex;
  const c = segments[cur];
  const extra = c && c.took !== null && c.ghost !== null ? Math.max(0, c.ghost - c.took) : 0;
  const total = base + extra;
  const pos = (ms: number) => `${((ms / total) * 100).toFixed(3)}%`;
  const shift = (k: number) => (cur >= 0 && k > cur ? extra : 0);
  // The head sits where the job is now: the end of the step in progress, or of the last one done.
  const lastRan = cur >= 0 ? cur : st.steps.findLastIndex((s: Step) => s.status === "completed");
  const head = lastRan >= 0 ? segments[lastRan].start + segments[lastRan].len : 0;
  const tone = cur >= 0 ? stepTone(st.steps[cur], c.took, c.ghost) : "bg-run";
  const headColor = tone === "bg-pass" ? "var(--pass)" : "var(--run)";
  return (
    <div
      className="relative h-2.5"
      role="img"
      aria-label={`Step ${Math.max(cur, lastRan) + 1} of ${st.total}${ticks.length ? ", against its best run" : ""}`}
    >
      {st.steps.map((s: Step, k: number) => {
        const { start, len, took, ghost: best } = segments[k];
        return (
          <Tooltip key={k}>
            <TooltipTrigger asChild>
              <i
                style={{ left: pos(start + shift(k)), width: `max(2px, calc(${pos(len)} - 3px))` }}
                className={cn(
                  "absolute inset-y-0 rounded-[3px] transition-[left,width] duration-1000 ease-linear",
                  stepTone(s, took, best),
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
      {extra > 0 && (
        <i
          aria-hidden="true"
          style={{ left: pos(head), width: `max(2px, calc(${pos(extra)} - 3px))` }}
          className={cn(
            "hatch absolute inset-y-0 rounded-[3px] transition-[left,width] duration-1000 ease-linear",
            tone === "bg-pass" ? "text-pass" : "text-run",
          )}
        />
      )}
      {ticks.map((t, n) => (
        <i
          key={`g${t.index}`}
          aria-hidden="true"
          data-ghost-tick
          style={{ left: `calc(${pos(t.at)} - 1px)` }}
          className={cn(
            "pointer-events-none absolute w-0.5 rounded-full bg-ghost transition-[left] duration-1000 ease-linear",
            n === ticks.length - 1 ? "-top-[5px] -bottom-[5px]" : "top-0.5 bottom-0.5 opacity-60",
          )}
        />
      ))}
      {lastRan >= 0 && (
        <i
          aria-hidden="true"
          style={{
            left: `calc(${pos(head)} - 2px)`,
            background: headColor,
            boxShadow: `0 0 0 3px color-mix(in oklab, ${headColor} 22%, transparent), 0 0 14px ${headColor}`,
          }}
          className="pointer-events-none absolute -top-1 h-[18px] w-1 rounded-[2px] transition-[left] duration-1000 ease-linear"
        />
      )}
    </div>
  );
}

/** How this run stands against its best so far, as a timing screen's delta, with the story on hover. */
function Delta({ st, now, ghost }: { st: NonNullable<ReturnType<typeof stepInfo>>; now: number; ghost: Ghost }) {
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
            "shrink-0 rounded-md px-[7px] py-[3px] font-mono text-[12.5px] font-medium",
            behind ? "bg-run/12 text-run-ink" : ahead ? "bg-pass/12 text-pass-ink" : "bg-secondary text-dim",
          )}
        >
          <span className="sr-only">{behind ? "behind best by " : ahead ? "ahead of best by " : ""}</span>
          {behind || ahead ? signed(gap.ms) : "level"}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        {behind ? `${dur(gap.ms)} behind` : ahead ? `${dur(-gap.ms)} ahead of` : "Level with"} the fastest passing run
        {ghost.sameBranch ? " on this branch" : ` (on ${ghost.branch})`}: {dur(ghost.ms)}, {when}. The ticks on the
        track mark where it finished each step.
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

/** A quiet button that copies a shell command; the command itself is in its tooltip. */
export function CopyCommand({ text, label }: { text: string; label: string }) {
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
 * row says so in one line and offers the command that shows why.
 */
function StartingBody({ b, T }: { b: Bay; T: Target }) {
  const waitingHere = T.queue.filter((q) => q.job.repo === b.repo).length;
  const pod = b.pod;
  const pending = pod?.phase === "Pending";
  const named = pod?.namespace && pod.name;
  if (!b.stuck)
    return (
      <div className="grid gap-2.5">
        <div className="h-2.5 animate-pulse rounded-[3px] bg-todo" />
        <span className="text-[12.5px] text-muted-foreground">
          {pending ? "Pulling its image or waiting for the node" : "Picking up a job"}
        </span>
      </div>
    );
  return (
    <div className="flex min-h-7 items-center gap-3 text-[12.5px] text-dim">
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

/**
 * One busy bay as a line on a timing tower: the bay, whose job it is, its delta to the best
 * run and its clock; under that, the job's steps as a lap, and when the bay should be free.
 */
function BayRow({ b, i, T, loading, now }: { b: Bay; i: number; T: Target; loading: boolean; now: number }) {
  const j = b.job;
  const st = j ? stepInfo(j) : null;
  const elapsed = now - b.since;
  const known = Number.isFinite(b.expected) && b.expected > 0;
  const over = known && elapsed > b.expected;
  const left = b.expected - elapsed;
  const u = b.pod?.usage;
  const started = new Date(b.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const nextStep = st && st.currentIndex >= 0 ? (st.steps[st.currentIndex + 1] as Step | undefined) : undefined;
  return (
    <article
      className={cn("grid gap-3.5 border-b px-5 pt-[18px] pb-4 transition-opacity", b.muted && "opacity-45")}
      title={b.muted ? "Not by the authors the wall is filtered to" : undefined}
    >
      <div className="grid grid-cols-[34px_minmax(0,1fr)_auto_auto] items-center gap-x-3 @lg/main:gap-x-4">
        <span
          title={
            u
              ? `Using ${(u.cpuM / 1000).toFixed(2)} cores and ${(u.mem / 2 ** 30).toFixed(1)} GB · up since ${started}`
              : `Up since ${started}`
          }
          className="grid size-[34px] place-items-center rounded-[9px] border bg-well font-mono text-[13px] font-semibold text-dim"
        >
          <span className="sr-only">Bay </span>
          {i + 1}
        </span>
        <div className="grid min-w-0 gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="min-w-0 truncate text-base leading-tight font-semibold tracking-[-0.015em]">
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
            {j && <AuthorChip job={j} />}
          </div>
          <div className="flex min-w-0 items-center font-mono text-[11.5px] text-muted-foreground">
            <span className="shrink-0">{b.repo}</span>
            {j ? (
              <>
                <span className="px-1.5">·</span>
                <ChangeChip job={j} className="-mx-1 text-[11.5px]" />
                <span className="ml-2 hidden min-w-0 truncate font-sans @3xl/main:inline" title={j.title}>
                  {j.title}
                </span>
              </>
            ) : (
              b.pod?.name && <span className="ml-2 truncate">{b.pod.name}</span>
            )}
          </div>
        </div>
        <div className="flex items-baseline gap-2.5 @2xl/main:gap-3.5">
          {st && b.ghost && <Delta st={st} now={now} ghost={b.ghost} />}
          <span
            className="font-mono text-2xl leading-none font-medium tracking-[-0.04em] @2xl/main:text-[30px]"
            title={`Running since ${started}`}
          >
            {clock(elapsed)}
          </span>
        </div>
        {j && (
          <span className="-my-1 -mr-2 flex justify-end has-[[data-armed]]:mr-0">
            {j.runner && <ActionButton action="log" job={j} icon />}
            <ActionButton action="cancelRun" job={j} icon />
          </span>
        )}
      </div>
      <div className="grid gap-2.5 @lg/main:pl-[50px]">
        {!j && !loading ? (
          <StartingBody b={b} T={T} />
        ) : (
          <>
            {st ? (
              <Track st={st} now={now} left={known ? Math.max(0, left) : null} ghost={b.ghost} />
            ) : (
              <div className="relative h-2.5 overflow-hidden rounded-[3px] bg-todo">
                <i
                  className={cn("absolute inset-y-0 left-0 rounded-[3px] bg-run", !known && "animate-pulse")}
                  style={{ width: `${known ? Math.min(100, (elapsed / b.expected) * 100) : 0}%` }}
                />
              </div>
            )}
            <div className="flex min-w-0 items-baseline justify-between gap-3 text-[12.5px] whitespace-nowrap">
              <span className="min-w-0 truncate text-dim">
                {st?.current ? (
                  <>
                    <span className="font-medium text-foreground">
                      Step {st.currentIndex + 1} of {st.total}
                    </span>{" "}
                    {st.current}
                    <span className="text-muted-foreground">
                      {" · "}
                      {nextStep ? <>next: {nextStep.name}</> : "the last step"}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    {!j ? "Picking up a job" : st && st.done > 0 ? "Between steps" : "Waiting for its first step"}
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-dim">
                {!known ? (
                  <span className="text-muted-foreground">no history yet</span>
                ) : over ? (
                  <span className="text-fail-ink">
                    over by {approx(elapsed - b.expected)}
                    <span className="text-muted-foreground"> · usually {approx(b.expected)}</span>
                  </span>
                ) : (
                  <>
                    {left < 60e3 ? "under a minute" : `~${approx(left)}`} left
                    <span className="text-muted-foreground"> · usually {approx(b.expected)}</span>
                  </>
                )}
              </span>
            </div>
          </>
        )}
      </div>
    </article>
  );
}

/** "Bay 3" or "Bays 2–6" or "Bays 1, 3": the free bays of a node, named as briefly as they can be. */
function bayNames(list: number[]) {
  if (list.length === 1) return `Bay ${list[0]}`;
  const run = list.every((x, k) => k === 0 || x === list[k - 1] + 1);
  return run ? `Bays ${list[0]}–${list.at(-1)}` : `Bays ${list.join(", ")}`;
}

/** A cell of the idle panel: a small label, one value, and a quiet line under it. */
function IdleFact({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: string }) {
  return (
    <div className="grid min-w-0 content-start gap-1 px-5 py-4">
      <dt className="cap text-muted-foreground">{label}</dt>
      <dd className={cn("truncate text-[15px] font-semibold", tone)}>{value}</dd>
      {note && <dd className="truncate text-[11.5px] text-muted-foreground">{note}</dd>}
    </div>
  );
}

/**
 * A node with nothing running. The headline already says the bays are free, so the panel says
 * what it adds: how the last job went and what is next, with the free bays as the same quiet
 * line that sits under a busy node.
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
  return (
    <div className="overflow-hidden rounded-[14px] border bg-card shadow-lift">
      <dl className="grid grid-cols-1 divide-y @lg/main:grid-cols-2 @lg/main:divide-x @lg/main:divide-y-0">
        <IdleFact
          label="Last finished"
          value={last ? label(last.kind) : "—"}
          tone={last && (last.kind === "success" || last.kind === "failure") ? KIND_INK[last.kind] : undefined}
          note={
            last
              ? `${last.repo} · ${last.name}, ${ago(Date.parse(last.completedAt ?? ""), now)}`
              : m.loading
                ? "loading…"
                : "nothing yet"
          }
        />
        <IdleFact
          label="Next"
          value={next ? startsIn(next, now, false) : m.loading ? "—" : "Nothing waiting"}
          tone={next ? "text-run-ink" : undefined}
          note={
            next
              ? `${next.job.repo} ${next.job.pr ? `#${next.job.pr}` : next.job.branch} · ${waitingJobs} job${waitingJobs === 1 ? "" : "s"}`
              : m.loading
                ? "checking GitHub…"
                : "new jobs start as soon as they are queued"
          }
        />
      </dl>
      <div className="flex items-center gap-2.5 border-t bg-well/60 px-5 py-[11px] text-[12.5px]">
        <i
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full border-[1.5px]", blocked ? "border-run" : "border-pass")}
        />
        <span className="shrink-0 font-medium text-foreground">
          {nodes > 1 ? `${bays} bays on ${nodes} nodes` : bayNames(Array.from({ length: bays }, (_, k) => k + 1))}
        </span>
        <span className="truncate text-muted-foreground">
          {blocked
            ? "a runner is queued and starts once the node has its reserved CPU to give"
            : bays === 1
              ? "free, ready for the next job"
              : "free, ready for the next jobs"}
        </span>
      </div>
    </div>
  );
}

/** A node's busy bays as rows of one panel, with its free bays as a quiet line at the foot. */
function NodeBays({ n, T, m, now }: { n: NodeInfo; T: Target; m: Model; now: number }) {
  if (!n.bays.length)
    return <p className="py-3 text-sm text-muted-foreground">No bays: this node isn't taking runner pods.</p>;
  const all = n.bays.map((b, i) => ({ b, i }));
  const busy = all.filter((x) => !x.b.idle),
    free = all.filter((x) => x.b.idle);
  // A runner pod the scheduler can't place yet means a "free" bay is really waiting for CPU.
  const blocked = T.waiting.length > 0;
  if (!busy.length) return <IdleCard bays={n.bays.length} T={T} m={m} now={now} blocked={blocked} />;
  return (
    <div className="overflow-hidden rounded-[14px] border bg-card shadow-lift [&>article:last-child]:border-b-0">
      {busy.map((x) => (
        <BayRow key={x.i} b={x.b} i={x.i} T={T} loading={m.loading} now={now} />
      ))}
      {free.length > 0 && (
        <div className="flex items-center gap-2.5 border-t bg-well/60 px-5 py-[11px] text-[12.5px] text-dim">
          <i
            aria-hidden="true"
            className={cn("size-1.5 shrink-0 rounded-full border-[1.5px]", blocked ? "border-run" : "border-pass")}
          />
          <span className="font-medium text-foreground">{bayNames(free.map((x) => x.i + 1))}</span>
          <span className="truncate text-muted-foreground">
            {blocked
              ? "waiting for a running pod to free its reserved CPU"
              : free.length === 1
                ? "free, ready for the next job"
                : "free, ready for the next jobs"}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Every bay at a glance, as lights on a panel: each one fills as its job runs, amber while it is
 * on time and red once it runs past its usual time. Free bays stay dark.
 */
export function BayLights({ m, now }: { m: Model; now: number }) {
  const nodes = m.targets.filter((T) => T.ok).flatMap((T) => T.nodes.filter((n) => n.bays.length));
  if (!nodes.length) return null;
  return (
    <div
      role="img"
      aria-label={`${m.runningCount} of ${m.totalSlots} bays busy`}
      className="dotgrid flex shrink-0 flex-wrap items-end gap-[22px] rounded-[14px] border bg-well px-[18px] pt-3.5 pb-3"
    >
      {nodes.map((n) => (
        <div key={n.name} className="grid gap-2">
          <div className="flex gap-[5px]">
            {n.bays.map((b, k) => {
              const elapsed = now - b.since;
              const known = Number.isFinite(b.expected) && b.expected > 0;
              const fill = b.idle ? 0 : known ? Math.min(1, elapsed / b.expected) : 0.5;
              const over = !b.idle && known && elapsed > b.expected;
              const color = over ? "var(--fail)" : "var(--run)";
              return (
                <span
                  key={k}
                  title={`Bay ${k + 1}: ${b.idle ? "free" : (b.job?.name ?? "starting")}`}
                  className="relative h-11 w-[22px] overflow-hidden rounded-md border bg-card"
                >
                  {!b.idle && (
                    <i
                      className="absolute inset-x-0 bottom-0 transition-[height] duration-1000 ease-linear"
                      style={{
                        height: `${Math.max(8, fill * 100)}%`,
                        background: color,
                        boxShadow: `0 0 10px color-mix(in oklab, ${color} 30%, transparent)`,
                      }}
                    />
                  )}
                </span>
              );
            })}
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">{n.name}</span>
        </div>
      ))}
    </div>
  );
}

/** One way in on the first run: what it is, what it needs, and the button that starts it. */
function FirstRunChoice({
  title,
  note,
  children,
  action,
}: {
  title: string;
  note: ReactNode;
  children?: ReactNode;
  action: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="grid gap-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs leading-snug text-muted-foreground">{note}</p>
      </div>
      {children && <ul className="grid gap-1.5 text-xs text-muted-foreground">{children}</ul>}
      <div className="mt-auto pt-1">{action}</div>
    </section>
  );
}

/** A check to run before adding a target, with its command to copy. */
function ReadyCheck({ text, command }: { text: ReactNode; command?: string }) {
  return (
    <li className="flex items-center justify-between gap-2">
      <span className="min-w-0">{text}</span>
      {command && <CopyCommand text={command} label="Copy" />}
    </li>
  );
}

/**
 * Nothing to watch yet: the three ways in, in the order most people want them. Plain runners
 * need only a gh sign-in; a cluster needs ARC and SSH (or the Helm chart inside it); and the
 * browser version can look around with sample data first.
 */
function FirstRun() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Where do your runners live?</CardTitle>
        <CardDescription className="max-w-prose">
          Pick one to start. You can add more targets, of either kind, in Settings later.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-3">
        <FirstRunChoice
          title="Runners on a Mac, PC or Pi"
          note="Plain self-hosted runners, no Kubernetes. Pitwall reads them and their jobs from GitHub, so there's nothing to install on the machines."
          action={<Button onClick={() => openSettings(true, "github")}>Add these runners</Button>}
        >
          <ReadyCheck text="gh is signed in to GitHub" command="gh auth status" />
          <ReadyCheck text="You're an admin of the repos, to see their runners" />
        </FirstRunChoice>
        <FirstRunChoice
          title="A Kubernetes cluster with ARC"
          note="Actions Runner Controller with a runner scale set. Pitwall reaches the cluster over SSH and finds its nodes, runner pods and repos."
          action={
            <Button variant="outline" onClick={() => openSettings(true, "ssh")}>
              Add a cluster
            </Button>
          }
        >
          <ReadyCheck text="kubectl works over SSH" command="ssh -o BatchMode=yes <host> kubectl get nodes" />
          <ReadyCheck text="gh is signed in to GitHub" command="gh auth status" />
          <ReadyCheck
            text="Or run Pitwall inside the cluster, no SSH"
            command={`helm install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall --namespace pitwall --create-namespace --set target.label=<runs-on label> --set github.token="$(gh auth token)"`}
          />
        </FirstRunChoice>
        {/* The desktop app has its own demo (PITWALL_DEMO=1); this preview is the browser version's. */}
        {!tauri && (
          <FirstRunChoice
            title="Look around with sample data"
            note="A made-up fleet with jobs running and waiting, so you can see what Pitwall shows before connecting anything. Nothing is saved."
            action={
              <Button variant="outline" onClick={startPreview}>
                Explore with sample data
              </Button>
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

export function Fleet({ m, now }: { m: Model; now: number }) {
  if (!m.targets.length) return <FirstRun />;
  return (
    <div className="grid gap-6">
      {m.targets.map((T) => (
        <div key={T.id} className="grid gap-3">
          {(m.multi || !T.ok) && (
            <div className="flex flex-wrap items-baseline gap-2.5 text-xs text-muted-foreground">
              <h3 className="text-[15px] font-semibold text-foreground">{T.name}</h3>
              <Badge variant="outline" className="font-mono font-normal">
                {T.source === "github" ? "GitHub runners" : (T.host ?? T.hosts[0])}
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
            <div className={cn("grid gap-7", !T.ok && "opacity-55 saturate-50")} aria-hidden={!T.ok || undefined}>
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
                T.nodes.map((n) => (
                  <section key={n.name} aria-label={n.name} className="grid gap-2.5">
                    <NodeHeader n={n} target={T.id} />
                    <NodeBays n={n} T={T} m={m} now={now} />
                  </section>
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
