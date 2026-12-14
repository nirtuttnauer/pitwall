// Replay: a past day played back like race footage. The bays fill and empty, the queue grows and
// drains, and the scrubber marks every failure. Drag the scrubber, or press play and watch.

import { ChevronDown, ChevronLeft, ChevronRight, Link2, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { clock, dur, hourLabel, timeLabel } from "../format.js";
import { KIND_FILL } from "./bits";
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

const dateName = (day: number) =>
  new Date(day).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const dayName = (day: number, now: number) => {
  const today = dayStart(now);
  if (day === today) return "Today";
  if (day === dayStart(today - 1)) return "Yesterday";
  return dateName(day);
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

/** One busy bay at the playhead, as a row like Now's: the job, how far along, and its clock. */
function WallRow({ b, t }: { b: ReplayBay; t: number }) {
  const j = b.job as ReplayJob;
  const running = b.state === "running";
  const tone = running ? "run" : j.kind === "success" ? "pass" : j.kind === "failure" ? "fail" : "idle";
  const c = TONE[tone];
  const done = Math.min(1, Math.max(0, b.progress));
  return (
    <div className="grid grid-cols-[48px_minmax(0,1fr)_64px] items-center gap-x-4 gap-y-2 border-b px-[18px] py-[13px] @2xl/main:grid-cols-[48px_minmax(0,1fr)_minmax(0,1fr)_64px]">
      <span className="font-mono text-xs text-muted-foreground">BAY {b.lane + 1}</span>
      <div className="grid min-w-0 gap-[3px]">
        <span className="truncate text-sm font-semibold">{j.name}</span>
        <span className="truncate font-mono text-[11.5px] text-muted-foreground">
          {j.repo} · {j.branch}
        </span>
      </div>
      <div className="col-span-3 col-start-1 grid gap-1 @2xl/main:col-span-1 @2xl/main:col-start-auto">
        {running ? (
          <div className="relative flex h-2 gap-[3px]" aria-hidden="true">
            <i className={cn("rounded-[3px]", c.bar)} style={{ flex: done }} />
            <i className="hatch rounded-[3px] text-idle" style={{ flex: 1 - done }} />
            <i
              className="absolute -top-1 h-4 w-1 rounded-[2px] bg-run shadow-[0_0_12px_var(--run)]"
              style={{ left: `calc(${(done * 100).toFixed(2)}% - 2px)` }}
            />
          </div>
        ) : (
          <span className={cn("truncate text-xs font-medium", c.ink)}>
            {WORD[j.kind]}
            {j.kind === "failure" && j.failed ? ` at ${j.failed}` : ""}
          </span>
        )}
      </div>
      <span
        className={cn(
          "row-start-1 text-right font-mono text-[15px] col-start-3 @2xl/main:col-start-4",
          running ? "text-foreground" : "text-muted-foreground",
        )}
        title={running ? `of ${dur((j.completed ?? t) - (j.started ?? t))}` : undefined}
      >
        {clock(b.elapsed)}
      </span>
    </div>
  );
}

/** "Bay 3", "Bays 5–9" or "Bays 1, 4": free bays named as briefly as they can be. */
function freeNames(list: number[]) {
  if (list.length === 1) return `Bay ${list[0]}`;
  const run = list.every((x, k) => k === 0 || x === list[k - 1] + 1);
  return run ? `Bays ${list[0]}–${list.at(-1)}` : `Bays ${list.join(", ")}`;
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
  const { busyArea, busyPath, depthPath, hours } = useMemo(() => {
    const n = rp.depth.length;
    const top = Math.max(1, maxBays, ...rp.depth);
    const x = (i: number) => ((i + 0.5) / n) * 1000;
    const y = (v: number) => 118 - (v / top) * 108;
    const area = (series: number[]) =>
      `M0,118 ${series.map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} L1000,118 Z`;
    const path = (series: number[]) =>
      series.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const step = W > 12 * 3600e3 ? 3 * 3600e3 : 3600e3;
    const hs: number[] = [];
    for (let h = Math.ceil(rp.from / step) * step; h < rp.to; h += step) hs.push(h);
    return { busyArea: area(rp.busy), busyPath: path(rp.busy), depthPath: path(rp.depth), hours: hs };
  }, [rp, maxBays, W]);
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
      <div className="relative h-[120px] overflow-hidden rounded-[10px] border bg-well">
        <svg
          viewBox="0 0 1000 120"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
          aria-hidden="true"
        >
          <path d={busyArea} className="fill-run/[0.18]" />
          <path d={busyPath} fill="none" className="stroke-run" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          <path
            d={depthPath}
            fill="none"
            className="stroke-foreground/80"
            strokeWidth={1.2}
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {hours.map((h) => (
          <span key={h} className="absolute inset-y-0 w-px bg-border/70" style={{ left: `${at(h)}%` }} />
        ))}
        <span
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground"
          style={{ left: `${at(t)}%` }}
        />
        <span
          className="pointer-events-none absolute top-1.5 size-3 -translate-x-1/2 rounded-full bg-foreground shadow-[0_0_0_4px_color-mix(in_oklab,var(--foreground)_15%,transparent)]"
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
    <div className="grid gap-[7px]">
      {rp.targets.map((T) => (
        <div key={T.id} className="grid gap-[7px]">
          {multi && <div className="cap pl-16 text-muted-foreground">{T.name}</div>}
          {T.lanes.map((lane, li) => (
            <div key={li} className="grid grid-cols-[48px_minmax(0,1fr)] items-center gap-4">
              <span className={cn("font-mono text-[11.5px] text-muted-foreground", li >= T.slots && "italic")}>
                BAY {li + 1}
              </span>
              <div className="relative h-3.5 rounded-[3px] bg-todo/60">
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
                        "absolute inset-y-0.5 min-w-[3px] cursor-pointer rounded-[2px] transition-opacity",
                        !ahead && j.completed > t ? "bg-run" : KIND_FILL[j.kind],
                        ahead && "opacity-25",
                      )}
                      style={{ left: `${left}%`, width: `${Math.max(at(end) - left, 0.25)}%` }}
                    />
                  );
                })}
                <span
                  className="pointer-events-none absolute -inset-y-1 w-[1.5px] bg-foreground"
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
  const today = dayStart(now);
  // biome-ignore lint/correctness/useExhaustiveDependencies: days only roll over at local midnight or when history changes
  const days = useMemo(() => replayDays(s.history, now), [s.history, today]);
  // Yesterday's racing by default: the last full day with jobs, or today if that is all there is.
  const fallback = days.find((d) => d.day < today)?.day ?? days[0]?.day ?? today;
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

  const failedToday = rp.jobs.filter((j) => j.kind === "failure").length;
  const panel = "rounded-[14px] border bg-card shadow-lift";
  const busyNow = frame.targets.flatMap((T) => T.bays.filter((b) => b.job));
  const freeNow = frame.targets.flatMap((T) => T.bays.filter((b) => !b.job).map((b) => b.lane + 1));
  const waitingNow = frame.targets.flatMap((T) => T.waiting);

  return (
    <>
      {/* The day in one sentence: what ran, and when the queue was at its worst. */}
      <div className="grid max-w-[960px] gap-2.5">
        <span className="cap text-run-ink">
          {[dayName(day, now), dateName(day)].filter((x, k, all) => all.indexOf(x) === k).join(" · ")}
        </span>
        <h2 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.03em] text-balance @2xl/main:text-[34px]">
          {empty ? (
            days.length ? (
              "No jobs ran on this day."
            ) : (
              "Nothing to replay yet."
            )
          ) : (
            <>
              {rp.jobs.length} job{rp.jobs.length === 1 ? "" : "s"}
              {failedToday ? `, ${failedToday} failed.` : ", none failed."}{" "}
              <span className="block text-muted-foreground">
                {rp.peak.queue
                  ? `The queue peaked at ${rp.peak.queue} around ${timeLabel(rp.peak.at)}.`
                  : "Nothing ever had to wait."}
              </span>
            </>
          )}
          {empty && !days.length && (
            <span className="block text-muted-foreground">
              Finished jobs are kept for 90 days, so this fills up as Pitwall watches.
            </span>
          )}
        </h2>
      </div>

      {/* The controls: which day, play, how fast, where the playhead is, and a link to it. */}
      <section aria-label="Playback" className={cn(panel, "grid gap-[18px] px-[22px] pt-5 pb-4")}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-9 items-center overflow-hidden rounded-lg border">
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-9 rounded-none"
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
                className="h-9 cursor-pointer appearance-none bg-transparent pr-7 pl-2 text-[13px] font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {!days.some((d) => d.day === day) && <option value={day}>{dayName(day, now)}</option>}
                {days.map((d) => (
                  <option key={d.day} value={d.day}>
                    {dayName(d.day, now)} · {d.jobs} job{d.jobs === 1 ? "" : "s"}
                    {d.failed ? `, ${d.failed} failed` : ""}
                  </option>
                ))}
              </select>
              <ChevronDown
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-9 rounded-none"
              aria-label="The day after"
              disabled={newer === undefined}
              onClick={() => newer !== undefined && pick(newer)}
            >
              <ChevronRight />
            </Button>
          </div>
          <Button
            onClick={play}
            disabled={empty}
            title="Play or pause (Space)"
            className="h-9 w-[96px] bg-run font-semibold text-[#1a1203] hover:bg-run/90"
          >
            {playing ? <Pause /> : time >= rp.to && !empty ? <RotateCcw /> : <Play className="fill-current" />}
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
              <ToggleGroupItem key={x.key} value={x.key} className="h-8 px-2.5 font-mono text-xs">
                {x.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="ml-auto flex items-center gap-4">
            <span
              className="font-mono text-[32px] leading-none font-medium tracking-[-0.03em] @2xl/main:text-[40px]"
              aria-live="off"
            >
              {timeLabel(time)}
            </span>
            {/* A link only means something where others can open it: the browser version. */}
            {!tauri && (
              <Button variant="outline" onClick={copyLink} disabled={empty} title="Copy a link to this moment">
                <Link2 />
                {copied ? "Copied" : "Copy link"}
              </Button>
            )}
          </div>
        </div>
        <Scrubber rp={rp} t={time} onSeek={seek} maxBays={bays} />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px] text-dim">
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="h-2 w-3.5 rounded-[2px] bg-run/45" />
            bays busy <b className="font-mono font-medium text-foreground">{frame.running}</b>
            <span className="text-muted-foreground">of {bays}</span>
          </span>
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="w-3.5 border-t-[1.5px] border-dashed border-foreground" />
            waiting <b className="font-mono font-medium text-foreground">{frame.waiting}</b>
          </span>
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="h-2.5 w-[3px] bg-fail" />a failure: click to jump
          </span>
          <span className="ml-auto font-mono">
            so far: <span className={frame.passed ? "text-pass-ink" : undefined}>{frame.passed} passed</span> ·{" "}
            <span className={frame.failed ? "text-fail-ink" : undefined}>{frame.failed} failed</span>
            {frame.cancelled > 0 && ` · ${frame.cancelled} cancelled`}
          </span>
        </div>
      </section>

      {!empty && (
        <>
          <div className="grid gap-5 @4xl/main:grid-cols-[minmax(0,1fr)_300px]">
            <section className="grid content-start gap-2.5">
              <h3 className="mx-1 text-[15px] font-semibold">
                The wall at {timeLabel(time)}{" "}
                <span className="font-normal text-muted-foreground">
                  · {frame.running} of {bays} bays busy
                </span>
              </h3>
              <div className={cn(panel, "overflow-hidden")}>
                {frame.targets.length > 1
                  ? frame.targets.map((T) => (
                      <div key={T.id}>
                        <div className="cap border-b bg-well/60 px-[18px] py-2 text-muted-foreground">{T.name}</div>
                        {T.bays
                          .filter((b) => b.job)
                          .map((b) => (
                            <WallRow key={b.lane} b={b} t={time} />
                          ))}
                      </div>
                    ))
                  : busyNow.map((b) => <WallRow key={b.lane} b={b} t={time} />)}
                <div className="px-[18px] py-[11px] font-mono text-xs text-muted-foreground">
                  {busyNow.length === 0
                    ? "Every bay is free"
                    : freeNow.length
                      ? `${frame.targets.length > 1 ? `${freeNow.length} bays` : freeNames(freeNow)} free`
                      : "No bay free"}
                </div>
              </div>
            </section>
            <section className="grid content-start gap-2.5">
              <h3 className="mx-1 text-[15px] font-semibold">
                Waiting{" "}
                <span className={cn("font-mono font-normal", frame.waiting ? "text-run-ink" : "text-muted-foreground")}>
                  {frame.waiting}
                </span>
              </h3>
              <div className={cn(panel, "px-4 py-1.5")}>
                {frame.waiting ? (
                  <ol className="grid max-h-[340px] divide-y overflow-y-auto">
                    {waitingNow.map((j) => (
                      <li key={j.id} className="flex justify-between gap-2.5 py-[9px] text-[13px]">
                        <span className="min-w-0 truncate" title={`${j.repo} · ${j.branch}`}>
                          {j.name} <span className="text-muted-foreground">· {j.repo}</span>
                        </span>
                        <span className="shrink-0 font-mono text-muted-foreground">{clock(time - j.created)}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="py-[9px] text-[12.5px] text-muted-foreground">Nobody waiting.</p>
                )}
              </div>
            </section>
          </div>
          <section className="grid gap-2.5">
            <h3 className="mx-1 text-[15px] font-semibold">
              The day <span className="font-normal text-muted-foreground">· click a job to jump to it</span>
            </h3>
            <div className={cn(panel, "px-[18px] py-3.5")}>
              <DayLanes rp={rp} t={time} onSeek={seek} />
            </div>
          </section>
        </>
      )}
    </>
  );
}
