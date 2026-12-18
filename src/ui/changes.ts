// Jobs grouped by the change that triggered them: a pull request, or a branch that was
// pushed to without one. Shared by the Pull requests screen, the menu bar and notifications;
// the grouping itself lives in src/changes.js, which the desk display reads too.

import { changeKey, changeName, groupChanges as groupJobs, rollup as rollupKinds } from "../changes.js";
import { approx } from "../format.js";
import type { Job, Model, QueueItem } from "./types";

export { changeKey, changeName };

export type RunKind = "running" | "queued" | "failure" | "success" | "cancelled";
/** One workflow run: the jobs a single push started. */
export interface Run {
  id: number;
  title: string;
  at: number;
  jobs: Job[];
  kind: RunKind;
}
export interface Change {
  key: string;
  repo: string;
  repoFull: string;
  branch: string;
  pr: number | null;
  runs: Run[];
}

/** A run's overall state: anything still moving wins, then failure, then success. */
export function rollup(jobs: Job[]): RunKind {
  return rollupKinds(jobs);
}

/** Newest change first; within a change, newest run first. */
export function groupChanges(jobs: Job[]): Change[] {
  return groupJobs(jobs) as Change[];
}

/**
 * When a waiting job should start, in words. The range comes from how quick and how slow
 * the jobs ahead of it have been; a narrow one is given as a single figure.
 */
/** short: just the time ("~8m", "40m–1h 17m"), for a column that is all start times. */
export function startsIn(
  q: Pick<QueueItem, "startsAt" | "startsLow" | "startsHigh" | "stalled">,
  now: number,
  allBusy: boolean,
  short = false,
) {
  // Runners are up but not being given jobs: any time would be a guess.
  if (q.stalled) return "stalled";
  const d = q.startsAt - now;
  // With every bay busy, a start "now" really means "whenever one finishes".
  if (d < 45e3) return allBusy ? "when a bay frees up" : "next up";
  const low = Math.max(60e3, q.startsLow - now),
    high = q.startsHigh - now;
  const time =
    high - low < 5 * 60e3 || approx(low) === approx(high) ? `~${approx(d)}` : `${approx(low)}–${approx(high)}`;
  return short ? time : `in ${time}`;
}

/** The followed pull request with its latest run, if it still has jobs GitHub lists. */
export function followedChange(m: Model, followed: string | null): Change | null {
  if (!followed) return null;
  return groupChanges(m.activeRepos.flatMap((r) => r.jobs)).find((c) => c.key === followed) ?? null;
}

/** Where the followed pull request stands, in a few words: for the menu bar and the panel. */
export function followedStatus(m: Model, c: Change, now: number): string {
  const run = c.runs[0];
  if (run.kind === "running") return "running";
  if (run.kind !== "queued") return { failure: "failed", success: "passed", cancelled: "cancelled" }[run.kind];
  // Its place among the waiting pushes, and when its first job should start.
  const queue = m.targets.flatMap((T) => T.queue.map((q) => ({ q, busy: T.runningCount >= T.slots })));
  // By when each push's first job starts: target order is not start order.
  const firstAt = new Map<typeof run.id, number>();
  for (const x of queue) firstAt.set(x.q.job.runId, Math.min(firstAt.get(x.q.job.runId) ?? Infinity, x.q.startsAt));
  const pushes = [...new Set(queue.map((x) => x.q.job.runId))].sort(
    (a, b) => (firstAt.get(a) ?? 0) - (firstAt.get(b) ?? 0),
  );
  const first = queue.filter((x) => x.q.job.runId === run.id).sort((a, b) => a.q.startsAt - b.q.startsAt)[0];
  const place = pushes.indexOf(run.id) + 1;
  return first ? `${place} of ${pushes.length} · ${startsIn(first.q, now, first.busy)}` : "waiting";
}
