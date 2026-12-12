// The sidebar: the screens, then at the bottom the connections with each node's vitals,
// an update when there is one, and Settings.

import { Activity, ChartColumn, Download, GitPullRequest, History, Keyboard, Puzzle, Settings, X } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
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
import { usePluginPages } from "./plugins";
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
  const pages = usePluginPages();
  const pageGroups: [string, typeof pages][] = [];
  for (const p of pages) {
    const name = p.group ?? p.plugin;
    const at = pageGroups.find(([g]) => g === name);
    if (at) at[1].push(p);
    else pageGroups.push([name, [p]]);
  }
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
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={s.screen === "replay"}
                  title="Replay (4)"
                  onClick={go(() => setScreen("replay"))}
                >
                  <History />
                  Replay
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {/* Pages plugins added, grouped under each plugin's heading. */}
        {pageGroups.map(([group, list]) => (
          <SidebarGroup key={group} className="pt-0">
            <SidebarGroupLabel>{group}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {list.map((p) => {
                  const key = pages.indexOf(p) + 5;
                  return (
                    <SidebarMenuItem key={p.screen}>
                      <SidebarMenuButton
                        isActive={s.screen === p.screen}
                        title={key <= 9 ? `${p.title} (${key})` : p.title}
                        onClick={go(() => setScreen(p.screen))}
                      >
                        {p.icon.length ? (
                          // Drawn like the built-in icons: 24-unit paths stroked in the text colour.
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            {p.icon.map((d) => (
                              <path key={d} d={d} />
                            ))}
                          </svg>
                        ) : (
                          <Puzzle />
                        )}
                        <span className="truncate">{p.title}</span>
                      </SidebarMenuButton>
                      {p.badge && <SidebarMenuBadge>{p.badge}</SidebarMenuBadge>}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        {/* Connection status sits at the bottom, out of the way until something is wrong. */}
        <ul className="grid gap-0.5 pb-1 text-[13px]" aria-label="Connections">
          {links.map((l) => {
            const status = (
              <div
                title={l.title}
                className={cn(
                  "flex h-6 items-center gap-2 text-sidebar-foreground/80",
                  l.state === "bad" && "text-sidebar-foreground/70",
                )}
              >
                {/* The dot sits where the screens above have their icons, so the names line up with theirs. */}
                <span className="flex size-4 shrink-0 items-center justify-center">
                  <Dot state={l.state} />
                </span>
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
            const here = s.screen === "machine" && (s.machine ?? m?.targets[0]?.id) === target;
            // A target and its nodes are the way to its machine health page, and look like the screens above when open.
            return (
              <li key={l.name}>
                {target ? (
                  <button
                    type="button"
                    title={`${l.title}. Open machine health`}
                    aria-current={here ? "page" : undefined}
                    data-active={here}
                    onClick={go(() => openMachine(target))}
                    className="grid w-full gap-0.5 rounded-md px-2 py-1.5 text-left ring-sidebar-ring outline-hidden transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground data-[active=true]:[&>div:first-child]:font-medium"
                  >
                    {status}
                    {l.nodes.map((n) => (
                      <NodeVitals key={n.name} n={n} named={l.nodes.length > 1} />
                    ))}
                  </button>
                ) : (
                  <div className="px-2">{status}</div>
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
