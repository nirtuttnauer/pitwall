// Who is behind a job: a small chip for bots and AI agents (people go untagged, they are the
// usual case), and the wall's filter for showing only one kind of author.

import { Bot, Sparkles, Users } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { AUTHOR_KINDS, AUTHOR_LABEL } from "../authors.js";
import { setAuthorFilter } from "./store";
import type { Author, AuthorFilter, AuthorKind, Job, Model } from "./types";

const ICON: Record<AuthorKind, typeof Bot> = { human: Users, bot: Bot, agent: Sparkles };

function chipTitle(a: Author) {
  if (a.kind === "bot") return `Started by a bot (${a.login})`;
  return a.login && a.login.toLowerCase() !== a.name.toLowerCase() && !/\[bot\]$/.test(a.login)
    ? `Pushed by the AI agent ${a.name}, as ${a.login}`
    : `Started by the AI agent ${a.name}`;
}

/**
 * "✦ Claude" or "🤖 Dependabot" beside a job; nothing for a person. `compact` keeps just the icon,
 * for narrow rows like the queue's where the name would crowd out the branch.
 */
export function AuthorChip({ job, className, compact }: { job: Job; className?: string; compact?: boolean }) {
  const a = job.author;
  if (!a || a.kind === "human") return null;
  const Icon = ICON[a.kind];
  return (
    <span
      title={chipTitle(a)}
      data-author={a.kind}
      className={cn(
        "inline-flex max-w-[9rem] shrink-0 items-center gap-1 rounded-md py-px text-[11px] font-medium leading-4",
        compact ? "px-1" : "px-1.5",
        a.kind === "agent"
          ? "bg-foreground/[0.07] text-foreground/85 ring-1 ring-foreground/10 ring-inset"
          : "bg-secondary text-muted-foreground",
        className,
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      <span className={compact ? "sr-only" : "truncate"}>{a.name}</span>
    </span>
  );
}

const OPTIONS: { value: AuthorFilter; label: string; icon?: typeof Bot }[] = [
  { value: "all", label: "Everyone" },
  // The kinds and their names come from the shared author model (plain JS, hence the cast).
  ...(AUTHOR_KINDS as AuthorKind[]).map((value) => ({ value, label: AUTHOR_LABEL[value], icon: ICON[value] })),
];

/**
 * Everyone / People / Bots / Agents. Shown only when the jobs on the wall include a bot or an
 * agent (or a filter is already on, so it can always be turned off again). A kind with no jobs
 * on the wall is left out rather than offered at 0, and Everyone carries no count: it is the
 * sum of the others, and a fourth number only made the row harder to read.
 */
export function AuthorFilterControl({ m, value }: { m: Model; value: AuthorFilter }) {
  const others = m.authors.bot + m.authors.agent;
  if (!others && value === "all") return null;
  const count = (k: AuthorFilter) => (k === "all" ? m.authors.human + others : m.authors[k]);
  const named = (k: AuthorFilter) =>
    m.authors.names
      .filter((n) => n.kind === k)
      .map((n) => n.name)
      .join(", ");
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={value}
      onValueChange={(v) => {
        if (v) setAuthorFilter(v as AuthorFilter);
      }}
      aria-label="Whose jobs to show"
    >
      {OPTIONS.filter(({ value: v }) => v === "all" || v === value || count(v) > 0).map(
        ({ value: v, label, icon: Icon }) => (
          <ToggleGroupItem
            key={v}
            value={v}
            className="h-7 gap-1.5 px-2.5 text-xs font-normal data-[state=on]:font-medium"
            aria-label={label}
            title={
              v === "all"
                ? "Everyone's jobs"
                : v === "agent"
                  ? `Only jobs by AI coding agents${named(v) ? ` (${named(v)})` : ""}`
                  : v === "bot"
                    ? `Only jobs started by bots${named(v) ? ` (${named(v)})` : ""}`
                    : "Only jobs started by people"
            }
          >
            {Icon && <Icon className="size-3.5 opacity-70" aria-hidden="true" />}
            <span className={cn(Icon && "hidden @3xl/main:inline lg:inline")}>{label}</span>
            {v !== "all" && <span className="text-[11px] text-muted-foreground tabular-nums">{count(v)}</span>}
          </ToggleGroupItem>
        ),
      )}
    </ToggleGroup>
  );
}
