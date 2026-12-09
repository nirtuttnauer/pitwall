// The sidebar: the screens, then at the bottom the connections with each node's vitals,
// an update when there is one, and Settings.

import { Activity, ChartColumn, Download, GitPullRequest, Keyboard, Server, Settings, X } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { ago } from "../format.js";
import { slideOutAfter } from "../layout.js";
import { Helmet } from "./bits";
import { groupChanges } from "./changes";
import { isStale } from "./clock";
import { NodeVitals } from "./runners";
import { MOD } from "./shortcuts";
import { installUpdate, openMachine, openSettings, type State, setScreen, setShortcutsOpen, tauri } from "./store";
import type { Model } from "./types";

/** A connection's state, by shape as well as colour: a filled dot, a hollow ring while connecting, a ring with a slash when down. */
function Dot({ state }: { state: "ok" | "bad" | "wait" }) {
  return (
    <i
      aria-hidden="true"
      className={cn(
        "relative size-2 shrink-0 rounded-full",
        state === "ok" && "bg-pass",
        state === "wait" && "animate-pulse ring-[1.5px] ring-idle ring-inset",
        state === "bad" &&
          "ring-[1.5px] ring-fail ring-inset after:absolute after:top-1/2 after:left-[-1px] after:h-[1.5px] after:w-[10px] after:-rotate-45 after:bg-fail",
      )}
    />
  );
}
const WORD = { ok: "connected", bad: "not reachable", wait: "connecting" };

export function AppSidebar({ s, m, now }: { s: State; m: Model | null; now: number }) {
  const github = s.data?.github;
  // On a narrow window the sidebar slides out over the page; choosing where to go puts it away.
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const go = (to: () => void) => () => {
    to();
    setOpenMobile(slideOutAfter(openMobile, "navigate"));
  };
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
        target: T.id,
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
            target: null,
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
          {/* Sliding over the page, it carries its own way out besides Escape and the page behind it. */}
          {isMobile && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="-mr-1 ml-auto text-muted-foreground"
              aria-label="Hide the sidebar"
              onClick={() => setOpenMobile(slideOutAfter(openMobile, "dismiss"))}
            >
              <X />
            </Button>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton isActive={s.screen === "now"} title="Now (1)" onClick={go(() => setScreen("now"))}>
                  <Activity />
                  Now
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={s.screen === "prs"}
                  title="Pull requests (2)"
                  onClick={go(() => setScreen("prs"))}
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
                  onClick={go(() => setScreen("insights"))}
                >
                  <ChartColumn />
                  Insights
                </SidebarMenuButton>
              </SidebarMenuItem>
              {/* The machine page is a screen of its own, not only a place the connections below lead to. */}
              {/* Kept in place while loading, so the list does not shift once the targets are known. */}
              {(!m || m.targets.length > 0) && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={s.screen === "machine"}
                    title="Machine health (4)"
                    onClick={go(() => setScreen("machine"))}
                  >
                    <Server />
                    Machine health
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        {/* Connection status sits at the bottom, out of the way until something is wrong. */}
        <ul className="grid gap-0.5 px-2 pb-1 text-[13px]" aria-label="Connections">
          {links.map((l) => {
            const status = (
              <div
                title={l.title}
                className={cn(
                  "flex h-6 items-center gap-2.5 text-sidebar-foreground/80",
                  l.state === "bad" && "text-sidebar-foreground/70",
                )}
              >
                <Dot state={l.state} />
                <span className="truncate">{l.name}</span>
                {/* Trouble is spelled out; "connected" is the quiet default and only read aloud. */}
                {l.state === "ok" ? (
                  <span className="sr-only">: {WORD[l.state]}</span>
                ) : (
                  <span
                    className={cn(
                      "ml-auto shrink-0 text-[11px]",
                      l.state === "bad" ? "text-fail-ink" : "text-sidebar-foreground/60",
                    )}
                  >
                    <span className="sr-only">: </span>
                    {WORD[l.state]}
                  </span>
                )}
              </div>
            );
            const target = l.target;
            // A target and its nodes open its machine health page.
            return (
              <li key={l.name} className="grid gap-0.5 pb-1">
                {target ? (
                  <button
                    type="button"
                    title={`${l.title}. Open machine health`}
                    aria-current={
                      s.screen === "machine" && (s.machine ?? m?.targets[0]?.id) === target ? "page" : undefined
                    }
                    onClick={go(() => openMachine(target))}
                    className={cn(
                      "-mx-1.5 grid gap-0.5 rounded-md px-1.5 pb-1 text-left outline-hidden transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                      s.screen === "machine" &&
                        (s.machine ?? m?.targets[0]?.id) === target &&
                        "bg-sidebar-accent text-sidebar-accent-foreground",
                    )}
                  >
                    {status}
                    {l.nodes.map((n) => (
                      <NodeVitals key={n.name} n={n} named={l.nodes.length > 1} />
                    ))}
                  </button>
                ) : (
                  status
                )}
              </li>
            );
          })}
        </ul>
        <SidebarSeparator className="mx-0" />
        <SidebarMenu>
          {s.update && (
            <SidebarMenuItem>
              {tauri ? (
                <Button size="sm" className="w-full justify-start" disabled={s.update.busy} onClick={installUpdate}>
                  <Download />
                  {s.update.busy
                    ? "Updating…"
                    : s.update.failed
                      ? "Update failed, try again"
                      : `Update to ${s.update.version}`}
                </Button>
              ) : (
                // The browser version can't update itself: Settings says how, and links the release.
                <Button size="sm" className="w-full justify-start" onClick={go(() => openSettings())}>
                  <Download />
                  {`Pitwall ${s.update.version} is out`}
                </Button>
              )}
            </SidebarMenuItem>
          )}
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={s.screen === "settings"}
              onClick={go(() => openSettings())}
              title={`Settings (${MOD},)`}
            >
              <Settings />
              Settings
            </SidebarMenuButton>
            {/* The shortcuts are only useful if they can be found. */}
            <SidebarMenuAction
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
              onClick={go(() => setShortcutsOpen(true))}
            >
              <Keyboard />
            </SidebarMenuAction>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
