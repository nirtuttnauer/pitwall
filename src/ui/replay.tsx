// Replay: a past day played back like race footage. The bays fill and empty, the queue grows and
// drains, and the scrubber marks every failure. Drag the scrubber, or press play and watch.

import { ChevronDown, ChevronLeft, ChevronRight, Link2, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { clock, dur, hourLabel, timeLabel } from "../format.js";
import { KIND_FILL, Legend, Section } from "./bits";
import {
  advance,
  dayStart,
  firstMoment,
  frameAt,
  REPLAY_SPEEDS,
  type ReplayBay,
  type ReplayData,
  type ReplayJob,
  replayDay,
  replayDays,
  replayHash,
} from "./logic";
import { type State, saved, tauri } from "./store";
import { showError } from "./store/state";
import type { Model } from "./types";

const MIN = 60_000;

const dayName = (day: number, now: number) => {
  const today = dayStart(now);
  if (day === today) return "Today";
  if (day === dayStart(today - 1)) return "Yesterday";
  return new Date(day).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
};

// Spelled out in full so Tailwind sees every class.
const TONE = {
  run: { dot: "bg-run", bar: "bg-run", track: "bg-run/15", ink: "text-run-ink" },
  pass: { dot: "bg-pass", bar: "bg-pass", track: "bg-pass/15", ink: "text-pass-ink" },
  fail: { dot: "bg-fail", bar: "bg-fail", track: "bg-fail/15", ink: "text-fail-ink" },
  idle: { dot: "bg-idle", bar: "bg-idle", track: "bg-idle/15", ink: "text-muted-foreground" },
};

const WORD: Record<ReplayJob["kind"], string> = {
  success: "Passed",
  failure: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

/** One bay at the playhead: what is in it and how far along, or how the last job just went. */
function BayTile({ b, t }: { b: ReplayBay; t: number }) {
  const j = b.job;
  if (!j)
    return (
      <div className="grid h-[104px] content-between rounded-lg border border-dashed px-3.5 py-3 text-muted-foreground">
        <span className="flex items-center gap-2 text-[11px] font-semibold tracking-wider uppercase">
          <i aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-foreground/15" />
          Bay {b.lane + 1}
        </span>
        <span className="text-xs text-muted-foreground/70">Free</span>
      </div>
    );
  const running = b.state === "running";
  const tone = running ? "run" : j.kind === "success" ? "pass" : j.kind === "failure" ? "fail" : "idle";
  const c = TONE[tone];
  return (
    <div
      className={cn(
        "grid h-[104px] content-between gap-1 overflow-hidden rounded-lg border px-3.5 py-3 transition-colors duration-300",
        tone === "run" && "border-run/40 bg-run/5",
        tone === "pass" && "border-pass/40 bg-pass/10",
        tone === "fail" && "border-fail/50 bg-fail/10",
        tone === "idle" && "bg-muted/50",
      )}
    >
      <div className="flex items-center gap-2 text-[11px]">
        <i aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", c.dot, running && "animate-pulse")} />
        <span className="font-semibold tracking-wider text-muted-foreground uppercase">Bay {b.lane + 1}</span>
        <span className="ml-auto truncate font-mono text-muted-foreground">{j.branch}</span>
      </div>
      <div className="min-w-0">
        <div className="truncate text-sm leading-tight font-semibold">{j.name}</div>
        <div className="truncate text-xs text-muted-foreground">{j.repo}</div>
      </div>
      <div className="grid gap-1">
        <div className={cn("h-1 overflow-hidden rounded-full", c.track)}>
          <div className={cn("h-full rounded-full", c.bar)} style={{ width: `${Math.min(1, b.progress) * 100}%` }} />
        </div>
        <div className="flex justify-between gap-2 text-[11px] tabular-nums">
          {running ? (
            <>
              <span className="text-run-ink">running {clock(b.elapsed)}</span>
              <span className="text-muted-foreground">of {dur((j.completed ?? t) - (j.started ?? t))}</span>
            </>
          ) : (
            <>
              <span className={cn("min-w-0 truncate font-medium", c.ink)}>
                {WORD[j.kind]}
                {j.kind === "failure" && j.failed ? ` at ${j.failed}` : ""}
              </span>
              <span className="shrink-0 text-muted-foreground">{dur(b.elapsed)}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The day under the playhead: busy bays as a soft area, the queue as a line over it, a red mark
 * for every failure, and a native range input on top, so it drags, clicks and takes the arrow keys.
 */
function Scrubber({
  rp,
  t,
  onSeek,
  maxBays,
}: {
  rp: ReplayData;
  t: number;
  onSeek: (t: number) => void;
  maxBays: number;
}) {
  const W = rp.to - rp.from;
  const at = (ms: number) => ((ms - rp.from) / W) * 100;
  const n = rp.depth.length;
  const top = Math.max(1, maxBays, ...rp.depth);
  const x = (i: number) => ((i + 0.5) / n) * 1000;
  const y = (v: number) => 56 - (v / top) * 52;
  const area = (series: number[]) =>
    `M0,56 ${series.map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} L1000,56 Z`;
  const line = rp.depth.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const step = W > 12 * 3600e3 ? 3 * 3600e3 : 3600e3;
  const hours: number[] = [];
  for (let h = Math.ceil(rp.from / step) * step; h < rp.to; h += step) hours.push(h);
  return (
    <div className="grid gap-1">
      {/* Failures: a row of marks above the track, each one a jump to the moment that job failed. */}
      <div className="relative h-3">
        {rp.failures.map((j) => (
          <Tooltip key={j.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`${j.repo}, ${j.name} failed at ${timeLabel(j.completed)}. Jump there`}
                onClick={() => onSeek(j.completed)}
                className="absolute top-0 h-3 w-2 -translate-x-1/2 cursor-pointer [clip-path:polygon(0_0,100%_0,50%_100%)] bg-fail transition-transform hover:scale-125"
                style={{ left: `${at(j.completed)}%` }}
              />
            </TooltipTrigger>
            <TooltipContent>
              <div className="grid gap-0.5 py-0.5">
                <div className="flex justify-between gap-4">
                  <b>Failed</b>
                  <span className="opacity-70">{timeLabel(j.completed)}</span>
                </div>
                <div className="font-medium">
                  {j.repo} · {j.name}
                </div>
                {j.failed && <div className="opacity-80">at {j.failed}</div>}
              </div>
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div className="relative h-14 overflow-hidden rounded-md bg-muted">
        <svg viewBox="0 0 1000 56" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden="true">
          <path d={area(rp.busy)} className="fill-run/25" />
          <path
            d={line}
            fill="none"
            className="stroke-foreground/60"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {hours.map((h) => (
          <span key={h} className="absolute inset-y-0 w-px bg-border" style={{ left: `${at(h)}%` }} />
        ))}
        <span
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground shadow-[0_0_0_2px_var(--color-background)]"
          style={{ left: `${at(t)}%` }}
        />
        <input
          type="range"
          min={rp.from}
          max={rp.to}
          step={MIN}
          value={t}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Replay time"
          aria-valuetext={timeLabel(t)}
          className="absolute inset-0 size-full cursor-ew-resize opacity-0"
        />
      </div>
      <div className="relative h-4 font-mono text-[11px] text-muted-foreground">
        {hours
          .filter((h) => at(h) > 3 && at(h) < 97)
          .map((h, i) => (
            <span
              key={h}
              className={cn("absolute -translate-x-1/2", i % 2 === 1 && "hidden @xl/main:inline")}
              style={{ left: `${at(h)}%` }}
            >
              {hourLabel(h)}
            </span>
          ))}
      </div>
    </div>
  );
}

/** The whole day, one lane per bay: what has run by the playhead in full colour, what is still to come faint. */
function DayLanes({ rp, t, onSeek }: { rp: ReplayData; t: number; onSeek: (t: number) => void }) {
  const W = rp.to - rp.from;
  const at = (ms: number) => ((Math.min(Math.max(ms, rp.from), rp.to) - rp.from) / W) * 100;
  const multi = rp.targets.length > 1;
  return (
    <div className="grid gap-1.5">
      {rp.targets.map((T) => (
        <div key={T.id} className="grid gap-1.5">
          {multi && <div className="pl-12 text-xs font-medium text-muted-foreground">{T.name}</div>}
          {T.lanes.map((lane, li) => (
            <div key={li} className="grid grid-cols-[3rem_minmax(0,1fr)] items-center">
              <span className={cn("text-xs text-muted-foreground", li >= T.slots && "italic")}>Bay {li + 1}</span>
              <div className="relative h-5 rounded-md bg-muted">
                {lane.map((j) => {
                  const started = j.started ?? j.created;
                  const left = at(started);
                  const ahead = started > t;
                  // A job under way at the playhead is drawn up to it, the way a live bay fills.
                  const end = !ahead && j.completed > t ? t : j.completed;
                  return (
                    <button
                      key={j.id}
                      type="button"
                      tabIndex={-1}
                      title={`${j.repo} · ${j.name}: ${WORD[j.kind].toLowerCase()}, ${timeLabel(started)}–${timeLabel(j.completed)}`}
                      onClick={() => onSeek(started)}
                      className={cn(
                        "absolute inset-y-1 min-w-[3px] cursor-pointer rounded-[3px] transition-opacity",
                        !ahead && j.completed > t ? "bg-run" : KIND_FILL[j.kind],
                        ahead && "opacity-25",
                      )}
                      style={{ left: `${left}%`, width: `${Math.max(at(end) - left, 0.25)}%` }}
                    />
                  );
                })}
                <span
                  className="pointer-events-none absolute -inset-y-0.5 w-px bg-foreground/70"
                  style={{ left: `${at(t)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function ReplayScreen({ s, m, now }: { s: State; m: Model; now: number }) {
  const days = useMemo(() => replayDays(s.history, now), [s.history, now]);
  // Yesterday's racing by default: the last full day with jobs, or today if that is all there is.
  const fallback = days.find((d) => d.day < dayStart(now))?.day ?? days[0]?.day ?? dayStart(now);
  const [day, setDay] = useState<number>(() => s.replayAt?.day ?? fallback);
  const [t, setT] = useState<number | null>(s.replayAt?.t ?? null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(() => saved.get("pitwall:replay-speed", "15m"));
  const speedMs = (REPLAY_SPEEDS.find((x) => x.key === speed) ?? REPLAY_SPEEDS[2]).ms;

  // A link or a click elsewhere chose a moment: go there.
  useEffect(() => {
    if (!s.replayAt) return;
    setDay(s.replayAt.day);
    setT(s.replayAt.t);
    setPlaying(false);
  }, [s.replayAt]);
  // History arrives a moment after the screen: until then the default day is a guess.
  const chosen = useRef(!!s.replayAt);
  useEffect(() => {
    if (!chosen.current && days.length) setDay(fallback);
  }, [days.length, fallback]);

  // The model is rebuilt every second; the bays only change when the targets do.
  const targetKey = m.targets.map((T) => `${T.id}\t${T.name}\t${T.slots}`).join("\n");
  const targets = useMemo(
    () =>
      targetKey
        ? targetKey.split("\n").map((l) => {
            const [id, name, slots] = l.split("\t");
            return { id, name, slots: Number(slots) };
          })
        : [],
    [targetKey],
  );
  const minute = Math.floor(now / MIN); // today's replay grows once a minute, not every second
  const rp = useMemo(() => replayDay(s.history, day, minute * MIN, targets), [s.history, day, minute, targets]);
  const time = Math.min(rp.to, Math.max(rp.from, t ?? firstMoment(rp)));
  const frame = useMemo(() => frameAt(rp, time), [rp, time]);
  const bays = rp.targets.reduce((n, T) => n + T.slots, 0);

  const pick = (d: number) => {
    chosen.current = true;
    setDay(d);
    setT(null);
    setPlaying(false);
  };
  const seek = (to: number) => {
    chosen.current = true;
    setT(Math.min(rp.to, Math.max(rp.from, to)));
  };

  // Playback: the clock runs at the chosen speed and skips the quiet stretches.
  const live = useRef({ rp, time, speedMs });
  live.current = { rp, time, speedMs };
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const tick = (nowMs: number) => {
      const { rp, time, speedMs } = live.current;
      // A hidden or busy page can go seconds between frames: carry on from where it was, not leap.
      const next = advance(rp, time, (Math.min(nowMs - last, 250) / 1000) * speedMs);
      last = nowMs;
      setT(next);
      if (next >= rp.to) return setPlaying(false);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const play = () => {
    chosen.current = true;
    if (time >= rp.to) setT(firstMoment(rp));
    setPlaying((p) => !p);
  };
  // Space plays and pauses; the arrows step a minute (ten with Shift), whenever not typing.
  const keys = useRef({ play, seek, time });
  keys.current = { play, seek, time };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest?.("input, textarea, select, button, a, [role=dialog]") || e.metaKey || e.ctrlKey || e.altKey)
        return;
      const k = keys.current;
      if (e.key === " ") {
        e.preventDefault();
        k.play();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        k.seek(k.time + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1) * MIN);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const copyLink = async () => {
    const url = `${location.origin}${location.pathname}${replayHash(time)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      showError("Couldn't copy the link.");
    }
  };
  const [copied, setCopied] = useState(false);

  const at = days.findIndex((d) => d.day === day);
  const older = at >= 0 ? days[at + 1]?.day : days.find((d) => d.day < day)?.day;
  const newer = at > 0 ? days[at - 1]?.day : [...days].reverse().find((d) => d.day > day)?.day;
  const empty = !rp.jobs.length;

  return (
    <>
      {/* The header already says Replay: the section names the day being played. */}
      <Section
        title={dayName(day, now)}
        note={
          days.length
            ? `${rp.jobs.length} job${rp.jobs.length === 1 ? "" : "s"}${rp.peak.queue ? `, queue peaked at ${rp.peak.queue} around ${timeLabel(rp.peak.at)}` : ""}`
            : undefined
        }
        action={<Legend className="hidden @2xl/main:flex" />}
      >
        <Card>
          <CardContent className="grid gap-4">
            {/* The controls: which day, play, how fast, where the playhead is, and a link to it. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex items-center">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="The day before"
                  disabled={older === undefined}
                  onClick={() => older !== undefined && pick(older)}
                >
                  <ChevronLeft />
                </Button>
                <span className="relative">
                  <select
                    aria-label="Day to replay"
                    value={day}
                    onChange={(e) => pick(Number(e.target.value))}
                    className="h-8 w-full cursor-pointer appearance-none rounded-md border border-input bg-background pr-8 pl-3 text-sm font-medium shadow-xs outline-none transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50"
                  >
                    {!days.some((d) => d.day === day) && <option value={day}>{dayName(day, now)}</option>}
                    {days.map((d) => (
                      <option key={d.day} value={d.day}>
                        {dayName(d.day, now)} · {d.jobs} jobs{d.failed ? `, ${d.failed} failed` : ""}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="The day after"
                  disabled={newer === undefined}
                  onClick={() => newer !== undefined && pick(newer)}
                >
                  <ChevronRight />
                </Button>
              </div>
              <Button size="sm" onClick={play} disabled={empty} title="Play or pause (Space)" className="w-[92px]">
                {playing ? <Pause /> : time >= rp.to && !empty ? <RotateCcw /> : <Play />}
                {playing ? "Pause" : time >= rp.to && !empty ? "Again" : "Play"}
              </Button>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={speed}
                onValueChange={(v) => {
                  if (!v) return;
                  saved.set("pitwall:replay-speed", v);
                  setSpeed(v);
                }}
                aria-label="Playback speed"
              >
                {REPLAY_SPEEDS.map((x) => (
                  <ToggleGroupItem key={x.key} value={x.key} className="h-7 px-2.5 text-xs">
                    {x.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <div className="ml-auto flex items-center gap-3">
                <span className="text-2xl font-semibold tracking-tight tabular-nums" aria-live="off">
                  {timeLabel(time)}
                </span>
                {/* A link only means something where others can open it: the browser version. */}
                {!tauri && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={copyLink}
                    disabled={empty}
                    title="Copy a link to this moment"
                  >
                    <Link2 />
                    {copied ? "Copied" : "Copy link"}
                  </Button>
                )}
              </div>
            </div>
            <Scrubber rp={rp} t={time} onSeek={seek} maxBays={bays} />
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>
                <b className={cn("font-semibold tabular-nums", frame.running ? "text-run-ink" : "text-foreground")}>
                  {frame.running}
                </b>{" "}
                of {bays} bays busy
              </span>
              <span>
                <b className="font-semibold text-foreground tabular-nums">{frame.waiting}</b> waiting
              </span>
              <span className="ml-auto">So far</span>
              <span>
                <b className={cn("font-semibold tabular-nums", frame.passed ? "text-pass-ink" : "text-foreground")}>
                  {frame.passed}
                </b>{" "}
                passed
              </span>
              <span>
                <b className={cn("font-semibold tabular-nums", frame.failed ? "text-fail-ink" : "text-foreground")}>
                  {frame.failed}
                </b>{" "}
                failed
              </span>
              {frame.cancelled > 0 && (
                <span>
                  <b className="font-semibold text-foreground tabular-nums">{frame.cancelled}</b> cancelled
                </span>
              )}
              <span className="hidden border-l pl-4 @2xl/main:inline">
                <i className="mr-1 inline-block h-2 w-3 rounded-sm bg-run/25 align-middle" />
                bays busy
                <i className="mr-1 ml-3 inline-block h-0.5 w-3 bg-foreground/60 align-middle" />
                queue
              </span>
            </div>
          </CardContent>
        </Card>
      </Section>

      {empty ? (
        <Card>
          <CardContent className="grid place-items-center py-10 text-sm text-muted-foreground">
            {days.length
              ? "No jobs ran on this day."
              : "Nothing to replay yet. Finished jobs are kept for 90 days, so this fills up as Pitwall watches."}
          </CardContent>
        </Card>
      ) : (
        <>
          <Section title="The wall" note={timeLabel(time)}>
            <div className="grid gap-4 @4xl/main:grid-cols-[minmax(0,1fr)_260px]">
              <div className="grid gap-4">
                {frame.targets.map((T) => (
                  <div key={T.id} className="grid gap-2">
                    {frame.targets.length > 1 && (
                      <div className="text-xs font-medium text-muted-foreground">{T.name}</div>
                    )}
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                      {T.bays.map((b) => (
                        <BayTile key={b.lane} b={b} t={time} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <Card className="gap-0 self-start py-0">
                <div className="flex h-10 items-center border-b px-4 text-sm font-semibold">
                  Waiting
                  <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">{frame.waiting}</span>
                </div>
                {frame.waiting ? (
                  <ol className="grid max-h-[340px] divide-y overflow-y-auto">
                    {frame.targets
                      .flatMap((T) => T.waiting)
                      .map((j) => (
                        <li key={j.id} className="grid gap-0.5 px-4 py-2 text-xs">
                          <div className="flex justify-between gap-2">
                            <span className="truncate font-medium text-foreground">{j.name}</span>
                            <span className="shrink-0 text-muted-foreground tabular-nums">
                              {clock(time - j.created)}
                            </span>
                          </div>
                          <span className="truncate text-muted-foreground">
                            {j.repo} · <span className="font-mono">{j.branch}</span>
                          </span>
                        </li>
                      ))}
                  </ol>
                ) : (
                  <p className="px-4 py-3 text-xs text-muted-foreground">Nobody waiting.</p>
                )}
              </Card>
            </div>
          </Section>
          <Section title="The day" note="click a job to jump to it">
            <Card>
              <CardContent>
                <DayLanes rp={rp} t={time} onSeek={seek} />
              </CardContent>
            </Card>
          </Section>
        </>
      )}
    </>
  );
}
