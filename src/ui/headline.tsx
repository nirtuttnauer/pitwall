// The headline: what is running, what is waiting, and how the last job went.
// The same four cards open the Now screen and the menu bar panel.

import type { ReactNode } from "react";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ago, approx, dur } from "../format.js";
import { ExtLink, label } from "./bits";
import type { Model } from "./types";

export function StatCard({ title, value, note, tone, compact }: { title: ReactNode; value: ReactNode; note?: ReactNode; tone?: string; compact?: boolean }) {
  return (
    <Card className={cn("gap-2", compact ? "py-3" : "py-5")}>
      <CardHeader className={compact ? "gap-1 px-4" : "gap-1.5"}>
        <CardDescription>{title}</CardDescription>
        <CardTitle className={cn("font-semibold tracking-tight tabular-nums", compact ? "text-2xl" : "text-3xl", tone)}>{value}</CardTitle>
      </CardHeader>
      {note && <CardFooter className={cn("line-clamp-2 block text-xs text-muted-foreground", compact && "px-4")}>{note}</CardFooter>}
    </Card>
  );
}

function Placeholder({ compact }: { compact?: boolean }) {
  return (
    <Card className={cn("gap-2", compact ? "py-3" : "py-5")}>
      <CardHeader className={compact ? "px-4" : ""}><Skeleton className="h-4 w-24" /><Skeleton className="h-8 w-20" /></CardHeader>
    </Card>
  );
}

export function Headline({ m, now, compact }: { m: Model; now: number; compact?: boolean }) {
  if (!m.targets.length) return null;
  const grid = cn("grid grid-cols-2 gap-3", !compact && "gap-4 @4xl/main:grid-cols-4");
  const q = m.targets.flatMap((T) => T.queue);
  const free = m.totalSlots - m.runningCount;
  const busy = (
    <StatCard compact={compact} title="Bays busy" note={free > 0 ? `${free} free` : "all in use"}
      value={<>{m.runningCount}<span className="text-lg font-medium text-muted-foreground">/{m.totalSlots}</span></>} />
  );
  // The Pi answers before GitHub does: show its bays now and hold the other cards' places.
  if (m.loading) {
    return <div className={grid}>{m.targets.some((T) => T.ok) ? busy : <Placeholder compact={compact} />}<Placeholder compact={compact} /><Placeholder compact={compact} /><Placeholder compact={compact} /></div>;
  }
  const next = q.length ? Math.min(...q.map((x) => x.startsAt)) : 0;
  const oldest = q.length ? Math.min(...q.map((x) => x.since)) : 0;
  const wait = now - oldest;
  const last = m.lastFinished;
  // With every bay busy, a start "now" really means "whenever one finishes".
  const starts = next - now < 45e3 ? (free > 0 ? "next up" : "starts when a bay frees up") : `starts in ~${approx(next - now)}`;
  return (
    <div className={grid}>
      {busy}
      <StatCard compact={compact} title={q.length === 1 ? "Job waiting" : "Jobs waiting"} value={q.length} note={q.length ? starts : "the queue is empty"} />
      <StatCard compact={compact} title="Longest wait" value={q.length ? (wait >= 60e3 ? approx(wait) : dur(wait)) : "—"}
        note={q.length ? `${q[0].job.repo} · ${q[0].job.name}` : "nothing is waiting"} />
      {last ? (
        <StatCard compact={compact} title={`Last finished · ${ago(Date.parse(last.completedAt!), now)}`} value={label(last.kind)}
          tone={last.kind === "success" ? "text-pass-ink" : last.kind === "failure" ? "text-fail-ink" : undefined}
          note={<>{last.repo} · <ExtLink href={last.url}>{last.name}</ExtLink></>} />
      ) : (
        <StatCard compact={compact} title="Last finished" value="—" note="no finished jobs yet" />
      )}
    </div>
  );
}
