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
 * opens to its jobs; the push at the head of the queue starts open.
 */
function QueueList({ q, allBusy, now }: { q: QueueItem[]; allBusy: boolean; now: number }) {
  const { queuePushes } = useStore();
  const groups: QueueItem[][] = [];
  for (const item of q) {
    const last = groups.at(-1);
    if (last && last[0].job.runId === item.job.runId) last.push(item);
    else groups.push([item]);
  }
  return (
    <ol>
      {groups.map((items, i) => {
        const j = items[0].job;
        const waited = now - items[0].since;
        const first = items.reduce((a, b) => (b.startsAt < a.startsAt ? b : a));
        const open = queuePushes[j.runId] ?? i === 0;
        const toggle = () => setQueuePush(j.runId, !open);
        return (
          <li key={j.runId} className="group/push border-b">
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
              className="grid cursor-pointer grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 px-5 py-2.5 transition-colors hover:bg-muted/50"
            >
              <span
                className={cn(
                  "mt-px grid size-[22px] place-items-center rounded-full border text-[11px] text-muted-foreground tabular-nums",
                  i === 0 && "border-run/60 text-run-ink",
                )}
              >
                {i + 1}
              </span>
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                  <span className="text-sm font-semibold">{j.repo}</span>
                  <ChangeChip job={j} className="-mx-1" />
                  <AuthorChip job={j} compact />
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {items.length} job{items.length === 1 ? "" : "s"}
                  </span>
                  <span className="ml-auto shrink-0 pl-2 text-xs text-foreground/80 tabular-nums">
                    {startsIn(first, now, allBusy, true)}
                  </span>
                  <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground turn", open && "rotate-90")} />
                </div>
                {/* Cancel lies over the end of the line on hover, so it takes no room the rest of the time. */}
                <div className="relative mt-0.5 flex items-baseline gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate" title={j.event.replace("_", " ")}>
                    {j.title}
                  </span>
                  {/* Only the push at the head of the queue turns red; a column of red says nothing. */}
                  <span className={cn("shrink-0 tabular-nums", i === 0 && waited > 3600e3 && "text-fail-ink")}>
                    waiting {approx(waited)}
                  </span>
                  <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center bg-background pl-2 opacity-0 transition-opacity group-focus-within/push:pointer-events-auto group-focus-within/push:opacity-100 group-hover/push:pointer-events-auto group-hover/push:opacity-100 has-[[data-armed]]:pointer-events-auto has-[[data-armed]]:opacity-100">
                    <ActionButton action="cancelRun" job={j} />
                  </span>
                </div>
              </div>
            </div>
            {open && (
              <ul className="reveal mx-5 mb-3 ml-14 grid gap-1 border-t border-dashed pt-2">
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
    <div className="mx-4 mb-3 grid gap-2.5 rounded-lg border border-run/40 bg-run/10 px-3.5 py-3 text-xs">
      <div className="flex items-start justify-between gap-3">
        <p>
          <b className="font-semibold">
            {jobs} job{jobs === 1 ? " is" : "s are"} for outdated commits.
          </b>{" "}
          <span className="text-muted-foreground">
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
  return (
    <>
      <Sweeper m={m} />
      <div className="border-t">
        {m.targets
          .filter((T) => T.queue.length)
          .map((T) => (
            <div key={T.id}>
              {m.multi && (
                <div className="flex justify-between border-b bg-muted/50 px-5 py-2 text-xs font-semibold text-muted-foreground">
                  <span>{T.name}</span>
                  <span className="font-normal">{T.queue.length}</span>
                </div>
              )}
              <QueueList q={T.queue} allBusy={T.runningCount >= T.slots} now={now} />
            </div>
          ))}
      </div>
    </>
  );
}
