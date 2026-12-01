// Notifications (desktop app only): one per job that finishes while the app watches it run,
// and one per run for the followed pull request. History never notifies.

import { dur } from "../../format.js";
import { kind, runMs, stepInfo } from "../../model.js";
import { changeName, groupChanges } from "../changes";
import { failureReasons, REASON_LABEL } from "../logic";
import { tauri } from "../tauri";
import type { HistoryRecord, Job, RawState } from "../types";
import { state } from "./state";

const lastKind = new Map<number, string>(); // job id -> kind at the previous poll
let notifyReady = false;

export async function setupNotifications() {
  if (!tauri) return;
  try {
    let granted = await tauri.core.invoke("plugin:notification|is_permission_granted");
    if (!granted) granted = (await tauri.core.invoke("plugin:notification|request_permission")) === "granted";
    notifyReady = !!granted;
  } catch {
    notifyReady = false;
  }
}

let followedWas: string | null = null; // "<run id>:<state>" of the followed pull request at the previous poll

export function notifyFinished(data: RawState) {
  if (!tauri || !data.github.checkedAt) return;
  const first = lastKind.size === 0;
  const { invoke } = tauri.core;
  const notify = (title: string, body: string) =>
    invoke("plugin:notification|notify", { options: { title, body } }).catch(() => {});

  // The followed pull request gets one notification for its whole run, not one per job.
  const all = Object.entries(data.jobs).flatMap(([full, jobs]) =>
    jobs.map((j) => ({ ...j, repoFull: full, repo: full.split("/")[1], kind: kind(j) }) as Job),
  );
  const followed = state.followed ? groupChanges(all).find((c) => c.key === state.followed) : undefined;
  const run = followed?.runs[0];
  const quiet = new Set(run?.jobs.map((j) => j.id));
  if (followed && run) {
    const was = followedWas,
      is = `${run.id}:${run.kind}`;
    followedWas = is;
    const wasActive = was === `${run.id}:running` || was === `${run.id}:queued`;
    if (
      !first &&
      notifyReady &&
      wasActive &&
      (run.kind === "success" || run.kind === "failure" || run.kind === "cancelled")
    ) {
      const failed = run.jobs.filter((j) => j.kind === "failure").map((j) => j.name);
      notify(
        `${{ success: "Passed", failure: "Failed", cancelled: "Cancelled" }[run.kind]}: ${followed.repo} ${changeName(followed)}`,
        failed.length ? `Failed: ${failed.join(", ")}` : run.title,
      );
    }
  }

  for (const [full, jobs] of Object.entries(data.jobs)) {
    for (const j of jobs) {
      const k = kind(j),
        prev = lastKind.get(j.id);
      lastKind.set(j.id, k);
      if (quiet.has(j.id)) continue;
      if (first || !notifyReady || state.notify === "off" || !(prev === "running" || prev === "queued")) continue;
      if (k !== "failure" && !(k === "success" && state.notify === "all")) continue;
      const failedAt = stepInfo(j)?.failed;
      // The reason, if the history so far and the host's health can already tell.
      const record: HistoryRecord = {
        id: j.id,
        repo: full,
        name: j.name,
        branch: j.branch,
        sha: j.sha ?? null,
        target: j.targetId,
        result: j.conclusion,
        failed: failedAt ?? null,
        created: Date.parse(j.createdAt),
        started: Date.parse(j.startedAt ?? ""),
        completed: Date.parse(j.completedAt ?? ""),
      };
      const why = k === "failure" ? failureReasons([...state.history, record], state.health).get(j.id) : undefined;
      notify(
        `${k === "success" ? "Passed" : "Failed"}: ${full.split("/")[1]} · ${j.name}`,
        k === "failure" && failedAt
          ? `Failed at ${failedAt}${why ? ` (${REASON_LABEL[why]})` : ""} · ${j.branch}`
          : `${j.branch} · ran ${dur(runMs(j))}`,
      );
    }
  }
}
