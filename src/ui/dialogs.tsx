// The failed-job log viewer.

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ExtLink } from "./bits";
import { closeLog, useStore } from "./store";

const LINE: Record<string, string> = {
  error: "bg-fail/10 font-semibold text-fail-ink shadow-[inset_3px_0_0_var(--fail)]",
  warning: "text-run-ink",
  command: "text-foreground",
  group: "pt-1.5 font-semibold text-foreground",
};

export function LogDialog() {
  const { log } = useStore();
  const firstError = useRef<HTMLSpanElement>(null);
  const ex = log?.excerpt;
  useEffect(() => { firstError.current?.scrollIntoView({ block: "center" }); }, [ex]);
  const note = "border-dashed px-5 py-2 text-xs text-muted-foreground";
  return (
    <Dialog open={!!log} onOpenChange={(open) => { if (!open) closeLog(); }}>
      <DialogContent className="flex h-[min(760px,calc(100vh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[980px]">
        <DialogHeader className="flex-row items-center gap-3 border-b py-3.5 pr-14 pl-5">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-[15px]">{log?.title ?? "Job log"}</DialogTitle>
            <DialogDescription className="truncate text-xs">{log?.sub}</DialogDescription>
          </div>
          {log && <Button asChild variant="outline" size="sm"><ExtLink href={log.url} className="hover:no-underline">Open on GitHub</ExtLink></Button>}
        </DialogHeader>
        <div className="selectable flex-1 overflow-auto bg-muted/50">
          {log?.error ? <p className="px-5 py-7 text-sm text-muted-foreground">{log.error}</p>
            : !ex ? <p className="px-5 py-7 text-sm text-muted-foreground">Loading the log…</p>
            : !ex.lines.length ? <p className="px-5 py-7 text-sm text-muted-foreground">The log is empty.</p>
            : (
              <>
                {ex.skipped > 0 && <div className={cn(note, "border-b")}>{ex.skipped.toLocaleString()} earlier lines not shown</div>}
                <pre className="min-w-max py-3 font-mono text-xs leading-[1.55]">
                  {ex.lines.map((l, i) => <span key={i} ref={i === ex.firstError ? firstError : undefined} className={cn("block px-5 whitespace-pre text-muted-foreground", LINE[l.kind])}>{l.text || " "}</span>)}
                </pre>
                {ex.cut > 0 && <div className={cn(note, "border-t")}>{ex.cut.toLocaleString()} later lines not shown</div>}
              </>
            )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
