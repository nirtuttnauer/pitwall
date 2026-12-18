// Activity: the window's numbers and one timeline lane per bay, with the queue drawn ahead of now.

import { useRef } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { approx, dur, hourLabel, pct, timeLabel } from "../format.js";
import { runMs, stepInfo, waitMs } from "../model.js";
import { KIND_FILL, label, moveInLane, useLanes } from "./bits";
import { startsIn } from "./changes";
import { openExternal, openLog, openPullRequest } from "./store";
import type { JobSpan, Model, WindowKey } from "./types";

export const WINDOWS: Record<WindowKey, number> = { "6h": 6 * 3600e3, "24h": 24 * 3600e3 };

/** One fact in the window's summary line: the value in ink, its name muted beside it. */
function Fact({ value, name, tone }: { value: React.ReactNode; name: React.ReactNode; tone?: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
      <b className={cn("font-semibold text-foreground tabular-nums", tone)}>{value}</b>
      <span>{name}</span>
    </span>
  );
}

/**
 * The window in one line above the bays: what ran, how it went, how long jobs waited and ran,
 * and how busy the bays were. Insights owns the trends, so Now keeps these to a single quiet line
 * and gives the room to the timeline.
 */
export function Stats({ m, className }: { m: Model; className?: string }) {
  const line = cn(
    "flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b pb-4 text-xs text-muted-foreground",
    className,
  );
  if (m.loading)
    return (
      <div className={line}>
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-4 w-20" />
        ))}
      </div>
    );
  const x = m.metrics;
  const holding = m.targets.some((T) => T.lanes.some((l) => l.some((s) => s.starting)));
  return (
    <div className={line}>
      <Fact value={x.jobs} name={x.jobs === 1 ? "job" : "jobs"} />
      {x.failed > 0 ? (
        <Fact value={x.failed} name="failed" tone="text-fail-ink" />
      ) : (
        x.finished > 0 && <span>none failed</span>
      )}
      {x.cancelled > 0 && (
        <span title={x.neverStarted ? `${x.neverStarted} of them were cancelled before a runner took them` : undefined}>
          <Fact value={x.cancelled} name="cancelled" />
        </span>
      )}
      {!x.finished && !x.cancelled && x.waiting > 0 && <Fact value={x.waiting} name="waiting" />}
      {x.finished > 0 && <Fact value={pct(x.passRate)} name="passed" tone="text-pass-ink" />}
      {x.started > 0 ? (
        <span title={`slowest 10%: ${dur(x.waitP90)}`}>
          <Fact value={dur(x.waitP50)} name="typical wait" />
        </span>
      ) : (
        x.jobs > 0 && <span>no job got a runner</span>
      )}
      {x.finished > 0 && <Fact value={dur(x.runP50)} name="typical run" />}
      <span className="ml-auto" title={holding ? "includes idle runners" : undefined}>
        <Fact value={pct(x.busy)} name="of bay time used" tone="text-run-ink" />
      </span>
      {!x.jobs && <span>none in this window</span>}
    </div>
  );
}

function SpanTip({ s, now }: { s: JobSpan; now: number }) {
  const j = s.job;
  const failed = stepInfo(j)?.failed;
  return (
    <div className="grid min-w-44 gap-1 py-0.5">
      <div className="flex justify-between gap-4">
        <b>{label(j.kind)}</b>
        <span className="opacity-70">{timeLabel(s.start)}</span>
      </div>
      <div className="font-medium">
        {j.repo} · {j.name}
      </div>
      <div className="font-mono opacity-70">{j.branch}</div>
      {j.author && j.author.kind !== "human" && (
        <div className="opacity-80">
          {j.author.kind === "agent" ? "AI agent" : "Bot"}: {j.author.name}
        </div>
      )}
      {failed && <div>Failed at {failed}</div>}
      <div className="flex justify-between gap-4 tabular-nums opacity-80">
        <span>waited {dur(waitMs(j))}</span>
        <span>ran {j.completedAt ? dur(runMs(j)) : `${dur(now - s.start)} so far`}</span>
      </div>
    </div>
  );
}

/** How far past "now" the timeline looks when jobs are waiting. */
const AHEAD = 2 * 3600e3;

/**
 * One lane per bay. Left of "now": the jobs that ran, positioned by start and end. Right of
 * it, when jobs are waiting: each one outlined on the bay expected to take it, at its
 * estimated start. So the queue is visible without opening it.
 */
export function Timeline({ m, now, interactive = true }: { m: Model; now: number; interactive?: boolean }) {
  // Unreachable targets keep their last known lanes (drawn as they were), so the history doesn't vanish.
  const live = m.targets.filter((T) => T.ok || T.lastOkAt);
  const ahead = !m.loading && live.some((T) => T.queue.length) ? AHEAD : 0;
  const to = now + ahead;
  const W = to - m.from;
  const at = (ms: number) => ((Math.min(Math.max(ms, m.from), to) - m.from) / W) * 100;
  const step = W > 12 * 3600e3 ? 3 * 3600e3 : 3600e3;
  const hours: number[] = [];
  for (let h = Math.ceil(m.from / step) * step; h < to; h += step) hours.push(h);
  const empty = !m.loading && !live.some((T) => T.lanes.some((l) => l.length) || T.queue.length);
  const lane = "grid grid-cols-[3rem_minmax(0,1fr)] items-center";
  const nowAt = at(now);

  const lanes = useRef<HTMLDivElement>(null);
  useLanes(lanes, m.targets);

  return (
    <div ref={lanes} className="relative grid gap-1.5">
      {live.map((T) => (
        <div key={T.id} className="grid gap-1.5">
          {m.multi && <div className="pl-12 text-xs font-medium text-muted-foreground">{T.name}</div>}
          {T.lanes.map((spans, li) => (
            <div key={li} className={lane}>
              <span className="text-xs text-muted-foreground">Bay {li + 1}</span>
              {m.loading ? (
                <Skeleton className="h-6 rounded-md" />
              ) : (
                <div
                  data-lane
                  role="toolbar"
                  aria-label={`${m.multi ? `${T.name}, ` : ""}bay ${li + 1}. Use the arrow keys to move between jobs.`}
                  onKeyDown={moveInLane}
                  className="relative h-6 rounded-md bg-muted"
                >
                  {hours.map((h) => (
                    <span key={h} className="absolute inset-y-0 w-px bg-border" style={{ left: `${at(h)}%` }} />
                  ))}
                  {ahead > 0 && (
                    <span
                      className="absolute inset-y-0 right-0 rounded-r-md bg-background/60"
                      style={{ left: `${nowAt}%` }}
                    />
                  )}
                  {spans.map((s) => {
                    const left = at(s.start),
                      width = Math.max(at(Math.min(s.end, now)) - left, 0.25);
                    if (s.starting) {
                      // A runner holding the bay with no job: striped, amber once it's plainly stuck.
                      const hold = cn(
                        "absolute inset-y-1 min-w-[3px] rounded-[3px] border border-dashed bg-[repeating-linear-gradient(135deg,transparent_0_4px,currentColor_4px_5px)]",
                        s.stuck ? "border-run/70 text-run/50" : "border-idle/70 text-idle/40",
                        s.muted && "opacity-30",
                      );
                      const what = `${s.repo ?? "Runner"}: ${s.stuck ? "runner has had no job" : "runner starting"} for ${approx(now - s.start)}`;
                      if (!interactive)
                        return (
                          <span
                            key={s.pod?.name ?? s.start}
                            className={hold}
                            style={{ left: `${left}%`, width: `${width}%` }}
                          />
                        );
                      return (
                        <Tooltip key={s.pod?.name ?? s.start}>
                          <TooltipTrigger asChild>
                            <span
                              role="img"
                              aria-label={what}
                              className={hold}
                              style={{ left: `${left}%`, width: `${width}%` }}
                            />
                          </TooltipTrigger>
                          <TooltipContent>
                            <div className="grid gap-1 py-0.5">
                              <div className="flex justify-between gap-4">
                                <b>{s.stuck ? "No job yet" : "Starting runner"}</b>
                                <span className="opacity-70">{timeLabel(s.start)}</span>
                              </div>
                              <div className="font-medium">{s.repo}</div>
                              {s.pod && <div className="font-mono opacity-70">{s.pod.name}</div>}
                              <div className="opacity-80">holding this bay for {approx(now - s.start)}</div>
                            </div>
                          </TooltipContent>
                        </Tooltip>
                      );
                    }
                    const bar = cn(
                      "absolute inset-y-1 min-w-[3px] rounded-[3px] ring-1 ring-muted",
                      KIND_FILL[s.job.kind],
                      s.job.kind === "running" && "animate-pulse",
                      // Someone else's job under the author filter: still there, so the bay's time adds up.
                      s.muted && "opacity-20 saturate-50",
                    );
                    if (!interactive)
                      return <span key={s.job.id} className={bar} style={{ left: `${left}%`, width: `${width}%` }} />;
                    // A finished or running job that got a runner opens its log here; anything else goes to GitHub.
                    const hasLog =
                      !!s.job.startedAt && (!!s.job.completedAt || (s.job.kind === "running" && !!s.job.runner));
                    return (
                      <Tooltip key={s.job.id}>
                        <TooltipTrigger asChild>
                          {/* biome-ignore lint/a11y/useAnchorContent: the bar is the content; aria-label names it */}
                          <a
                            href={s.job.url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => {
                              if (hasLog) {
                                e.preventDefault();
                                openLog(s.job);
                              } else openExternal(e, s.job.url);
                            }}
                            aria-label={`${s.job.repo}, ${s.job.name}: ${label(s.job.kind)}, started ${timeLabel(s.start)}`}
                            className={cn(
                              bar,
                              "transition-transform hover:z-10 hover:scale-y-125 focus-visible:z-10 focus-visible:scale-y-125",
                            )}
                            style={{ left: `${left}%`, width: `${width}%` }}
                          />
                        </TooltipTrigger>
                        <TooltipContent>
                          <SpanTip s={s} now={now} />
                        </TooltipContent>
                      </Tooltip>
                    );
                  })}
                  {ahead > 0 &&
                    T.queue
                      .filter((q) => q.lane === li && q.startsAt < to)
                      .map((q) => {
                        const left = at(Math.max(q.startsAt, now)),
                          width = Math.max(at(q.startsAt + q.runMs) - left, 0.6);
                        const bar =
                          "absolute inset-y-1 min-w-[4px] rounded-[3px] border border-dashed border-idle bg-card/70";
                        if (!interactive)
                          return (
                            <span key={q.job.id} className={bar} style={{ left: `${left}%`, width: `${width}%` }} />
                          );
                        return (
                          <Tooltip key={q.job.id}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                aria-label={`${q.job.repo}, ${q.job.name}: waiting, ${startsIn(q, now, T.runningCount >= T.slots)}`}
                                onClick={() => openPullRequest(q.job)}
                                className={cn(
                                  bar,
                                  "cursor-pointer transition-transform hover:z-10 hover:scale-y-125 hover:border-solid focus-visible:z-10 focus-visible:scale-y-125",
                                )}
                                style={{ left: `${left}%`, width: `${width}%` }}
                              />
                            </TooltipTrigger>
                            <TooltipContent>
                              <div className="grid gap-1 py-0.5">
                                <div className="flex justify-between gap-4">
                                  <b>Waiting</b>
                                  <span className="opacity-70">{startsIn(q, now, T.runningCount >= T.slots)}</span>
                                </div>
                                <div className="font-medium">
                                  {q.job.repo} · {q.job.name}
                                </div>
                                <div className="font-mono opacity-70">{q.job.branch}</div>
                                <div className="opacity-80">typically runs {dur(q.runMs)}</div>
                              </div>
                            </TooltipContent>
                          </Tooltip>
                        );
                      })}
                  {ahead > 0 && (
                    <span className="absolute -inset-y-0.5 w-px bg-foreground/50" style={{ left: `${nowAt}%` }} />
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      <div className={lane}>
        <span />
        <div className="relative h-4 font-mono text-[11px] text-muted-foreground">
          {!m.loading &&
            hours
              .filter((h) => Math.abs(at(h) - nowAt) > 6 && at(h) < 92 /* keep clear of the "now" and end labels */)
              .map((h, i) => (
                // On a narrow card every other hour is left out, so the labels never run into each other.
                <span
                  key={h}
                  className={cn("absolute -translate-x-1/2", i % 2 === 1 && "hidden @xl/main:inline")}
                  style={{ left: `${at(h)}%` }}
                >
                  {hourLabel(h)}
                </span>
              ))}
          {m.loading ? (
            <span className="absolute right-0 text-foreground/70">loading GitHub history…</span>
          ) : ahead > 0 ? (
            <>
              <span className="absolute -translate-x-1/2 font-medium text-foreground/80" style={{ left: `${nowAt}%` }}>
                now
              </span>
              <span className="absolute right-0">+2h</span>
            </>
          ) : (
            <span className="absolute right-0 text-foreground/70">now</span>
          )}
        </div>
      </div>
      {!m.loading && !live.length && (
        <div className={lane}>
          <span />
          <div className="grid h-6 place-items-center rounded-md bg-muted text-xs text-muted-foreground">
            {m.targets.length ? "No runner has answered yet." : "No runner targets."}
          </div>
        </div>
      )}
      {empty && live.length > 0 && (
        <div className="pointer-events-none absolute inset-0 bottom-5 left-12 grid place-items-center text-sm text-muted-foreground">
          No jobs ran in this window.
        </div>
      )}
    </div>
  );
}
