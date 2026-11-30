// Activity: the window's numbers and one timeline lane per bay.

import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { dur, hourLabel, pct, timeLabel } from "../format.js";
import { runMs, stepInfo, waitMs } from "../model.js";
import { KIND_FILL, label } from "./bits";
import { openExternal } from "./store";
import type { Model, Span, WindowKey } from "./types";

export const WINDOWS: Record<WindowKey, number> = { "6h": 6 * 3600e3, "24h": 24 * 3600e3 };

function Stat({ value, name, note, fill, tone }: { value: string | number; name: string; note?: React.ReactNode; fill?: number; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xl font-semibold tracking-tight whitespace-nowrap tabular-nums">{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground">{name}</div>
      {fill !== undefined && <Progress value={Math.round(Math.min(1, Math.max(0, fill || 0)) * 100)} className={cn("mt-2 h-1 max-w-28", tone)} />}
      {note && <div className="mt-0.5 text-xs text-muted-foreground">{note}</div>}
    </div>
  );
}

export function Stats({ m, className }: { m: Model; className?: string }) {
  const grid = cn("grid grid-cols-3 gap-x-6 gap-y-4", className);
  if (m.loading) return <div className={grid}>{Array.from({ length: 5 }, (_, i) => <div key={i}><Skeleton className="h-6 w-16" /><Skeleton className="mt-2 h-3 w-20" /></div>)}</div>;
  const x = m.metrics;
  return (
    <div className={grid}>
      <Stat value={x.jobs} name="jobs" note={x.failed ? <span className="text-fail-ink">{x.failed} failed</span> : "none failed"} />
      <Stat value={pct(x.passRate)} name="passed" fill={Number.isFinite(x.passRate) ? x.passRate : 0} tone="[&>div]:bg-pass" />
      <Stat value={dur(x.waitP50)} name="typical wait" note={`slowest 10%: ${dur(x.waitP90)}`} />
      <Stat value={dur(x.runP50)} name="typical run" />
      <Stat value={pct(x.busy)} name="of bay time used" fill={x.busy} tone="[&>div]:bg-run" />
    </div>
  );
}

function SpanTip({ s, now }: { s: Span; now: number }) {
  const j = s.job;
  const failed = stepInfo(j)?.failed;
  return (
    <div className="grid min-w-44 gap-1 py-0.5">
      <div className="flex justify-between gap-4"><b>{label(j.kind)}</b><span className="opacity-70">{timeLabel(s.start)}</span></div>
      <div className="font-medium">{j.repo} · {j.name}</div>
      <div className="font-mono opacity-70">{j.branch}</div>
      {failed && <div>Failed at {failed}</div>}
      <div className="flex justify-between gap-4 tabular-nums opacity-80">
        <span>waited {dur(waitMs(j))}</span>
        <span>ran {j.completedAt ? dur(runMs(j)) : `${dur(now - s.start)} so far`}</span>
      </div>
    </div>
  );
}

/** One lane per bay; bars are jobs, positioned by start and end within the window. */
export function Timeline({ m, now, interactive = true }: { m: Model; now: number; interactive?: boolean }) {
  const W = now - m.from;
  const at = (ms: number) => ((Math.max(ms, m.from) - m.from) / W) * 100;
  const step = W > 12 * 3600e3 ? 3 * 3600e3 : 3600e3;
  const hours: number[] = [];
  for (let h = Math.ceil(m.from / step) * step; h < now; h += step) hours.push(h);
  const live = m.targets.filter((T) => T.ok);
  const empty = !m.loading && !live.some((T) => T.lanes.some((l) => l.length));
  const lane = "grid grid-cols-[3rem_minmax(0,1fr)] items-center";

  return (
    <div className="relative grid gap-1.5">
      {live.map((T) => (
        <div key={T.id} className="grid gap-1.5">
          {m.multi && <div className="pl-12 text-xs font-medium text-muted-foreground">{T.name}</div>}
          {T.lanes.map((spans, li) => (
            <div key={li} className={lane}>
              <span className="text-xs text-muted-foreground">Bay {li + 1}</span>
              {m.loading ? <Skeleton className="h-6 rounded-md" /> : (
                <div className="relative h-6 rounded-md bg-muted">
                  {hours.map((h) => <span key={h} className="absolute inset-y-0 w-px bg-border" style={{ left: `${at(h)}%` }} />)}
                  {spans.map((s) => {
                    const left = at(s.start), width = Math.max(at(s.end) - left, 0.25);
                    const bar = cn("absolute inset-y-1 min-w-[3px] rounded-[3px] ring-1 ring-muted", KIND_FILL[s.job.kind], s.job.kind === "running" && "animate-pulse");
                    if (!interactive) return <span key={s.job.id} className={bar} style={{ left: `${left}%`, width: `${width}%` }} />;
                    return (
                      <Tooltip key={s.job.id}>
                        <TooltipTrigger asChild>
                          <a href={s.job.url} target="_blank" rel="noreferrer" onClick={(e) => openExternal(e, s.job.url)}
                            aria-label={`${s.job.repo}, ${s.job.name}: ${label(s.job.kind)}, started ${timeLabel(s.start)}`}
                            className={cn(bar, "transition-transform hover:z-10 hover:scale-y-125 focus-visible:z-10 focus-visible:scale-y-125")}
                            style={{ left: `${left}%`, width: `${width}%` }} />
                        </TooltipTrigger>
                        <TooltipContent><SpanTip s={s} now={now} /></TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      <div className={lane}>
        <span />
        <div className="relative h-4 font-mono text-[11px] text-muted-foreground">
          {!m.loading && hours.filter((h) => at(h) < 88 /* keep clear of the "now" label */).map((h) => <span key={h} className="absolute -translate-x-1/2" style={{ left: `${at(h)}%` }}>{hourLabel(h)}</span>)}
          <span className="absolute right-0 text-foreground/70">{m.loading ? "loading GitHub history…" : "now"}</span>
        </div>
      </div>
      {empty && <div className="pointer-events-none absolute inset-0 bottom-5 left-12 grid place-items-center text-sm text-muted-foreground">No jobs ran in this window.</div>}
    </div>
  );
}
