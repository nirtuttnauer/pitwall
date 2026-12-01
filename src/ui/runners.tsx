// Runners: each node with its vitals, and a card for every bay that has a runner in it.

import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { ago, approx, clock, pct } from "../format.js";
import { stepInfo } from "../model.js";
import { ActionButton, ChangeChip, ExtLink } from "./bits";
import { openSettings } from "./store";
import type { Bay, Model, NodeInfo, Target } from "./types";

const level = (x: number, warm: number, hot: number) => (x > hot ? "hot" : x > warm ? "warm" : "");
const TONE: Record<string, string> = { hot: "text-fail-ink", warm: "text-run-ink", "": "" };
const BAR: Record<string, string> = { hot: "[&>div]:bg-fail", warm: "[&>div]:bg-run", "": "[&>div]:bg-idle" };

function Meter({ name, frac, title, warm = 0.8, hot = 0.92 }: { name: string; frac: number; title: string; warm?: number; hot?: number }) {
  if (!Number.isFinite(frac)) return null;
  const l = level(frac, warm, hot);
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <span className="text-muted-foreground">{name}</span>
      <Progress value={Math.round(Math.min(1, frac) * 100)} className={cn("h-1 w-12", BAR[l])} />
      <span className={cn("tabular-nums", TONE[l])}>{pct(frac)}</span>
    </span>
  );
}

function NodeHead({ n }: { n: NodeInfo }) {
  const u = n.usage, v = n.vitals;
  const facts = [n.arch, `${Math.round(n.cpuM / 1000)} cores`, `${(n.mem / 2 ** 30).toFixed(0)} GB`, n.control && "control plane"].filter(Boolean).join(" · ");
  const temp = v && Number.isFinite(v.tempMilliC) ? v.tempMilliC! / 1000 : NaN;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <i className={cn("size-2 rounded-full", n.ready ? "bg-pass" : "bg-fail")} aria-hidden="true" />
        <b className="font-mono text-[13px] font-semibold">{n.name}</b>
        <span className="sr-only">{n.ready ? "ready" : "not ready"}</span>
        <span className="text-muted-foreground">{facts}</span>
        {!n.ready ? <Badge variant="outline" className="text-fail-ink">Not ready</Badge> : !n.schedulable ? <Badge variant="outline">Cordoned</Badge> : null}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {u && <Meter name="cpu" frac={u.cpuM / n.cpuM} title={`${(u.cpuM / 1000).toFixed(1)} of ${(n.cpuM / 1000).toFixed(0)} cores in use`} warm={0.85} hot={0.95} />}
        {u && <Meter name="mem" frac={u.mem / n.mem} title={`${(u.mem / 2 ** 30).toFixed(1)} of ${(n.mem / 2 ** 30).toFixed(1)} GB in use`} />}
        {v && <span title={`1-minute load average on ${v.cpus} cores`}><span className="text-muted-foreground">load </span><span className={cn("tabular-nums", TONE[level(v.load / v.cpus, 0.9, 1.5)])}>{v.load.toFixed(1)}</span></span>}
        {Number.isFinite(temp) && <span title="CPU temperature"><span className="text-muted-foreground">temp </span><span className={cn("tabular-nums", TONE[level(temp, 65, 75)])}>{Math.round(temp)}°</span></span>}
        <span className="text-muted-foreground tabular-nums">{n.busy}/{n.slots} busy</span>
      </div>
    </div>
  );
}

function BayCard({ b, i, loading, now }: { b: Bay; i: number; loading: boolean; now: number }) {
  const j = b.job;
  const st = j ? stepInfo(j) : null;
  const elapsed = now - b.since;
  const known = Number.isFinite(b.expected) && b.expected > 0;
  const over = known && elapsed > b.expected;
  const u = b.pod?.usage;
  return (
    <Card className="gap-4 py-4">
      <CardHeader className="gap-1 px-5">
        <CardDescription className="flex items-center gap-2 text-xs">
          <span className="font-semibold tracking-wider uppercase">Bay {i + 1}</span>
          <span className="inline-flex items-center gap-1.5 text-run-ink"><i className="size-1.5 animate-pulse rounded-full bg-run" />{j ? "Running" : "Starting"}</span>
        </CardDescription>
        <CardTitle className="truncate text-lg leading-snug">
          {j ? <ExtLink href={j.url}>{j.name}</ExtLink> : <span className="text-muted-foreground">{loading ? "Loading job…" : "Starting runner…"}</span>}
        </CardTitle>
        <CardAction className="font-mono text-2xl leading-none font-medium text-run-ink tabular-nums">{clock(elapsed)}</CardAction>
      </CardHeader>
      <CardContent className="grid gap-3 px-5">
        <div className="flex min-w-0 gap-2 text-xs whitespace-nowrap text-muted-foreground">
          <span className="font-medium text-foreground">{b.repo}</span>
          {j ? <ChangeChip job={j} className="-mx-1 max-w-[55%] shrink-0" /> : <span className="max-w-[55%] shrink-0 truncate font-mono">{b.pod?.name}</span>}
          {j?.pr && <span className="max-w-[40%] shrink-0 truncate font-mono">{j.branch}</span>}
          {j && <span className="truncate">{j.title}</span>}
        </div>
        {st?.current && (
          <div className="flex min-w-0 items-baseline gap-2 text-sm whitespace-nowrap">
            <span className="text-xs text-run-ink tabular-nums">{st.currentIndex + 1}/{st.total}</span>
            <span className="truncate">{st.current}</span>
          </div>
        )}
        {st ? (
          // Steps are the truest progress; without them, fall back to elapsed against the typical run.
          <div className="flex h-1.5 gap-[3px]" role="img" aria-label={`Step ${st.currentIndex + 1} of ${st.total}`}>
            {st.steps.map((s: { name: string; status: string; conclusion: string | null }, k: number) => (
              <i key={k} title={s.name} className={cn("flex-1 rounded-sm",
                s.status === "in_progress" ? "animate-pulse bg-run" : s.conclusion === "failure" ? "bg-fail" : s.status === "completed" ? "bg-run/70" : "bg-run/15")} />
            ))}
          </div>
        ) : (
          <Progress value={known ? Math.min(100, (elapsed / b.expected) * 100) : 0} className={cn("h-1.5 bg-run/15 [&>div]:bg-run", !known && "animate-pulse")} />
        )}
      </CardContent>
      <CardFooter className="justify-between gap-3 px-5 text-xs text-muted-foreground">
        <span className="truncate tabular-nums" title="This runner pod's CPU and memory right now">
          {u ? `${(u.cpuM / 1000).toFixed(2)} cores · ${(u.mem / 2 ** 30).toFixed(1)} GB` : ""}
        </span>
        <span className="flex items-center gap-3 whitespace-nowrap">
          <span className={cn("tabular-nums", over && "text-fail-ink")}>
            {!known ? "no history yet" : over ? `${approx(elapsed - b.expected)} over typical` : `${b.expected - elapsed < 60e3 ? "" : "~"}${approx(b.expected - elapsed)} left`}
          </span>
          {j && <span className="flex gap-1.5">{j.runner && <ActionButton action="log" job={j} />}<ActionButton action="cancelRun" job={j} /></span>}
        </span>
      </CardFooter>
    </Card>
  );
}

/** Busy bays are cards; free ones are a quiet row of chips, so running work dominates. */
function NodeBays({ n, T, m, now }: { n: NodeInfo; T: Target; m: Model; now: number }) {
  if (!n.bays.length) return <p className="py-3 text-sm text-muted-foreground">No bays: this node isn't taking runner pods.</p>;
  const all = n.bays.map((b, i) => ({ b, i }));
  const busy = all.filter((x) => !x.b.idle), free = all.filter((x) => x.b.idle);
  // A runner pod the scheduler can't place yet means a "free" bay is really waiting for CPU.
  const blocked = T.waiting.length > 0;
  const lastDone = free[0]?.b.lastDone;
  return (
    <>
      {busy.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
          {busy.map((x) => <BayCard key={x.i} b={x.b} i={x.i} loading={m.loading} now={now} />)}
        </div>
      )}
      {free.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("mr-1 font-semibold", blocked ? "text-run-ink" : "text-foreground/80")}>{blocked ? "Waiting for CPU" : free.length === n.bays.length ? "All free" : "Free"}</span>
          {free.map((x) => <Badge key={x.i} variant="outline" className={cn("border-dashed font-normal text-muted-foreground", blocked && "border-run/50")}>Bay {x.i + 1}</Badge>)}
          {blocked ? <span className="ml-1.5">a runner is queued and starts once a running pod frees its reserved CPU</span>
            : !busy.length && Number.isFinite(lastDone) ? <span className="ml-1.5">last job finished {ago(lastDone, now)}</span> : null}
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
          <CardDescription className="max-w-prose">A target is a Kubernetes cluster running Actions Runner Controller, reached over SSH. Pitwall reads its nodes, runner pods and repos from there.</CardDescription>
        </CardHeader>
        <CardFooter><Button onClick={() => openSettings(true)}>Add a target</Button></CardFooter>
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
              <Badge variant="outline" className="font-mono font-normal">{T.host ?? T.hosts[0]}</Badge>
              <span>runs-on: <span className="font-mono">{T.label}</span></span>
              {T.ok && <span className="ml-auto tabular-nums">{T.runningCount} of {T.slots} busy</span>}
            </div>
          )}
          {!T.ok ? (
            T.checkedAt ? (
              <Alert variant="destructive"><AlertTitle>Can't reach {T.name}</AlertTitle><AlertDescription className="selectable font-mono text-xs break-words">{T.error}</AlertDescription></Alert>
            ) : (
              <Alert><AlertTitle>Connecting to {T.name}…</AlertTitle></Alert>
            )
          ) : (
            <>
              {T.nodes.map((n, k) => (
                <div key={n.name} className={cn("grid gap-3", k > 0 && "border-t border-dashed pt-4")}>
                  <NodeHead n={n} />
                  <NodeBays n={n} T={T} m={m} now={now} />
                </div>
              ))}
              {T.waiting.length > 0 && <p className="text-xs text-run-ink">{T.waiting.length} runner pod{T.waiting.length > 1 ? "s" : ""} waiting for room on a node</p>}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
