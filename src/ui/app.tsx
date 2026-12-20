// The app shell: sidebar, header, the current screen, and the queue beside it.

import { ChevronRight, Info, ListOrdered, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, approx } from "../format.js";
import { QUEUE_BESIDE, queueOnScreen } from "../layout.js";
import { Stats, Timeline, WINDOWS } from "./activity";
import { AuthorFilterControl } from "./authors";
import { Legend, Notice, Section } from "./bits";
import { isStale, LiveClock, STALE_MS, useCoarseNow } from "./clock";
import { LogDialog } from "./dialogs";
import { Insights } from "./insights";
import { MachineLoading, NowLoading, PrsLoading, QueueLoading } from "./loading";
import { buildModel } from "./logic";
import { MachineScreen } from "./machine";
import { PluginPageScreen, PluginSlot, usePluginPages } from "./plugins";
import { PullRequestsScreen } from "./prs";
import { Queue, queueSummary } from "./queue";
import { ReplayScreen } from "./replay";
import { Repos } from "./repos";
import { RunnerRepos } from "./runner-repos";
import { BayLights, Fleet } from "./runners";
import { SettingsScreen } from "./settings";
import { ShortcutsDialog, useShortcuts } from "./shortcuts";
import { AppSidebar } from "./sidebar";
import {
  endPreview,
  type State,
  saved,
  setQueueOpen,
  setScreen,
  setWindow,
  tauri,
  updateChrome,
  useStore,
} from "./store";
import type { Model, WindowKey } from "./types";

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

function Header({ s, m, now }: { s: State; m: Model | null; now: number }) {
  const { state, isMobile } = useSidebar();
  const pages = usePluginPages();
  // As fresh as the stalest source: one target that stopped answering makes the whole screen old.
  const sources = s.data
    ? [
        { name: "GitHub", at: s.data.github.checkedAt || 0 },
        ...s.data.targets.map((T) => ({ name: T.name, at: T.lastOkAt || T.checkedAt || 0 })),
      ].filter((x) => x.at > 0)
    : [];
  const checked = sources.length ? Math.min(...sources.map((x) => x.at)) : 0;
  return (
    // With the sidebar away, the title bar's traffic lights need the room on the left.
    <header
      data-tauri-drag-region
      className={cn(
        "flex h-[52px] shrink-0 items-center gap-2 border-b px-4",
        tauri && (state === "collapsed" || isMobile) && "pl-20",
      )}
    >
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <h1 className="text-sm font-medium">
        {s.screen.startsWith("x:")
          ? (pages.find((p) => p.screen === s.screen)?.title ?? "")
          : {
              now: "Now",
              prs: "Pull requests",
              insights: "Insights",
              replay: "Replay",
              machine: "Machine health",
              settings: "Settings",
            }[s.screen as Exclude<typeof s.screen, `x:${string}`>]}
      </h1>
      {/* How fresh the screen is: a quiet Live while every source answers on time, then the age in amber, then red. */}
      {checked > 0 && (
        <span
          title={sources.map((x) => `${x.name}: ${ago(x.at, now)}`).join("\n")}
          className={cn(
            "ml-1 hidden h-[22px] items-center gap-[7px] rounded-full px-2.5 text-[11.5px] font-medium sm:inline-flex",
            now - checked > STALE_MS
              ? "bg-fail/10 text-fail-ink"
              : now - checked > 45_000
                ? "bg-run/10 text-run-ink"
                : "bg-pass/10 text-pass-ink",
          )}
        >
          <i
            aria-hidden="true"
            className="size-1.5 rounded-full bg-current shadow-[0_0_0_3px_color-mix(in_oklab,currentColor_20%,transparent)]"
          />
          {now - checked > 45_000 ? `updated ${ago(checked, now)}` : "Live"}
        </span>
      )}
      <div className="ml-auto flex items-center gap-3">
        {/* Whose jobs the wall shows; the Now and Pull requests screens and the queue follow it. */}
        {m && (s.screen === "now" || s.screen === "prs") && <AuthorFilterControl m={m} value={s.authorFilter} />}
        <PluginSlot name="header" className="flex items-center gap-2" />
        <Button
          variant="outline"
          size="sm"
          aria-expanded={s.queueOpen}
          title="Show or hide the queue (Q)"
          onClick={() => setQueueOpen(!s.queueOpen)}
        >
          <ListOrdered />
          Queue
          {m && m.queueCount > 0 && (
            <Badge className="h-5 min-w-5 bg-run px-1.5 text-white tabular-nums">{m.queueCount}</Badge>
          )}
        </Button>
      </div>
    </header>
  );
}

/** The wall's one sentence: how the running jobs are doing, and when a bay comes free. */
function headline(m: Model, now: number): [string, string] {
  if (m.loading) return ["Checking GitHub…", "The bays show up in a moment."];
  const bays = m.targets.flatMap((T) => (T.ok ? T.nodes.flatMap((n) => n.bays) : []));
  const busy = bays.filter((b) => !b.idle);
  const free = bays.length - busy.length;
  const known = busy.filter((b) => Number.isFinite(b.expected) && b.expected > 0);
  const over = known.filter((b) => now - b.since > b.expected).length;
  const q = m.queueCount;
  const queued = q ? `${q} in the queue` : "";
  if (!busy.length)
    return [
      bays.length === 0
        ? "No bays are up."
        : bays.length === 1
          ? "The bay is free."
          : bays.length === 2
            ? "Both bays are free."
            : `All ${bays.length} bays are free.`,
      q ? `${q} job${q === 1 ? " is" : "s are"} about to start.` : "Nothing is waiting.",
    ];
  const first = `${busy.length} job${busy.length === 1 ? "" : "s"} ${over ? `running, ${over} over time` : "on track"}${queued ? `, ${queued}` : ""}.`;
  if (free) return [first, `${free} bay${free === 1 ? " is" : "s are"} free.`];
  const soonest = Math.min(...known.map((b) => Math.max(0, b.expected - (now - b.since))));
  return [
    first,
    Number.isFinite(soonest)
      ? `A bay frees ${soonest < 60e3 ? "in under a minute" : `in about ${approx(soonest)}`}.`
      : "Every bay is busy.",
  ];
}

/** The last hour as a row of ticks, one per finished job, with the way to the longer story in Insights. */
function LastHour({ m, now }: { m: Model; now: number }) {
  const seen = new Set<number>();
  const done = m.activeRepos
    .flatMap((r) => r.jobs)
    .filter((j) => {
      const at = Date.parse(j.completedAt ?? "");
      if (!(now - at < 3600e3) || seen.has(j.id)) return false;
      seen.add(j.id);
      return j.kind === "success" || j.kind === "failure" || j.kind === "cancelled";
    })
    .sort((a, b) => Date.parse(a.completedAt ?? "") - Date.parse(b.completedAt ?? ""));
  const passed = done.filter((j) => j.kind === "success").length;
  const failed = done.filter((j) => j.kind === "failure").length;
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t pt-[18px] text-[12.5px]">
      <span className="cap text-muted-foreground">Last hour</span>
      {done.length > 0 && (
        <span className="flex gap-[3px]" role="img" aria-label={`${done.length} jobs finished, ${failed} failed`}>
          {done.slice(-40).map((j) => (
            <i
              key={j.id}
              title={`${j.repo} · ${j.name}`}
              className={cn(
                "h-3.5 w-1.5 rounded-[2px]",
                j.kind === "success" ? "bg-pass" : j.kind === "failure" ? "bg-fail" : "bg-idle/60",
              )}
            />
          ))}
        </span>
      )}
      <span className="font-mono text-dim">
        {done.length ? `${passed} passed · ${failed} failed` : "nothing finished"}
      </span>
      <button
        type="button"
        onClick={() => setScreen("insights")}
        className="ml-auto flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs text-dim transition-colors hover:bg-accent hover:text-foreground"
      >
        Activity and repos are in Insights
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}

/** Now answers one question: is everything running as it should, and when does a bay come free? */
function NowScreen({ m, now }: { m: Model; now: number }) {
  const [first, second] = headline(m, now);
  const when = new Date(now);
  return (
    <>
      {m.targets.length > 0 && (
        <div className="flex flex-wrap items-end justify-between gap-7">
          <div className="grid max-w-[470px] flex-[1_1_340px] gap-2.5">
            <span className="cap text-run-ink">
              {when.toLocaleDateString([], { weekday: "long" })} ·{" "}
              {when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </span>
            <h2 className="text-[28px] leading-[1.12] font-semibold tracking-[-0.035em] text-balance @2xl/main:text-[32px]">
              {first} <span className="block text-muted-foreground">{second}</span>
            </h2>
          </div>
          <BayLights m={m} now={now} />
        </div>
      )}
      <Fleet m={m} now={now} />
      {m.targets.length > 0 && <LastHour m={m} now={now} />}
      <PluginSlot name="now" className="grid gap-7" />
    </>
  );
}

/** What used to sit under the wall: the activity timeline and the repos, now the top of Insights. */
function ActivitySections({ s, m, now }: { s: State; m: Model; now: number }) {
  return (
    <>
      <Section
        title="Activity"
        action={
          <>
            <Legend className="hidden @2xl/main:flex" />
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={s.windowKey}
              onValueChange={(v) => {
                if (v) setWindow(v as WindowKey);
              }}
              aria-label="Time window"
            >
              {Object.keys(WINDOWS).map((k) => (
                <ToggleGroupItem key={k} value={k} className="h-7 px-2.5 text-xs">
                  {k}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </>
        }
      >
        <Card>
          <CardContent className="grid gap-4">
            <Stats m={m} />
            <Timeline m={m} now={now} />
          </CardContent>
        </Card>
      </Section>
      <Section title="Repos" action={<RunnerRepos />}>
        <Repos m={m} now={now} />
      </Section>
    </>
  );
}

function QueuePane({ m, now, onClose }: { m: Model | null; now: number; onClose?: () => void }) {
  return (
    <>
      <div className="flex h-[52px] shrink-0 items-center gap-2 border-b pr-2 pl-5">
        <h2 className="text-sm font-semibold">Up next</h2>
        <span className="truncate font-mono text-[11.5px] text-muted-foreground">{m ? queueSummary(m) : ""}</span>
        {/* How to read the queue is a hover away instead of a paragraph that is always on screen. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="How the queue is ordered"
              className="shrink-0 rounded-full text-muted-foreground/70 transition-colors hover:text-foreground"
            >
              <Info className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-60">
            Oldest first. The time beside each push is when its first job should start, estimated from how long the jobs
            ahead usually take.
          </TooltipContent>
        </Tooltip>
        {onClose && (
          <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Hide the queue" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>
      {m ? <Queue m={m} now={now} /> : <QueueLoading />}
    </>
  );
}

export function App() {
  const s = useStore();
  // Coarse 10s clock for the shell, sidebar, charts and model; 1s ticking is isolated to LiveClock subtrees.
  const now = useCoarseNow(s.skew, 10_000);
  const m = useMemo(
    () => (s.data ? buildModel(s.data, now, WINDOWS[s.windowKey], s.history, { authors: s.authorFilter }) : null),
    [s.data, now, s.windowKey, s.history, s.authorFilter],
  );
  // The Dock badge, tab title and sidebar count every job, whatever the wall is filtered to.
  const full = useMemo(
    () => (s.authorFilter === "all" ? m : s.data ? buildModel(s.data, now, WINDOWS[s.windowKey], s.history) : null),
    [m, s.authorFilter, s.data, now, s.windowKey, s.history],
  );
  const wide = useMedia(`(min-width: ${QUEUE_BESIDE}px)`);

  useEffect(() => {
    if (full) updateChrome(full);
  }, [full]);
  // Beside the dashboard on wide windows, as this screen last left it; a drawer over it on narrow ones, closed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of width resets it; a change of screen does that itself
  useEffect(() => {
    setQueueOpen(queueOnScreen(saved.get, s.screen, wide), false);
  }, [wide]);
  useShortcuts(s.queueOpen, wide);

  const github = s.data?.github;
  // Calm notes, not alarms: red only for what stops Pitwall working, amber for the rest.
  type Note = { text: React.ReactNode; tone: "warn" | "bad" };
  const alerts = [
    s.serverDown && {
      tone: "bad",
      text: (
        <>
          The Pitwall server isn't running. Start it with <code className="font-mono">npm start</code>.
        </>
      ),
    },
    s.configError && { tone: "bad", text: s.configError },
    s.error && { tone: "bad", text: s.error },
    ...(m?.targets ?? [])
      // Unreachable targets say so on their own card; this is for one whose answer is overdue.
      .filter((T) => T.ok && isStale(T.checkedAt, now))
      .map((T) => ({
        tone: "warn",
        text: `${T.name} last answered ${ago(T.lastOkAt ?? T.checkedAt ?? now, now)}, so its runners are from then.${
          T.askedAt ? ` Asking again (${Math.max(0, Math.round((now - T.askedAt) / 1000))}s so far).` : ""
        }`,
      })),
    github && !github.ok && github.checkedAt && github.error && { tone: "bad", text: github.error },
    github?.ok && github.warning && { tone: "warn", text: github.warning },
  ].filter(Boolean) as Note[];

  return (
    <TooltipProvider delayDuration={80}>
      <SidebarProvider className="h-svh" style={{ "--sidebar-width": "13rem" } as React.CSSProperties}>
        {/* Nine controls sit before the screen; one Tab and Enter skips them. */}
        <a
          href="#content"
          className="sr-only rounded-md bg-background px-3 py-2 text-sm font-medium shadow-md focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
        >
          Skip to content
        </a>
        <AppSidebar s={s} m={full} now={now} />
        <SidebarInset className="min-w-0 overflow-hidden">
          <Header s={s} m={m} now={now} />
          <div className="flex min-h-0 flex-1">
            <div id="content" tabIndex={-1} className="@container/main min-w-0 flex-1 overflow-y-auto outline-none">
              <div
                key={s.screen}
                className={cn(
                  "screen-in mx-auto grid w-full grid-cols-[minmax(0,1fr)] content-start gap-7 px-4 py-6 pb-16 sm:px-6",
                  // The chart screens use a wide window; the lists keep a readable measure.
                  s.screen === "insights" || s.screen === "machine" || s.screen === "replay"
                    ? "max-w-[1440px]"
                    : "max-w-[1160px]",
                )}
              >
                {s.preview && (
                  <Notice
                    title={
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        You're looking at sample data
                        <Button size="sm" variant="outline" className="h-7" onClick={endPreview}>
                          Exit
                        </Button>
                      </span>
                    }
                    detail="None of these runners or jobs are real, and nothing you change is saved. Exit to set up your own."
                  />
                )}
                {alerts.map((a, i) => (
                  <Notice key={i} tone={a.tone} title={a.text} />
                ))}
                {s.screen.startsWith("x:") ? (
                  <PluginPageScreen screen={s.screen} />
                ) : s.screen === "settings" ? (
                  <SettingsScreen m={m} />
                ) : s.screen === "insights" ? (
                  <>
                    {m && <ActivitySections s={s} m={m} now={now} />}
                    <Insights
                      bays={m?.targets.some((T) => T.ok) ? m.totalSlots : 0}
                      nodeMem={Math.max(0, ...(m?.targets.flatMap((T) => T.nodes.map((n) => n.mem)) ?? []))}
                      targets={m?.targets ?? []}
                    />
                  </>
                ) : s.screen === "replay" ? (
                  m ? (
                    <ReplayScreen s={s} m={m} now={now} />
                  ) : (
                    <NowLoading />
                  )
                ) : s.screen === "machine" ? (
                  m ? (
                    <MachineScreen m={m} now={now} />
                  ) : (
                    <MachineLoading />
                  )
                ) : s.screen === "prs" ? (
                  m ? (
                    <LiveClock skew={s.skew}>{(liveNow) => <PullRequestsScreen m={m} now={liveNow} />}</LiveClock>
                  ) : (
                    <PrsLoading />
                  )
                ) : m ? (
                  <LiveClock skew={s.skew}>{(liveNow) => <NowScreen m={m} now={liveNow} />}</LiveClock>
                ) : (
                  <NowLoading />
                )}
              </div>
            </div>
            {/* The rail slides: its width eases while what is inside keeps its own width, so nothing reflows mid-way. */}
            {wide && (
              <aside
                aria-label="Queue"
                inert={!s.queueOpen}
                className={cn(
                  "shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-out",
                  s.queueOpen ? "w-[330px] border-l opacity-100" : "w-0 opacity-0",
                )}
              >
                <div className="flex h-full w-[330px] flex-col overflow-y-auto">
                  {s.queueOpen ? (
                    <LiveClock skew={s.skew}>
                      {(liveNow) => <QueuePane m={m} now={liveNow} onClose={() => setQueueOpen(false)} />}
                    </LiveClock>
                  ) : (
                    <QueuePane m={m} now={now} onClose={() => setQueueOpen(false)} />
                  )}
                </div>
              </aside>
            )}
          </div>
        </SidebarInset>
        {!wide && (
          <Sheet open={s.queueOpen} onOpenChange={(open) => setQueueOpen(open, false)}>
            <SheetContent side="right" className="w-[350px] gap-0 overflow-y-auto p-0 sm:max-w-[350px]">
              <SheetHeader className="sr-only">
                <SheetTitle>Queue</SheetTitle>
                <SheetDescription>Jobs waiting for a bay</SheetDescription>
              </SheetHeader>
              {s.queueOpen ? (
                <LiveClock skew={s.skew}>{(liveNow) => <QueuePane m={m} now={liveNow} />}</LiveClock>
              ) : (
                <QueuePane m={m} now={now} />
              )}
            </SheetContent>
          </Sheet>
        )}
        <LogDialog />
        <ShortcutsDialog />
      </SidebarProvider>
    </TooltipProvider>
  );
}
