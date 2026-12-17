// Jobs grouped by the change that triggered them: a pull request, or a branch that was
// pushed to without one. Shared by the Pull requests screen, the menu bar and notifications.

import { approx } from "../format.js";
import type { Job, Kind, Model, QueueItem } from "./types";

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
  const has = (k: Kind) => jobs.some((j) => j.kind === k);
  if (has("running")) return "running";
  if (has("queued")) return "queued";
  if (has("failure")) return "failure";
  return has("success") ? "success" : "cancelled";
}

export const changeKey = (j: { repoFull: string; pr?: number | null; branch: string }) =>
  `${j.repoFull}#${j.pr ?? `branch:${j.branch}`}`;

/** Newest change first; within a change, newest run first. */
export function groupChanges(jobs: Job[]): Change[] {
  const changes = new Map<string, Change>();
  const runs = new Map<string, Run>(); // by change and run id
  for (const j of jobs) {
    const key = changeKey(j);
    let c = changes.get(key);
    if (!c) {
      c = { key, repo: j.repo, repoFull: j.repoFull, branch: j.branch, pr: j.pr ?? null, runs: [] };
      changes.set(key, c);
    }
    const runKey = `${key}/${j.runId}`;
    let run = runs.get(runKey);
    if (!run) {
      run = { id: j.runId, title: j.title, at: Date.parse(j.createdAt), jobs: [], kind: "cancelled" };
      runs.set(runKey, run);
      c.runs.push(run);
    }
    run.jobs.push(j);
    run.at = Math.min(run.at, Date.parse(j.createdAt));
  }
  for (const c of changes.values()) {
    for (const r of c.runs) r.kind = rollup(r.jobs);
    c.runs.sort((a, b) => b.at - a.at);
  }
  return [...changes.values()].sort((a, b) => b.runs[0].at - a.runs[0].at);
}

export const changeName = (c: Change) => (c.pr ? `#${c.pr}` : c.branch);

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
