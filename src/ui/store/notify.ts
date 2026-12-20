// Notifications: one per job that finishes while Pitwall watches it run, and one per run for
// the followed pull request. History never notifies. The desktop app sends them through the
// system; the browser version through the page's Notification API, while its tab is open.

import { dur } from "../../format.js";
import { KIND_LABEL, kind, runMs, stepInfo } from "../../model.js";
import { changeName, groupChanges } from "../changes";
import { failureReasons, REASON_LABEL } from "../logic";
import { tauri } from "../tauri";
import type { HistoryRecord, Job, RawState } from "../types";
import { set, state } from "./state";

const lastKind = new Map<number, string>(); // job id -> kind at the previous poll
let notifyReady = false;

/** What the browser allows: "granted", "default" (not asked yet), "denied", or "unsupported". */
export type NotifyPermission = NotificationPermission | "unsupported";
const web = !tauri && typeof Notification !== "undefined";
const browserPermission = (): NotifyPermission => (web ? Notification.permission : "unsupported");

/**
 * Get ready to notify. The desktop app asks the system at start. A browser only shows its
 * prompt in answer to a click, so there `ask` is true only from one (Settings, Follow).
 */
export async function setupNotifications(ask = false) {
  if (tauri) {
    try {
      let granted = await tauri.core.invoke("plugin:notification|is_permission_granted");
      if (!granted) granted = (await tauri.core.invoke("plugin:notification|request_permission")) === "granted";
      notifyReady = !!granted;
    } catch {
      notifyReady = false;
    }
    set({ notifyPermission: notifyReady ? "granted" : "denied" });
    return;
  }
  if (web && ask && Notification.permission === "default") {
    try {
      await Notification.requestPermission();
    } catch {
      /* an old browser without the promise form; the permission below says how it went */
    }
  }
  notifyReady = browserPermission() === "granted";
  set({ notifyPermission: browserPermission() });
}

const icon = () => document.querySelector<HTMLLinkElement>("link[rel=icon]")?.dataset.base;

function send(title: string, body: string) {
  if (tauri) {
    tauri.core.invoke("plugin:notification|notify", { options: { title, body } }).catch(() => {});
    return;
  }
  if (!web) return;
  try {
    // A tag per title means a repeat replaces the last one instead of piling up.
    const n = new Notification(title, { body, icon: icon(), tag: title });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    /* some mobile browsers only notify from a service worker */
  }
}

/** How long a target may go unanswered before a notification says it's down. */
const DOWN_MS = 2 * 60_000;
const downSaid = new Set<string>(); // targets whose outage has been notified, until they answer again

/**
 * One notification when a target stops answering for a couple of minutes, and one when it is
 * back. Short blips (a missed poll, a busy host) stay quiet.
 */
export function notifyTargets(data: RawState) {
  for (const T of data.targets) {
    const key = T.id ?? T.name;
    if (T.ok) {
      if (downSaid.delete(key) && notifyReady && state.notify !== "off")
        send(`${T.name} is back`, "Pitwall can reach it again.");
      continue;
    }
    const since = T.lastOkAt ?? null;
    if (!since || downSaid.has(key) || data.now - since < DOWN_MS) continue;
    // Only remember it once it could be told: turning notifications on during an outage
    // should still announce it.
    if (notifyReady && state.notify !== "off") {
      downSaid.add(key);
      send(`Can't reach ${T.name}`, T.error ?? "It stopped answering.");
    }
  }
}

let followedWas: string | null = null; // "<run id>:<state>" of the followed pull request at the previous poll

export function notifyFinished(data: RawState) {
  if (!data.github.checkedAt) return;
  const first = lastKind.size === 0;
  const notify = send;

  // The followed pull request gets one notification for its whole run, not one per job.
  const quiet = new Set<number>();
  if (state.followed) {
    const all = Object.entries(data.jobs).flatMap(([full, jobs]) =>
      jobs.map((j) => ({ ...j, repoFull: full, repo: full.split("/").at(-1) ?? full, kind: kind(j) }) as Job),
    );
    const followed = groupChanges(all).find((c) => c.key === state.followed);
    const run = followed?.runs[0];
    if (run) for (const j of run.jobs) quiet.add(j.id);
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
          `${KIND_LABEL[run.kind]}: ${followed.repo} ${changeName(followed)}`,
          failed.length ? `Failed: ${failed.join(", ")}` : run.title,
        );
      }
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
        `${k === "success" ? "Passed" : "Failed"}: ${full.split("/").at(-1)} · ${j.name}`,
        k === "failure" && failedAt
          ? `Failed at ${failedAt}${why ? ` (${REASON_LABEL[why]})` : ""} · ${j.branch}`
          : `${j.branch} · ran ${dur(runMs(j))}`,
      );
    }
  }
}
