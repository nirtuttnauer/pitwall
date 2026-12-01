// The menu bar panel: the bay timeline in a small window under the menu bar item.
// It does no polling of its own; the main window sends it the poller's state.

import "./index.css";
import "./theme";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Timeline, WINDOWS } from "./activity";
import { Legend } from "./bits";
import { changeName, followedChange, followedStatus } from "./changes";
import { useNow } from "./clock";
import { buildModel } from "./logic";
import type { PanelPayload } from "./store";
import { type Tauri, tauri } from "./tauri";

// This page only ever runs inside the desktop app.
const { event, core, window: win, dpi } = tauri as Tauri;
const WIDTH = 420;

function Panel() {
  const [feed, setFeed] = useState<PanelPayload | null>(null);
  const now = useNow(feed?.skew ?? 0);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stop = event.listen<PanelPayload>("pitwall:panel", (e) => setFeed(e.payload));
    event.emit("pitwall:panel-ready"); // ask the main window for what it has now
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") win.getCurrentWindow().hide();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      stop.then((off) => off());
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  // The window is as tall as its content.
  const height = useRef(0);
  useLayoutEffect(() => {
    const h = Math.ceil(root.current?.getBoundingClientRect().height ?? 0);
    if (!h || h === height.current) return;
    height.current = h;
    win
      .getCurrentWindow()
      .setSize(new dpi.LogicalSize(WIDTH, h))
      .catch(() => {});
  });

  const m = feed ? buildModel(feed.data, now, WINDOWS[feed.windowKey]) : null;
  const follow = m && feed ? followedChange(m, feed.followed) : null;
  return (
    <div ref={root} className="grid gap-3 rounded-2xl border bg-background p-3.5" style={{ width: WIDTH }}>
      {m && (
        <header className="flex items-baseline gap-2 px-1">
          <b className="text-2xl font-semibold tracking-tight tabular-nums">{m.loading ? "…" : m.queueCount}</b>
          <span className="text-sm text-muted-foreground">
            {m.queueCount === 1 ? "job in the queue" : "jobs in the queue"}
          </span>
        </header>
      )}
      {follow && m && (
        <div className="flex items-baseline gap-2 px-1 text-xs">
          <b className="shrink-0 font-semibold">
            {follow.repo} {changeName(follow)}
          </b>
          <span className="truncate text-muted-foreground">{follow.runs[0].title}</span>
          <span className="ml-auto shrink-0 font-medium">{followedStatus(m, follow, now)}</span>
        </div>
      )}
      {m ? (
        <Card className="py-4">
          <CardContent className="px-4">
            <Timeline m={m} now={now} interactive={false} />
          </CardContent>
        </Card>
      ) : (
        <p className="px-0.5 py-6 text-sm text-muted-foreground">Waiting for the main window…</p>
      )}
      <footer className="flex items-center justify-between gap-3 px-0.5">
        <Legend className="gap-2.5 text-[11px]" />
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => core.invoke("open_main")}>
          Open Pitwall
        </Button>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Panel />);
