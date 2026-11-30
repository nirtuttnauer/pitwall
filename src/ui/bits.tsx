// Small pieces every screen uses: status badges, external links, job action buttons.

import type { ComponentProps, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { KIND_LABEL } from "../model.js";
import { act, openExternal, openLog, useStore } from "./store";
import type { Job, Kind } from "./types";

export const label = (k: Kind): string => (KIND_LABEL as Record<Kind, string>)[k];

/** Solid fills for timeline bars, strips and legends. Status never rides on colour alone: each has a label nearby. */
export const KIND_FILL: Record<Kind, string> = {
  success: "bg-pass",
  failure: "bg-fail",
  running: "bg-run",
  cancelled: "bg-idle/50",
  skipped: "bg-idle/50",
  queued: "ring-1 ring-inset ring-idle",
};

const KIND_BADGE: Record<Kind, string> = {
  success: "border-transparent bg-pass/15 text-pass-ink",
  failure: "border-transparent bg-fail/15 text-fail-ink",
  running: "border-transparent bg-run/15 text-run-ink",
  cancelled: "text-muted-foreground",
  skipped: "text-muted-foreground",
  queued: "text-muted-foreground",
};

export function StatusBadge({ kind, className }: { kind: Kind; className?: string }) {
  return <Badge variant="outline" className={cn(KIND_BADGE[kind], className)}>{label(kind)}</Badge>;
}

/** A link to github.com that opens in the default browser, also from inside the app. */
export function ExtLink({ href, className, children, ...rest }: ComponentProps<"a"> & { href: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn("underline-offset-4 hover:underline", className)}
      onClick={(e) => { e.stopPropagation(); openExternal(e, href); }} {...rest}>
      {children}
    </a>
  );
}

const ACT_LABEL = { rerunJob: "Re-run", cancelRun: "Cancel run", log: "Log" };

export function ActionButton({ action, job, className }: { action: keyof typeof ACT_LABEL; job: Job; className?: string }) {
  const { pending, armed } = useStore();
  const id = action === "cancelRun" ? job.runId : job.id;
  const key = `${action}:${id}`;
  if (pending[key]) return <span className="text-xs whitespace-nowrap text-muted-foreground">{pending[key]}</span>;
  const isArmed = armed === key;
  return (
    <Button size="xs" variant={isArmed ? "destructive" : "outline"} className={className}
      onClick={(e) => { e.stopPropagation(); if (action === "log") openLog(job); else act(action, job.repoFull, id); }}>
      {isArmed ? "Really cancel?" : ACT_LABEL[action]}
    </Button>
  );
}

export function JobActions({ job }: { job: Job }) {
  if (job.kind === "failure") return <><ActionButton action="log" job={job} /><ActionButton action="rerunJob" job={job} /></>;
  if (job.kind === "cancelled") return <ActionButton action="rerunJob" job={job} />;
  if (job.kind === "running" || job.kind === "queued") return <ActionButton action="cancelRun" job={job} />;
  return null;
}

/** A section: a heading above its content, the same on every screen. */
export function Section({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex min-h-7 items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
        {action && <div className="ml-auto flex items-center gap-3">{action}</div>}
      </div>
      {children}
    </section>
  );
}

export function Legend({ className }: { className?: string }) {
  const kinds: Kind[] = ["success", "failure", "cancelled", "running"];
  return (
    <div className={cn("flex gap-3 text-xs text-muted-foreground", className)} aria-hidden="true">
      {kinds.map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5"><i className={cn("size-2.5 rounded-[3px]", KIND_FILL[k])} />{label(k)}</span>
      ))}
    </div>
  );
}
