// The menu bar panel: the headline and Activity in a small window under the menu bar item.
// It does no polling of its own; the main window sends it the poller's state.

import "./index.css";
import "./theme";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { buildModel } from "../model.js";
import icon from "../icon.png";
import { Stats, Timeline, WINDOWS } from "./activity";
import { useNow } from "./app";
import { Legend } from "./bits";
import { Headline } from "./headline";
import type { PanelPayload } from "./store";
import type { Model } from "./types";

const { event, core, window: win, dpi } = window.__TAURI__;
const WIDTH = 420;

function Panel() {
  const [feed, setFeed] = useState<PanelPayload | null>(null);
  const now = useNow(feed?.skew ?? 0);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stop = event.listen("pitwall:panel", (e: { payload: PanelPayload }) => setFeed(e.payload));
    event.emit("pitwall:panel-ready"); // ask the main window for what it has now
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") win.getCurrentWindow().hide(); };
    document.addEventListener("keydown", onKey);
    return () => { stop.then((off: () => void) => off()); document.removeEventListener("keydown", onKey); };
  }, []);

  // The window is as tall as its content.
  const height = useRef(0);
  useLayoutEffect(() => {
    const h = Math.ceil(root.current?.getBoundingClientRect().height ?? 0);
    if (!h || h === height.current) return;
    height.current = h;
    win.getCurrentWindow().setSize(new dpi.LogicalSize(WIDTH, h)).catch(() => {});
  });

  const m = feed ? (buildModel(feed.data, now, WINDOWS[feed.windowKey]) as unknown as Model) : null;
  return (
    <div ref={root} className="grid gap-3 rounded-2xl border bg-background p-3.5" style={{ width: WIDTH }}>
      <header className="flex items-center gap-2 px-0.5 text-[13px]">
        <img src={icon} alt="" width={22} height={22} className="size-[22px]" />
        <b className="font-semibold">Pitwall</b>
        {feed && <span className="ml-auto text-xs text-muted-foreground">last {feed.windowKey}</span>}
      </header>
      {m ? (
        <>
          <Headline m={m} now={now} compact />
          <Card className="py-4"><CardContent className="grid gap-4 px-4"><Stats m={m} /><Timeline m={m} now={now} interactive={false} /></CardContent></Card>
        </>
      ) : (
        <p className="px-0.5 py-6 text-sm text-muted-foreground">Waiting for the main window…</p>
      )}
      <footer className="flex items-center justify-between gap-3 px-0.5">
        <Legend className="gap-2.5 text-[11px]" />
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => core.invoke("open_main")}>Open Pitwall</Button>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Panel />);
