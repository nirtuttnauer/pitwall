// Live logs: which runner pod is running a job, and the command that reads its log.
// Shared by the browser server and the Tauri app; both check the names again before use.

/** A Kubernetes name: lowercase letters, digits and dashes. Safe to put in a shell command. */
export const isKubeName = (s) => typeof s === "string" && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(s);

/** → { hosts, namespace, pod } for a running job, or throws with a reason worth showing. */
export function runnerPodFor(state, jobId) {
  const job = Object.values(state.jobs)
    .flat()
    .find((j) => j.id === jobId);
  if (!job) throw new Error("Unknown job.");
  if (job.status !== "in_progress" || !job.runner) throw new Error("That job isn't running on a runner right now.");
  if (state.targets.find((t) => t.id === job.targetId)?.source === "github")
    throw new Error("Live logs come from Kubernetes runner pods. This job's log shows once it finishes.");
  for (const t of state.targets) {
    const pod = t.pods.find((p) => p.name === job.runner);
    if (!pod) continue;
    if (!isKubeName(pod.name) || !isKubeName(pod.namespace)) break;
    return { hosts: t.host ? [t.host] : t.hosts, namespace: pod.namespace, pod: pod.name };
  }
  throw new Error("The runner pod for that job is gone; the job may have just finished.");
}

/** The remote command: the two names, then the script. Call only with names that pass isKubeName. */
export const liveLogCommand = (script, namespace, pod) => `NS=${namespace} POD=${pod}\n${script}`;
