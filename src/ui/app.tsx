// The app shell: sidebar, header, the current screen, and the queue beside it.

import { ChartColumn, Download, Gauge, GitPullRequest, Keyboard, ListOrdered, Settings, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago } from "../format.js";
import { Stats, Timeline, WINDOWS } from "./activity";
import { Helmet, Legend, Section } from "./bits";
import { groupChanges } from "./changes";
import { LogDialog, ShortcutsDialog } from "./dialogs";
import { Insights } from "./insights";
import { buildModel } from "./logic";
import { PullRequestsScreen } from "./prs";
import { Queue, queueSummary } from "./queue";
import { Repos } from "./repos";
import { Fleet, NodeVitals } from "./runners";
import { SettingsScreen } from "./settings";
import {
  installUpdate,
  openSettings,
  type State,
  setQueueOpen,
  setScreen,
  setShortcutsOpen,
  setWindow,
  tauri,
  updateChrome,
  useStore,
} from "./store";
import type { Model, WindowKey } from "./types";

/** The data source's time, refreshed every second so clocks and estimates tick. */
export function useNow(skew: number) {
  const [now, setNow] = useState(() => Date.now() + skew);
  useEffect(() => {
    const tick = () => setNow(Date.now() + skew);
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [skew]);
  return now;
}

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

function Dot({ state }: { state: "ok" | "bad" | "wait" }) {
  return (
    <i
      aria-hidden="true"
      className={cn(
        "size-2 shrink-0 rounded-full",
        state === "ok" ? "bg-pass" : state === "bad" ? "bg-fail" : "bg-idle/50",
      )}
    />
  );
}
const WORD = { ok: "connected", bad: "not reachable", wait: "connecting" };

/** Data this old is no longer a fair picture of the cluster. */
const STALE_MS = 2 * 60_000;
const isStale = (checkedAt: number | undefined, now: number) => !!checkedAt && now - checkedAt > STALE_MS;

function AppSidebar({ s, m, now }: { s: State; m: Model | null; now: number }) {
  const github = s.data?.github;
  // Pull requests whose latest run failed: the ones that want attention.
  const activeRepos = m?.activeRepos;
  const failedChanges = useMemo(
    () =>
      activeRepos
        ? groupChanges(activeRepos.flatMap((r) => r.jobs)).filter((c) => c.runs[0].kind === "failure").length
        : 0,
    [activeRepos],
  );
  const links = [
    ...(m?.targets ?? []).map((T) => {
      const stale = isStale(T.checkedAt, now);
      return {
        name: T.name,
        nodes: T.ok ? T.nodes : [],
        state: stale ? ("wait" as const) : T.ok ? ("ok" as const) : T.checkedAt ? ("bad" as const) : ("wait" as const),
        title: stale
          ? `No answer since ${ago(T.checkedAt ?? now, now)}`
          : T.ok
            ? `Reached over ${T.host}`
            : (T.error ?? "Connecting…"),
      };
    }),
    ...(github
      ? [
          {
            name: "GitHub",
            nodes: [],
            state: github.ok ? ("ok" as const) : github.checkedAt ? ("bad" as const) : ("wait" as const),
            title: github.ok
              ? `${github.rateRemaining ?? "?"} API calls left this hour`
              : (github.error ?? "Connecting…"),
          },
        ]
      : []),
  ];
  return (
    <Sidebar variant="inset" collapsible="offcanvas">
      {/* In the app the window's traffic lights sit above the brand. */}
      <SidebarHeader data-tauri-drag-region className={cn(tauri && "pt-10")}>
        <div data-tauri-drag-region className="flex items-center gap-2.5 px-2 py-1">
          <Helmet className="h-[19px] w-auto" />
          <span className="text-[15px] font-semibold tracking-tight">Pitwall</span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton isActive={s.screen === "now"} title="Now (1)" onClick={() => setScreen("now")}>
                  <Gauge />
                  Now
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={s.screen === "prs"}
                  title="Pull requests (2)"
                  onClick={() => setScreen("prs")}
                >
                  <GitPullRequest />
                  Pull requests
                </SidebarMenuButton>
                {failedChanges > 0 && (
                  <SidebarMenuBadge className="text-fail-ink">{failedChanges} failed</SidebarMenuBadge>
                )}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={s.screen === "insights"}
                  title="Insights (3)"
                  onClick={() => setScreen("insights")}
                >
                  <ChartColumn />
                  Insights
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        {/* Connection status sits at the bottom, out of the way until something is wrong. */}
        <ul className="grid gap-0.5 px-2 pb-1 text-[13px]" aria-label="Connections">
          {links.map((l) => (
            <li key={l.name} className="grid gap-0.5 pb-1">
              <div
                title={l.title}
                className={cn(
                  "flex h-6 items-center gap-2.5 text-sidebar-foreground/80",
                  l.state === "bad" && "text-fail-ink",
                )}
              >
                <Dot state={l.state} />
                <span className="truncate">{l.name}</span>
                <span className="sr-only">: {WORD[l.state]}</span>
              </div>
              {l.nodes.map((n) => (
                <NodeVitals key={n.name} n={n} named={l.nodes.length > 1} />
              ))}
            </li>
          ))}
        </ul>
        <SidebarSeparator className="mx-0" />
        <SidebarMenu>
          {s.update && (
            <SidebarMenuItem>
              <Button size="sm" className="w-full justify-start" disabled={s.update.busy} onClick={installUpdate}>
                <Download />
                {s.update.busy
                  ? "Updating…"
                  : s.update.failed
                    ? "Update failed, try again"
                    : `Update to ${s.update.version}`}
              </Button>
            </SidebarMenuItem>
          )}
          <SidebarMenuItem>
            <SidebarMenuButton isActive={s.screen === "settings"} onClick={() => openSettings()} title="Settings (⌘,)">
              <Settings />
              Settings
            </SidebarMenuButton>
            {/* The shortcuts are only useful if they can be found. */}
            <SidebarMenuAction
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
              onClick={() => setShortcutsOpen(true)}
            >
              <Keyboard />
            </SidebarMenuAction>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

function Header({ s, m, now }: { s: State; m: Model | null; now: number }) {
  const { state, isMobile } = useSidebar();
  const checked = s.data
    ? Math.max(0, s.data.github.checkedAt || 0, ...s.data.targets.map((T) => T.checkedAt || 0))
    : 0;
  return (
    // With the sidebar away, the title bar's traffic lights need the room on the left.
    <header
      data-tauri-drag-region
      className={cn(
        "flex h-12 shrink-0 items-center gap-2 border-b px-4",
        tauri && (state === "collapsed" || isMobile) && "pl-20",
      )}
    >
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <h1 className="text-sm font-medium">
        {{ now: "Now", prs: "Pull requests", insights: "Insights", settings: "Settings" }[s.screen]}
      </h1>
      <div className="ml-auto flex items-center gap-3">
        {/* How fresh the screen is: amber when a poll or two has been missed, red when it is plainly stale. */}
        {checked > 0 && (
          <span
            className={cn(
              "hidden text-xs sm:inline",
              now - checked > STALE_MS
                ? "font-medium text-fail-ink"
                : now - checked > 45_000
                  ? "text-run-ink"
                  : "text-muted-foreground",
            )}
          >
            updated {ago(checked, now)}
          </span>
        )}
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

function NowScreen({ s, m, now }: { s: State; m: Model; now: number }) {
  const nodeCount = m.targets.reduce((n, T) => n + T.nodes.length, 0);
  return (
    <>
      <Section title="Runners" note={nodeCount > 1 ? `${nodeCount} nodes` : undefined}>
        <Fleet m={m} now={now} />
      </Section>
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
          <CardContent className="grid gap-5">
            <Stats m={m} className="@2xl/main:grid-cols-5" />
            <Timeline m={m} now={now} />
          </CardContent>
        </Card>
      </Section>
      <Section title="Repos">
        <Repos m={m} now={now} />
      </Section>
    </>
  );
}

function QueuePane({ m, now, onClose }: { m: Model | null; now: number; onClose?: () => void }) {
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-5">
        <h2 className="text-sm font-semibold">Queue</h2>
        <span className="text-xs text-muted-foreground">{m ? queueSummary(m) : ""}</span>
        {onClose && (
          <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Hide the queue" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>
      <p className="px-5 py-3 text-xs text-muted-foreground">
        Oldest first. The time beside each push is when its first job should start, estimated from how long the jobs
        ahead usually take.
      </p>
      {m && <Queue m={m} now={now} />}
    </>
  );
}

export function App() {
  const s = useStore();
  const now = useNow(s.skew);
  const m = useMemo(
    () => (s.data ? buildModel(s.data, now, WINDOWS[s.windowKey], s.history) : null),
    [s.data, now, s.windowKey, s.history],
  );
  const wide = useMedia("(min-width: 1180px)");

  useEffect(() => {
    if (m) updateChrome(m);
  }, [m]);
  // Beside the dashboard on wide windows, a drawer over it on narrow ones (which starts closed).
  useEffect(() => {
    if (!wide) setQueueOpen(false, false);
  }, [wide]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Shortcuts never fire while typing or inside a dialog (the log has its own).
      const el = e.target as HTMLElement;
      if (el.closest?.("input, textarea, select, [role=dialog]")) return;
      if (e.key === "," && e.metaKey) {
        e.preventDefault();
        return openSettings();
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const rows = () => [...document.querySelectorAll<HTMLElement>("#content [data-row]")];
      switch (e.key.toLowerCase()) {
        case "1":
          return setScreen("now");
        case "2":
          return setScreen("prs");
        case "3":
          return setScreen("insights");
        case "q":
          return setQueueOpen(!s.queueOpen, wide);
        case "?":
          return setShortcutsOpen(true);
        case "/": {
          const box = document.querySelector<HTMLInputElement>("#content [data-search]");
          if (box) {
            e.preventDefault();
            box.focus();
          }
          return;
        }
        case "j":
        case "k": {
          // Move through the rows of the screen: pull requests, or repos.
          const all = rows();
          const at = all.indexOf(document.activeElement as HTMLElement);
          const next = all[e.key.toLowerCase() === "j" ? Math.min(all.length - 1, at + 1) : Math.max(0, at - 1)];
          next?.focus();
          next?.scrollIntoView({ block: "nearest" });
          return;
        }
        case "l": {
          // The first job with a log in the selected row (opening the row first if it is closed).
          const row = rows().find((r) => r === document.activeElement);
          if (!row) return;
          const logButton = () =>
            (row.closest("li") ?? row.nextElementSibling)?.querySelector<HTMLElement>("[data-log]");
          const ready = logButton();
          if (ready) return ready.click();
          if (row.getAttribute("aria-expanded") === "false") {
            row.click();
            requestAnimationFrame(() => logButton()?.click());
          }
          return;
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [s.queueOpen, wide]);

  const github = s.data?.github;
  const alerts = [
    s.serverDown && (
      <>
        The Pitwall server isn't running. Start it with <code className="font-mono">npm start</code>.
      </>
    ),
    s.configError,
    s.error,
    ...(m?.targets ?? [])
      .filter((T) => isStale(T.checkedAt, now))
      .map((T) => `${T.name} last answered ${ago(T.checkedAt ?? now, now)}. What you see is from then.`),
    github && (!github.ok && github.checkedAt ? github.error : github.warning),
  ].filter(Boolean);

  return (
    <TooltipProvider delayDuration={80}>
      <SidebarProvider className="h-svh" style={{ "--sidebar-width": "13rem" } as React.CSSProperties}>
        <AppSidebar s={s} m={m} now={now} />
        <SidebarInset className="min-w-0 overflow-hidden">
          <Header s={s} m={m} now={now} />
          <div className="flex min-h-0 flex-1">
            <div id="content" className="@container/main min-w-0 flex-1 overflow-y-auto">
              <div
                key={s.screen}
                className="screen-in mx-auto grid w-full max-w-[1160px] grid-cols-[minmax(0,1fr)] content-start gap-7 px-4 py-6 pb-16 sm:px-6"
              >
                {alerts.map((text, i) => (
                  <Alert key={i} variant="destructive">
                    <AlertDescription>{text}</AlertDescription>
                  </Alert>
                ))}
                {s.screen === "settings" ? (
                  <SettingsScreen m={m} />
                ) : s.screen === "insights" ? (
                  <Insights
                    bays={m?.targets.some((T) => T.ok) ? m.totalSlots : 0}
                    nodeMem={Math.max(0, ...(m?.targets.flatMap((T) => T.nodes.map((n) => n.mem)) ?? []))}
                  />
                ) : s.screen === "prs" ? (
                  m && <PullRequestsScreen m={m} now={now} />
                ) : (
                  m && <NowScreen s={s} m={m} now={now} />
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
                  <QueuePane m={m} now={now} onClose={() => setQueueOpen(false)} />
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
              <QueuePane m={m} now={now} />
            </SheetContent>
          </Sheet>
        )}
        <LogDialog />
        <ShortcutsDialog />
      </SidebarProvider>
    </TooltipProvider>
  );
}
