// The headline: what is running, what is waiting, and how the last job went.

import type { ReactNode } from "react";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ago, approx, dur } from "../format.js";
import { ExtLink, label } from "./bits";
import { startsIn } from "./changes";
import type { Model } from "./types";

export function StatCard({ title, value, note, tone }: { title: ReactNode; value: ReactNode; note?: ReactNode; tone?: string }) {
  return (
    <Card className="gap-2 py-5">
      <CardHeader className="gap-1.5">
        <CardDescription>{title}</CardDescription>
        <CardTitle className={cn("text-3xl font-semibold tracking-tight tabular-nums", tone)}>{value}</CardTitle>
      </CardHeader>
      {note && <CardFooter className="line-clamp-2 block text-xs text-muted-foreground">{note}</CardFooter>}
    </Card>
  );
}

function Placeholder() {
  return (
    <Card className="gap-2 py-5">
      <CardHeader><Skeleton className="h-4 w-24" /><Skeleton className="h-8 w-20" /></CardHeader>
    </Card>
  );
}

export function Headline({ m, now }: { m: Model; now: number }) {
  if (!m.targets.length) return null;
  const grid = "grid grid-cols-2 gap-4 @4xl/main:grid-cols-4";
  const q = m.targets.flatMap((T) => T.queue);
  const free = m.totalSlots - m.runningCount;
  const busy = (
    <StatCard title="Bays busy" note={free > 0 ? `${free} free` : "all in use"}
      value={<>{m.runningCount}<span className="text-lg font-medium text-muted-foreground">/{m.totalSlots}</span></>} />
  );
  // The Pi answers before GitHub does: show its bays now and hold the other cards' places.
  if (m.loading) {
    return <div className={grid}>{m.targets.some((T) => T.ok) ? busy : <Placeholder />}<Placeholder /><Placeholder /><Placeholder /></div>;
  }
  const next = q.length ? q.reduce((a, b) => (b.startsAt < a.startsAt ? b : a)) : null;
  const oldest = q.length ? Math.min(...q.map((x) => x.since)) : 0;
  const wait = now - oldest;
  const last = m.lastFinished;
  return (
    <div className={grid}>
      {busy}
      <StatCard title={q.length === 1 ? "Job waiting" : "Jobs waiting"} value={q.length} note={next ? startsIn(next, now, free <= 0).replace(/^in /, "next starts in ") : "the queue is empty"} />
      <StatCard title="Longest wait" value={q.length ? (wait >= 60e3 ? approx(wait) : dur(wait)) : "—"}
        note={q.length ? `${q[0].job.repo} · ${q[0].job.name}` : "nothing is waiting"} />
      {last ? (
        <StatCard title={`Last finished · ${ago(Date.parse(last.completedAt!), now)}`} value={label(last.kind)}
          tone={last.kind === "success" ? "text-pass-ink" : last.kind === "failure" ? "text-fail-ink" : undefined}
          note={<>{last.repo} · <ExtLink href={last.url}>{last.name}</ExtLink></>} />
      ) : (
        <StatCard title="Last finished" value="—" note="no finished jobs yet" />
      )}
    </div>
  );
}

/**
 * The same facts as the headline cards, as one line of text: for when the bay cards
 * should lead the screen instead.
 */
export function StatusLine({ m, now }: { m: Model; now: number }) {
  if (!m.targets.length) return null;
  const q = m.targets.flatMap((T) => T.queue);
  const free = m.totalSlots - m.runningCount;
  const next = q.length ? q.reduce((a, b) => (b.startsAt < a.startsAt ? b : a)) : null;
  const wait = q.length ? now - Math.min(...q.map((x) => x.since)) : 0;
  const last = m.lastFinished;
  const n = "font-semibold text-foreground tabular-nums";
  const Sep = () => <span className="text-border" aria-hidden="true">|</span>;
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[15px] text-muted-foreground">
      <span><b className={n}>{m.runningCount} of {m.totalSlots}</b> bays busy</span>
      {m.loading ? <Skeleton className="h-4 w-56 self-center" /> : (
        <>
          <Sep />
          {q.length
            ? <span><b className={n}>{q.length}</b> waiting, oldest <b className={n}>{wait >= 60e3 ? approx(wait) : dur(wait)}</b>{next && <>, {startsIn(next, now, free <= 0).replace(/^in /, "next in ")}</>}</span>
            : <span>nothing waiting</span>}
          {last && (
            <>
              <Sep />
              <span className="min-w-0 truncate">last: <b className={cn("font-semibold", last.kind === "success" ? "text-pass-ink" : last.kind === "failure" ? "text-fail-ink" : "text-foreground")}>{label(last.kind)}</b>{" "}
                {last.repo} · <ExtLink href={last.url}>{last.name}</ExtLink>, {ago(Date.parse(last.completedAt!), now)}</span>
            </>
          )}
        </>
      )}
    </p>
  );
}
