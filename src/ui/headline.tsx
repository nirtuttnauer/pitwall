// The Now screen's status line, and the stat card the Insights headline is made of.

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

/**
 * The headline: what is running, what is waiting, and how the last job went, as one line
 * of text so the bay cards lead the screen.
 */
export function StatusLine({ m, now }: { m: Model; now: number }) {
  if (!m.targets.length) return null;
  const q = m.targets.flatMap((T) => T.queue);
  const free = m.totalSlots - m.runningCount;
  const next = q.length ? q.reduce((a, b) => (b.startsAt < a.startsAt ? b : a)) : null;
  const wait = q.length ? now - Math.min(...q.map((x) => x.since)) : 0;
  const last = m.lastFinished;
  const n = "font-semibold text-foreground tabular-nums";
  // Each part carries its divider on the left, and the row is shifted so the first divider of
  // every line falls outside: however the parts wrap, no divider is left dangling.
  const part = "border-l pl-3 ml-3";
  const nextText = next ? startsIn(next, now, free <= 0) : "";
  return (
    <div className="overflow-hidden">
      <p className="-ml-[25px] flex flex-wrap items-baseline gap-y-1 text-[15px] text-muted-foreground">
        <span className={part}><b className={n}>{m.runningCount} of {m.totalSlots}</b> bays busy</span>
        {m.loading ? <span className={part}><Skeleton className="inline-block h-4 w-56 align-middle" /></span> : (
          <>
            <span className={part}>
              {q.length
                ? <><b className={n}>{q.length}</b> waiting, oldest <b className={n}>{wait >= 60e3 ? approx(wait) : dur(wait)}</b>{nextText !== "next up" && <>, next {nextText}</>}</>
                : "nothing waiting"}
            </span>
            {last && (
              <span className={cn(part, "min-w-0 truncate")}>last: <b className={cn("font-semibold", last.kind === "success" ? "text-pass-ink" : last.kind === "failure" ? "text-fail-ink" : "text-foreground")}>{label(last.kind)}</b>{" "}
                {last.repo} · <ExtLink href={last.url}>{last.name}</ExtLink>, {ago(Date.parse(last.completedAt!), now)}</span>
            )}
          </>
        )}
      </p>
    </div>
  );
}
