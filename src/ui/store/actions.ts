// What you can do to a job: re-run it, cancel its run, read its log, open it on GitHub.

import { errorText } from "@/lib/utils";
import { kind } from "../../model.js";
import { logSections } from "../logic";
import { tauri } from "../tauri";
import type { Job, LogView } from "../types";
import { type Action, source } from "./source";
import { set, showError, state } from "./state";

const PENDING_LABEL: Record<Action, string> = {
  rerunJob: "Re-queued",
  rerunFailed: "Re-queued",
  cancelRun: "Cancelling…",
};
const FAILED_TO: Record<Action, string> = {
  rerunJob: "re-run that job",
  rerunFailed: "re-run the failed jobs",
  cancelRun: "cancel that run",
};
let armTimer: ReturnType<typeof setTimeout>;

function dropPending(key: string) {
  const { [key]: _gone, ...pending } = state.pending;
  set({ pending });
}

export async function act(action: Action, repo: string, id: number) {
  const key = `${action}:${id}`;
  // Cancelling takes two clicks; the first arms the button for a few seconds.
  if (action === "cancelRun" && state.armed !== key) {
    clearTimeout(armTimer);
    armTimer = setTimeout(() => set({ armed: null }), 4000);
    return set({ armed: key });
  }
  set({ armed: null, error: null, pending: { ...state.pending, [key]: PENDING_LABEL[action] } });
  try {
    await source.doAction({ action, repo, id });
    setTimeout(() => dropPending(key), 20_000); // by then the poll shows the real state
  } catch (e) {
    dropPending(key);
    showError(`Couldn't ${FAILED_TO[action]}: ${errorText(e)}`);
  }
}

const LIVE_EVERY = 6000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const findJob = (id: number) =>
  state.data
    ? Object.values(state.data.jobs)
        .flat()
        .find((j) => j.id === id)
    : undefined;

let logToken = 0;

/** Open a job's log. A running job is read live from its runner and refreshed until it ends. */
export async function openLog(job: Job) {
  const token = ++logToken;
  const failed = job.steps?.find((s) => s.conclusion === "failure")?.name;
  const view: LogView = {
    jobId: job.id,
    live: job.kind === "running",
    title: `${job.repo} · ${job.name}`,
    sub: [job.branch, failed && `failed at ${failed}`].filter(Boolean).join(" · "),
    url: job.url,
    sections: null,
    error: null,
  };
  set({ log: view });
  const showing = () => token === logToken && state.log !== null;
  try {
    if (!view.live) {
      const text = await source.fetchLog(job.repoFull, job.id);
      if (showing()) set({ log: { ...view, sections: logSections(text, job.steps ?? []) } });
      return;
    }
    while (showing()) {
      // The job's steps move on while we watch, so read them fresh each time.
      // Nobody is looking: don't make the runner's host do the work.
      if (document.hidden) {
        await sleep(1000);
        continue;
      }
      const fresh = findJob(job.id);
      if (fresh && fresh.status !== "in_progress") return openLog({ ...job, ...fresh, kind: kind(fresh) } as Job); // finished: show GitHub's full log
      const text = await source.fetchLiveLog(job.id);
      if (!showing()) return;
      set({ log: { ...view, sections: logSections(text, fresh?.steps ?? job.steps ?? []) } });
      await sleep(LIVE_EVERY);
    }
  } catch (e) {
    if (showing()) set({ log: { ...view, sections: state.log?.sections ?? null, error: errorText(e) } });
  }
}
export const closeLog = () => {
  logToken++;
  set({ log: null });
};

/** Cancel every outdated run, one at a time, then let the next poll show the shorter queue. */
export async function sweep(runs: { repoFull: string; runId: number }[]) {
  set({ sweeping: true, error: null });
  let failed = 0,
    reason = "";
  for (const r of runs) {
    try {
      await source.doAction({ action: "cancelRun", repo: r.repoFull, id: r.runId });
    } catch (e) {
      failed++;
      reason = errorText(e);
    }
  }
  set({ sweeping: false });
  if (failed) showError(`Couldn't cancel ${failed} of ${runs.length} outdated runs: ${reason}`);
}

/** The newest job GitHub still lists for a repo and job name (optionally only failed ones), for opening its log. */
export function latestJob(repoFull: string, name: string, failedOnly = false): Job | null {
  const j = (state.data?.jobs[repoFull] ?? []).find(
    (x) => x.name === name && x.startedAt && x.completedAt && (!failedOnly || kind(x) === "failure"),
  );
  return j ? ({ ...j, repoFull, repo: repoFull.split("/").at(-1) ?? repoFull, kind: kind(j) } as Job) : null;
}

/** Open a link in the default browser; inside the app a plain link would load in the window. */
export function openExternal(e: { preventDefault: () => void }, url: string) {
  if (!tauri) return;
  e.preventDefault();
  tauri.core.invoke("plugin:opener|open_url", { url });
}
