// Small pieces every screen uses: status badges, external links, job action buttons.

import { Check, CircleAlert, CircleStop, LoaderCircle, RotateCw, ScrollText, X } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { KIND_LABEL } from "../model.js";
import { REASON_LABEL, type Reason as Why } from "./logic";
import { act, openExternal, openLog, openPullRequest, useStore } from "./store";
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

/** The text tone for a state's word. Waiting and cancelled stay neutral. */
export const KIND_INK: Record<Kind, string> = {
  running: "text-run-ink",
  failure: "text-fail-ink",
  success: "text-pass-ink",
  queued: "text-foreground/80",
  cancelled: "text-muted-foreground",
  skipped: "text-muted-foreground",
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
  return (
    <Badge variant="outline" className={cn(KIND_BADGE[kind], className)}>
      {label(kind)}
    </Badge>
  );
}

/** A link to github.com that opens in the default browser, also from inside the app. */
export function ExtLink({ href, className, children, ...rest }: ComponentProps<"a"> & { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn("underline-offset-4 hover:underline", className)}
      onClick={(e) => {
        e.stopPropagation();
        openExternal(e, href);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

const ACT_LABEL = { rerunJob: "Re-run", rerunFailed: "Re-run failed", cancelRun: "Cancel run", log: "Log" };

const ACT_ICON = { log: ScrollText, cancelRun: CircleStop, rerunJob: RotateCw, rerunFailed: RotateCw };

/** icon: draw it as a quiet icon button (its name is in the tooltip); a cancel waiting for its second click still spells itself out. */
export function ActionButton({
  action,
  job,
  className,
  icon,
}: {
  action: keyof typeof ACT_LABEL;
  job: Job;
  className?: string;
  icon?: boolean;
}) {
  const id = action === "cancelRun" || action === "rerunFailed" ? job.runId : job.id; // these two act on the whole run
  const key = `${action}:${id}`;
  const pendingLabel = useStore((s) => s.pending[key]);
  const isArmed = useStore((s) => s.armed === key);
  if (pendingLabel) return <span className="text-xs whitespace-nowrap text-muted-foreground">{pendingLabel}</span>;
  const text = isArmed ? "Really cancel?" : action === "log" && job.kind === "running" ? "Live log" : ACT_LABEL[action];
  const run = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (action === "log") openLog(job);
    else act(action, job.repoFull, id);
  };
  if (icon && !isArmed) {
    const Icon = ACT_ICON[action];
    return (
      <Button
        size="icon-sm"
        variant="ghost"
        className={cn("text-muted-foreground", className)}
        aria-label={text}
        title={text}
        data-log={action === "log" || undefined}
        onClick={run}
      >
        <Icon />
      </Button>
    );
  }
  return (
    <Button
      size="xs"
      variant={isArmed ? "destructive" : "outline"}
      className={className}
      data-armed={isArmed || undefined}
      data-log={action === "log" || undefined}
      onClick={run}
    >
      {text}
    </Button>
  );
}

export function JobActions({ job }: { job: Job }) {
  // A log exists for any job that got a runner and has finished.
  const log = job.startedAt && job.completedAt ? <ActionButton action="log" job={job} /> : null;
  if (job.kind === "failure" || job.kind === "cancelled")
    return (
      <>
        {log}
        <ActionButton action="rerunJob" job={job} />
      </>
    );
  if (job.kind === "success") return log;
  if (job.kind === "running")
    return (
      <>
        {job.runner && <ActionButton action="log" job={job} />}
        <ActionButton action="cancelRun" job={job} />
      </>
    );
  if (job.kind === "queued") return <ActionButton action="cancelRun" job={job} />;
  return null;
}

/** Why a failed job failed, when Pitwall can tell: runner starved, flaky, or broken. */
export function Reason({ job }: { job: Job }) {
  const why = useStore((s) => s.reasons[job.id]);
  if (!why) return null;
  const TITLE: Record<Why, string> = {
    starved: "The host was overloaded or k3s restarted while this ran",
    flaky: "The same job passed on the same commit",
    broken: "It failed at the same step on the commit before, too",
  };
  return (
    <span
      title={TITLE[why]}
      className="shrink-0 rounded-md border px-1.5 text-[11px] leading-[18px] text-muted-foreground"
    >
      {REASON_LABEL[why]}
    </span>
  );
}

/** The key that focuses a search field, shown inside it while it is empty. */
export function KeyHint({ show, className }: { show: boolean; className?: string }) {
  if (!show) return null;
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a kbd takes no focus; the hint is decoration beside a labelled field
    <kbd
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border bg-muted px-1 font-mono text-[10px] leading-4 text-muted-foreground",
        className,
      )}
    >
      /
    </kbd>
  );
}

/** A job's pull request (or branch) as a small link that opens its row on the Pull requests screen. */
export function ChangeChip({ job, className }: { job: Job; className?: string }) {
  return (
    <button
      type="button"
      title="Open on the Pull requests screen"
      onClick={(e) => {
        e.stopPropagation();
        openPullRequest(job);
      }}
      className={cn(
        "max-w-full shrink truncate rounded-md px-1 py-px font-mono text-xs text-muted-foreground underline-offset-4 hover:bg-accent hover:text-foreground hover:underline",
        className,
      )}
    >
      {job.pr ? `#${job.pr}` : job.branch}
    </button>
  );
}

/** The Pitwall helmet as a one-colour silhouette; it takes the text colour. */
export function Helmet({ className }: { className?: string }) {
  return (
    <svg viewBox="226 246 624 528" className={className} fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d="M300 700C255 660 238 580 240 500C244 360 360 262 506 260C640 258 744 322 786 420C806 466 808 510 802 548C798 580 806 604 820 628C840 664 836 716 800 742C776 758 744 764 712 762C600 748 470 728 380 716C344 711 318 708 300 700ZM534 414C528 422 528 440 530 462L536 522C542 550 566 566 600 568L790 566C798 520 792 448 768 426C712 392 620 388 534 414Z" />
    </svg>
  );
}

/** A section: a heading above its content, the same on every screen. */
export function Section({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex min-h-7 items-baseline gap-2.5">
        <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
        {action && <div className="ml-auto flex items-center gap-3 self-center">{action}</div>}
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
        <span key={k} className="inline-flex items-center gap-1.5">
          <i className={cn("size-2.5 rounded-[3px]", KIND_FILL[k])} />
          {label(k)}
        </span>
      ))}
    </div>
  );
}

/**
 * A calm note above a section: a coloured dot, one line that says what is going on, and an
 * optional quieter line under it. Colour stays in the dot and a faint border, so a problem
 * reads as information to act on, not an alarm.
 */
export function Notice({
  tone = "info",
  title,
  detail,
  pulse,
  className,
}: {
  tone?: "info" | "warn" | "bad";
  title: ReactNode;
  detail?: ReactNode;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <div
      role={tone === "info" ? "status" : "alert"}
      className={cn(
        "flex items-start gap-3 rounded-lg border bg-card px-4 py-3 text-sm",
        tone === "warn" && "border-run/35 bg-run/5",
        tone === "bad" && "border-fail/30",
        className,
      )}
    >
      <i
        aria-hidden="true"
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          tone === "warn" ? "bg-run" : tone === "bad" ? "bg-fail" : "bg-idle",
          pulse && "animate-pulse",
        )}
      />
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        {detail && <div className="mt-0.5 text-xs break-words text-muted-foreground">{detail}</div>}
      </div>
    </div>
  );
}

/**
 * A strip of many small controls (a timeline lane) is one tab stop: the arrow keys, Home and End
 * move along it. Mark each strip with data-lane and give it onKeyDown={moveInLane}.
 */
export function useLanes(ref: RefObject<HTMLElement | null>, key?: unknown) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: caller supplies key when lane items change
  useEffect(() => {
    for (const lane of ref.current?.querySelectorAll<HTMLElement>("[data-lane]") ?? []) {
      const items = [...lane.querySelectorAll<HTMLElement>("a, button")];
      // The one last moved to keeps the stop; otherwise the latest job, at the right.
      const keep = items.find((i) => i.dataset.current === "true") ?? items[items.length - 1];
      for (const i of items) i.tabIndex = i === keep ? 0 : -1;
    }
  }, [key]);
}
export function moveInLane(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("a, button")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[
    e.key
  ];
  if (at < 0 || to === undefined) return;
  e.preventDefault();
  const next = items[Math.max(0, Math.min(items.length - 1, to))];
  for (const i of items) {
    i.tabIndex = i === next ? 0 : -1;
    i.dataset.current = String(i === next);
  }
  next.focus();
}

/** "Bay 3", "Bays 2–6", or "Bays 1, 3": free bays named as briefly as they can be. */
export function bayNames(list: number[]) {
  if (list.length === 1) return `Bay ${list[0]}`;
  const run = list.every((x, k) => k === 0 || x === list[k - 1] + 1);
  return run ? `Bays ${list[0]}–${list.at(-1)}` : `Bays ${list.join(", ")}`;
}

/** Copy text to the clipboard with a transient `copied` flag that cleans up its timer on unmount. */
export function useCopy(ms = 1500) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(
    async (text: string) => {
      if (!navigator.clipboard) return false;
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), ms);
        return true;
      } catch {
        return false;
      }
    },
    [ms],
  );
  return { copied, copy };
}

/** Labeled text input with hint or validation error underneath. */
export function Field({
  id,
  name,
  hint,
  error,
  ...input
}: { id: string; name: string; hint: ReactNode; error?: string } & ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{name}</Label>
      <Input id={id} aria-invalid={!!error} spellCheck={false} autoCapitalize="off" {...input} />
      <p className={cn("text-xs leading-snug", error ? "text-fail-ink" : "text-muted-foreground")}>{error ?? hint}</p>
    </div>
  );
}

/** Streaming status card for long-running server commands (repo changes, host runner setup). */
export function CommandProgress({
  status,
  title,
  lines,
  result,
  showResult = true,
  emptyLine,
  highlightLast = false,
  onDismiss,
}: {
  status: "running" | "ok" | "failed";
  title: ReactNode;
  lines: string[];
  result?: string;
  showResult?: boolean;
  emptyLine?: string;
  highlightLast?: boolean;
  onDismiss: () => void;
}) {
  return (
    <div
      className={cn(
        "rounded-md border px-3.5 py-3 text-sm",
        status === "failed" && "border-fail/50 bg-fail/5",
        status === "ok" && "border-pass/50 bg-pass/5",
      )}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 font-medium">
        {status === "running" && <LoaderCircle className="size-4 animate-spin text-run-ink" />}
        {status === "ok" && <Check className="size-4 text-pass-ink" />}
        {status === "failed" && <CircleAlert className="size-4 text-fail-ink" />}
        <span className="min-w-0 flex-1 truncate">
          {title}
          {status === "failed" && " failed"}
        </span>
        {status !== "running" && (
          <Button variant="ghost" size="icon-xs" onClick={onDismiss} aria-label="Dismiss">
            <X />
          </Button>
        )}
      </div>
      {(lines.length > 0 || (status === "running" && emptyLine)) && (
        <ol className="mt-2 grid gap-0.5 font-mono text-xs text-muted-foreground">
          {lines.map((l, i) => (
            <li
              key={i}
              className={cn(highlightLast && i === lines.length - 1 && status === "running" && "text-foreground")}
            >
              {l}
            </li>
          ))}
          {status === "running" && !lines.length && emptyLine && <li>{emptyLine}</li>}
        </ol>
      )}
      {showResult && result && (
        <p className={cn("mt-2 text-[13px] break-words", status === "failed" ? "text-fail-ink" : "text-foreground")}>
          {result}
        </p>
      )}
    </div>
  );
}
