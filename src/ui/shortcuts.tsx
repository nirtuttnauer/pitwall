// Keyboard shortcuts: the handler behind them, and the list shown by "?".

import { Fragment, useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { pluginPages, usePluginPages } from "./plugins";
import { openSettings, setQueueOpen, setScreen, setShortcutsOpen, useStore } from "./store";

/** The modifier key for shortcuts: ⌘ on a Mac, Ctrl elsewhere (the browser version runs anywhere). */
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? "⌘" : "Ctrl";

const SHORTCUTS: [string, string][] = [
  ["1 2 3 4", "Now, Pull requests, Insights, Replay"],
  [`${MOD}+,`, "Settings"],
  ["Q", "Show or hide the queue"],
  ["/", "Search (pull requests, or the open log)"],
  ["J K", "Next and previous row"],
  ["Enter", "Open or close the selected row"],
  ["L", "Open the log of the selected row's first job"],
  ["Enter, Shift+Enter", "In a log search: next and previous match"],
  ["N P", "In a log: next and previous error"],
  ["W", "In a log: wrap long lines"],
  ["Space", "In Replay: play or pause"],
  ["← →", "In Replay: a minute back or on (with Shift, ten)"],
  [`${MOD}+B`, "Show or hide the sidebar"],
  ["?", "This list"],
];

export function ShortcutsDialog() {
  const shortcutsOpen = useStore((s) => s.shortcutsOpen);
  const pages = usePluginPages().slice(0, 5);
  const list: [string, string][] = pages.length
    ? [
        SHORTCUTS[0],
        [pages.map((_, i) => String(i + 5)).join(" "), pages.map((p) => p.title).join(", ")],
        ...SHORTCUTS.slice(1),
      ]
    : SHORTCUTS;
  return (
    <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>They work whenever you are not typing in a field.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-sm">
          {list.map(([keys, what]) => (
            <Fragment key={keys}>
              <dt className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                {keys.split(/(, | )/).map((k, i) =>
                  k === " " || k === ", " ? (
                    <span key={i} className="text-xs text-muted-foreground">
                      {k === ", " ? "or" : ""}
                    </span>
                  ) : (
                    <kbd
                      key={i}
                      className="min-w-5 rounded border bg-muted px-1.5 text-center font-mono text-[11px] leading-5 text-muted-foreground"
                    >
                      {k}
                    </kbd>
                  ),
                )}
              </dt>
              <dd>{what}</dd>
            </Fragment>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

/** Listen for the app's shortcuts. `wide` says whether the queue sits beside the page (and so is remembered). */
export function useShortcuts(queueOpen: boolean, wide: boolean) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Shortcuts never fire while typing or inside a dialog (the log has its own).
      const el = e.target as HTMLElement;
      if (el.closest?.("input, textarea, select, [role=dialog]")) return;
      if (e.key === "," && (isMac ? e.metaKey : e.ctrlKey)) {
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
        case "4":
          return setScreen("replay");
        case "5":
        case "6":
        case "7":
        case "8":
        case "9": {
          // Plugins' pages follow the built-in screens, in the sidebar's order.
          const p = pluginPages()[Number(e.key) - 5];
          if (p) setScreen(p.screen);
          return;
        }
        case "q":
          return setQueueOpen(!queueOpen, wide);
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
  }, [queueOpen, wide]);
}
