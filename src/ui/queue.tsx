// The queue: waiting jobs grouped by the push that queued them, oldest first.

import { cn } from "@/lib/utils";
import { approx } from "../format.js";
import { ExtLink } from "./bits";
import type { Model, QueueItem } from "./types";

function QueueList({ q, allBusy, now }: { q: QueueItem[]; allBusy: boolean; now: number }) {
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
        return (
          <li key={j.runId} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 border-b px-5 py-3.5">
            <span className={cn("grid size-[22px] place-items-center rounded-full border text-[11px] text-muted-foreground tabular-nums", i === 0 && "border-run/60 text-run-ink")}>{i + 1}</span>
            <div className="min-w-0">
              <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
                <span className="text-sm font-semibold">{j.repo}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{j.branch}</span>
                {/* Only the push at the head of the queue turns red; a column of red says nothing. */}
                <span className={cn("ml-auto shrink-0 pl-2 text-xs text-muted-foreground tabular-nums", i === 0 && waited > 3600e3 && "text-fail-ink")}>waiting {approx(waited)}</span>
              </div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground" title={j.event.replace("_", " ")}>{j.title}</div>
              <ul className="mt-2 grid gap-1 border-t border-dashed pt-2">
                {items.map(({ job, startsAt }) => {
                  const d = startsAt - now;
                  return (
                    <li key={job.id} className="flex justify-between gap-3 text-xs whitespace-nowrap">
                      <ExtLink href={job.url} className="min-w-0 truncate">{job.name}</ExtLink>
                      <span className="shrink-0 text-muted-foreground">{d < 45e3 ? (allBusy ? "when a bay frees up" : "next up") : `starts in ~${approx(d)}`}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const Empty = ({ title, note }: { title: string; note: string }) => (
  <div className="grid gap-1 px-5 py-7"><b className="text-sm font-semibold">{title}</b><span className="text-sm text-muted-foreground">{note}</span></div>
);

export function queueSummary(m: Model) {
  if (!m.queueCount) return "";
  const pushes = new Set(m.targets.flatMap((T) => T.queue.map((x) => x.job.runId))).size;
  return `${m.queueCount} job${m.queueCount === 1 ? "" : "s"} from ${pushes} push${pushes === 1 ? "" : "es"}`;
}

export function Queue({ m, now }: { m: Model; now: number }) {
  if (m.loading) return <Empty title="Loading the queue…" note="Waiting for GitHub's first answer." />;
  if (!m.queueCount) return <Empty title="Nothing waiting" note="New jobs start as soon as a bay is free." />;
  return (
    <div className="border-t">
      {m.targets.filter((T) => T.queue.length).map((T) => (
        <div key={T.id}>
          {m.multi && <div className="flex justify-between border-b bg-muted/50 px-5 py-2 text-xs font-semibold text-muted-foreground"><span>{T.name}</span><span className="font-normal">{T.queue.length}</span></div>}
          <QueueList q={T.queue} allBusy={T.runningCount >= T.slots} now={now} />
        </div>
      ))}
    </div>
  );
}
