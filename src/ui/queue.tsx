// The queue: waiting jobs grouped by the push that queued them, oldest first, one row per push.

import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { approx } from "../format.js";
import { AuthorChip } from "./authors";
import { ActionButton, ChangeChip, ExtLink } from "./bits";
import { startsIn } from "./changes";
import { setQueuePush, sweep, useStore } from "./store";
import type { Model, QueueItem } from "./types";

/**
 * One row per push: who it is, how many jobs, and when its first job should start. A row
 * opens to its jobs; the push at the head of the queue starts open when it has more than one.
 */
function QueueList({ q, allBusy, now }: { q: QueueItem[]; allBusy: boolean; now: number }) {
  const { queuePushes } = useStore();
  // Grouped by push, not by neighbours: another push's job can sort between two of the same run.
  const byRun = new Map<QueueItem["job"]["runId"], QueueItem[]>();
  for (const item of q) {
    const id = item.job.runId;
    const group = byRun.get(id);
    if (group) group.push(item);
    else byRun.set(id, [item]);
  }
  const groups = [...byRun.values()];
  return (
    <ol className="grid gap-1">
      {groups.map((items, i) => {
        const j = items[0].job;
        const waited = now - items[0].since;
        const first = items.reduce((a, b) => (b.startsAt < a.startsAt ? b : a));
        const open = queuePushes[j.runId] ?? (i === 0 && items.length > 1);
        const toggle = () => setQueuePush(j.runId, !open);
        return (
          <li
            key={j.runId}
            className={cn(
              "group/push rounded-[10px] border border-transparent",
              i === 0 && "border-border bg-card shadow-lift",
            )}
          >
            {/* biome-ignore lint/a11y/useSemanticElements: the row holds buttons of its own, which a real button cannot contain */}
            <div
              role="button"
              tabIndex={0}
              aria-expanded={open}
              onClick={toggle}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  toggle();
                }
              }}
              className="grid cursor-pointer grid-cols-[22px_minmax(0,1fr)_auto] gap-x-3 rounded-[10px] px-2.5 py-3 transition-colors hover:bg-accent/60"
            >
              <span
                className={cn(
                  "grid size-[22px] place-items-center rounded-[7px] bg-well font-mono text-[11.5px] font-semibold text-muted-foreground",
                  i === 0 && "bg-run/12 text-run-ink",
                )}
              >
                {i + 1}
              </span>
              {/* The title gets the whole width. Under it: where it comes from and how long it has waited, then what runs and when it starts. */}
              <div className="grid min-w-0 gap-[3px]">
                <span
                  className="truncate text-[13.5px] font-semibold tracking-[-0.01em]"
                  title={j.event.replace("_", " ")}
                >
                  {j.title}
                </span>
                <span className="flex min-w-0 items-center gap-3 font-mono text-[11px] text-muted-foreground">
                  <span className="flex min-w-0 items-center overflow-hidden">
                    <span className="shrink-0">{j.repo}</span>
                    <span className="px-1">·</span>
                    <ChangeChip job={j} className="-mx-1 min-w-0 text-[11px]" />
                  </span>
                  {/* Only the push at the head of the queue turns red; a column of red says nothing. */}
                  <span
                    className={cn(
                      "ml-auto shrink-0 font-mono text-[10.5px] whitespace-nowrap text-muted-foreground group-focus-within/push:hidden group-hover/push:hidden group-has-[[data-armed]]/push:hidden",
                      i === 0 && waited > 3600e3 && "text-fail-ink",
                    )}
                  >
                    waited {approx(waited)}
                  </span>
                  {/* Cancel takes the wait's place on hover, so it takes no room the rest of the time. */}
                  <span className="-my-1 ml-auto hidden shrink-0 group-focus-within/push:flex group-hover/push:flex group-has-[[data-armed]]/push:flex">
                    <ActionButton action="cancelRun" job={j} className="font-sans" />
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-dim">
                  <span className="truncate">{items.length === 1 ? items[0].job.name : `${items.length} jobs`}</span>
                  <AuthorChip job={j} compact />
                  <span
                    className={cn(
                      "ml-auto shrink-0 font-mono text-[12px] font-medium whitespace-nowrap",
                      i === 0 ? "text-run-ink" : "text-dim",
                    )}
                  >
                    {startsIn(first, now, allBusy)}
                  </span>
                </span>
              </div>
              <ChevronRight
                className={cn("mt-[3px] size-3.5 shrink-0 text-muted-foreground turn", open && "rotate-90")}
              />
            </div>
            {open && (
              <ul className="reveal mx-2.5 mb-3 ml-[46px] grid gap-1 border-t border-dashed pt-2">
                {items.map((item) => (
                  <li key={item.job.id} className="flex justify-between gap-3 text-xs whitespace-nowrap">
                    <ExtLink href={item.job.url} className="min-w-0 truncate">
                      {item.job.name}
                    </ExtLink>
                    {/* Stalled says it once, on the push; repeating it per job is noise. */}
                    {!item.stalled && (
                      <span className="shrink-0 text-muted-foreground tabular-nums">
                        {startsIn(item, now, allBusy, true)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * When each waiting push should start, as bars on a clock that runs from now: the quiet part is
 * the wait, the solid part the run that follows. The push at the head of the queue is amber.
 */
function QueueTimeline({ q, now }: { q: QueueItem[]; now: number }) {
  const heads: QueueItem[] = [];
  for (const item of q) {
    const at = heads.findIndex((h) => h.job.runId === item.job.runId);
    if (at < 0) heads.push(item);
    else if (item.startsAt < heads[at].startsAt) heads[at] = item;
  }
  const rows = heads.slice(0, 6);
  if (!rows.length || rows.every((x) => x.stalled)) return null;
  const end = Math.max(...rows.map((x) => Math.max(0, x.startsAt - now) + Math.max(0, x.runMs)));
  const step = [5, 10, 15, 30, 60, 120].find((m) => m * 3 * 60e3 >= end) ?? 240;
  const span = step * 3 * 60e3;
  const pct = (ms: number) => `${Math.min(100, (Math.max(0, ms) / span) * 100).toFixed(2)}%`;
  const label = (m: number) => (m >= 60 ? `+${m / 60}h` : `+${m}m`);
  return (
    <div className="grid gap-2" role="img" aria-label="When each waiting push should start, from now">
      <div className="relative overflow-hidden rounded-[10px] border bg-well py-[9px]">
        {[1, 2].map((k) => (
          <i
            key={k}
            aria-hidden="true"
            className="absolute inset-y-0 w-px bg-border"
            style={{ left: `${k * 33.33}%` }}
          />
        ))}
        <div className="relative grid gap-2 px-1.5">
          {rows.map((x, k) => {
            const wait = x.startsAt - now;
            return (
              <div key={x.job.runId} className="relative h-2.5">
                <i
                  className={cn("absolute inset-y-0 left-0 rounded-[3px]", k === 0 ? "bg-run/15" : "bg-todo")}
                  style={{ width: pct(wait) }}
                />
                <i
                  className={cn("absolute inset-y-0 rounded-[3px]", k === 0 ? "bg-run" : "bg-muted-foreground/70")}
                  style={{ left: pct(wait), width: `max(4px, ${pct(x.runMs)})` }}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex justify-between font-mono text-[10.5px] text-muted-foreground">
        <span>now</span>
        <span>{label(step)}</span>
        <span>{label(step * 2)}</span>
        <span>{label(step * 3)}</span>
      </div>
    </div>
  );
}

const Empty = ({ title, note }: { title: string; note: string }) => (
  <div className="grid gap-1 px-5 py-7">
    <b className="text-sm font-semibold">{title}</b>
    <span className="text-sm text-muted-foreground">{note}</span>
  </div>
);

export function queueSummary(m: Model) {
  if (!m.queueCount) return "";
  const pushes = new Set(m.targets.flatMap((T) => T.queue.map((x) => x.job.runId))).size;
  return `${m.queueCount} job${m.queueCount === 1 ? "" : "s"} from ${pushes} push${pushes === 1 ? "" : "es"}`;
}

/** Outdated runs: what they cost, and one confirmed action to cancel them all. */
function Sweeper({ m }: { m: Model }) {
  const { sweeping } = useStore();
  const [confirming, setConfirming] = useState(false);
  const { runs, jobs, freesMs } = m.stale;
  if (!runs.length) return null;
  return (
    <div className="grid gap-2.5 rounded-[10px] border border-run/30 bg-run/[0.07] px-3 py-[11px] text-xs leading-[1.4]">
      <div className="flex items-start justify-between gap-3">
        <p>
          <b className="font-semibold">
            {jobs} job{jobs === 1 ? " is" : "s are"} for outdated commits.
          </b>{" "}
          <span className="text-dim">
            Newer pushes replaced them{freesMs > 0 ? `; cancelling frees about ${approx(freesMs)} of bay time` : ""}.
          </span>
        </p>
        {!confirming && (
          <Button
            size="xs"
            variant="outline"
            className="shrink-0"
            disabled={sweeping}
            onClick={() => setConfirming(true)}
          >
            {sweeping ? "Cancelling…" : "Cancel outdated"}
          </Button>
        )}
      </div>
      {confirming && (
        <>
          <ul className="grid gap-1 border-t border-run/30 pt-2.5">
            {runs.map((r) => (
              <li key={r.runId} className="flex justify-between gap-3 whitespace-nowrap">
                <span className="min-w-0 truncate">
                  <b className="font-medium">{r.repo}</b>{" "}
                  {r.pr ? `#${r.pr}` : <span className="font-mono">{r.branch}</span>} · {r.title}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {r.queued.length + r.running.length} job{r.queued.length + r.running.length === 1 ? "" : "s"}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="outline" onClick={() => setConfirming(false)}>
              Keep them
            </Button>
            <Button
              size="xs"
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                sweep(runs);
              }}
            >
              Cancel {runs.length} run{runs.length === 1 ? "" : "s"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function Queue({ m, now }: { m: Model; now: number }) {
  if (m.loading) return <Empty title="Loading the queue…" note="Waiting for GitHub's first answer." />;
  if (!m.queueCount && !m.stale.runs.length)
    return <Empty title="Nothing waiting" note="New jobs start as soon as a bay is free." />;
  const lists = m.targets.filter((T) => T.queue.length);
  // One target reads timeline, warning, list; with several, the warning covers them all and comes first.
  return (
    <div className="grid gap-[18px] p-4">
      {m.multi && <Sweeper m={m} />}
      {lists.map((T) => (
        <div key={T.id} className="grid gap-[18px]">
          {m.multi && (
            <div className="-mb-2 flex justify-between px-1 text-muted-foreground">
              <span className="cap">{T.name}</span>
              <span className="font-mono text-[11px]">{T.queue.length}</span>
            </div>
          )}
          <QueueTimeline q={T.queue} now={now} />
          {!m.multi && <Sweeper m={m} />}
          <QueueList q={T.queue} allBusy={T.runningCount >= T.slots} now={now} />
        </div>
      ))}
      {!lists.length && !m.multi && <Sweeper m={m} />}
      <p className="px-1 text-[11.5px] leading-normal text-muted-foreground">
        Start times are estimates from how long the jobs ahead usually take.
      </p>
    </div>
  );
}
