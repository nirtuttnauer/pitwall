// Right-sizing: what each repo's runner pod reserves against what its jobs really used.
// A scale set that asks for more CPU than its jobs use wastes bays (Pitwall sizes bays by the
// largest request); one that asks for less shares CPU with its neighbours and can be evicted
// for memory. This reads stored history (cpuPeak/memPeak, sampled from the runner pod while the
// job ran) and suggests a request per repo, with the values for gha-runner-scale-set.
// It reports; it changes nothing.

const DAY = 864e5;
const MI = 2 ** 20;

/** Requests rounded up to these steps, and never below the floors. */
export const CPU_STEP = 100; // millicores
export const MEM_STEP = 128 * MI;
const CPU_FLOOR = 100;
const MEM_FLOOR = 256 * MI;
/** Headroom over the measured usage: 20% over the 95th percentile peak for CPU, more for memory. */
const CPU_HEADROOM = 1.2;
const MEM_HEADROOM = 1.25;

function quantile(xs, q) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
const ceilTo = (x, step) => Math.ceil(x / step) * step;
const known = (x) => Number.isFinite(x) && x > 0;

/** A Kubernetes quantity: "800m" or "2" for CPU, "1536Mi" or "2Gi" for memory. */
export const cpuQuantity = (m) => (m % 1000 === 0 ? String(m / 1000) : `${m}m`);
export const memQuantity = (b) => (b % (1024 * MI) === 0 ? `${b / (1024 * MI)}Gi` : `${Math.round(b / MI)}Mi`);

/** The scale set's values for the suggested request (the runner container in ARC's default template). */
export function valuesYaml({ cpuM, mem }) {
  return [
    "template:",
    "  spec:",
    "    containers:",
    "      - name: runner",
    "        image: ghcr.io/actions/actions-runner:latest",
    '        command: ["/home/runner/run.sh"]',
    "        resources:",
    "          requests:",
    `            cpu: ${cpuQuantity(cpuM)}`,
    `            memory: ${memQuantity(mem)}`,
  ].join("\n");
}

/** Bays on a target's nodes for a runner request, as the board counts them, capped by memory when known. */
export function baysFor(target, cpuReq, memReq = NaN) {
  if (target.slotsPerNode) return NaN; // set by hand: requests don't change it
  if (!known(cpuReq)) return NaN;
  return (target.nodes ?? [])
    .filter((n) => n.ready && n.schedulable)
    .reduce((sum, n) => {
      let fit = Math.max(1, Math.floor((n.cpuM * 0.95) / cpuReq));
      if (known(memReq) && known(n.mem)) fit = Math.min(fit, Math.max(1, Math.floor((n.mem * 0.95) / memReq)));
      return sum + fit;
    }, 0);
}

/**
 * Per target, per repo: the request, the measured use (95th percentile of each job's peak, and
 * the highest memory peak), a suggestion and a verdict, plus the bays the target would have if
 * every repo with enough runs took its suggestion.
 *
 * verdict: "few-runs" (under minRuns measured jobs, no suggestion), "no-request" (the pod asks
 * for nothing, so the scheduler packs it blind), "under" (uses more than it asks for), "over"
 * (asks for at least a third more CPU than it needs), "fits".
 */
export function rightSize(targets, history, now, { days = 14, minRuns = 5 } = {}) {
  const from = now - days * DAY;
  const recent = history.filter(
    (r) => r.completed >= from && r.completed <= now && Number.isFinite(r.cpuPeak) && Number.isFinite(r.memPeak),
  );
  return {
    days,
    minRuns,
    targets: targets.map((t) => {
      const requests = new Map((t.runnerRequests ?? []).map((q) => [q.repo, q]));
      const repoNames = [...new Set([...requests.keys(), ...(t.repos ?? []).map((r) => `${r.owner}/${r.name}`)])];
      const repos = repoNames
        .map((repo) => {
          const asked = requests.get(repo);
          // Older pollers only reported the largest CPU request: use it, and say so.
          const request = asked
            ? { cpuM: asked.cpuM ?? NaN, mem: asked.mem ?? NaN, assumed: false }
            : { cpuM: known(t.runnerCpuM) ? t.runnerCpuM : NaN, mem: NaN, assumed: true };
          const rs = recent.filter((r) => r.repo === repo && (r.target == null || r.target === t.id));
          const used = {
            cpuP95: quantile(
              rs.map((r) => r.cpuPeak),
              0.95,
            ),
            memP95: quantile(
              rs.map((r) => r.memPeak),
              0.95,
            ),
            memMax: rs.length ? Math.max(...rs.map((r) => r.memPeak)) : NaN,
          };
          if (rs.length < minRuns) return { repo, runs: rs.length, request, used, suggest: null, verdict: "few-runs" };
          const suggest = {
            cpuM: Math.max(CPU_FLOOR, ceilTo(used.cpuP95 * CPU_HEADROOM, CPU_STEP)),
            mem: Math.max(MEM_FLOOR, ceilTo(Math.max(used.memP95 * MEM_HEADROOM, used.memMax * 1.1), MEM_STEP)),
          };
          let verdict = "fits";
          if (!known(request.cpuM)) verdict = "no-request";
          else if (used.cpuP95 > request.cpuM * 1.1 || (known(request.mem) && used.memMax > request.mem))
            verdict = "under";
          else if (suggest.cpuM <= request.cpuM * 0.75) verdict = "over";
          return { repo, runs: rs.length, request, used, suggest, verdict, yaml: valuesYaml(suggest) };
        })
        .sort((a, b) => a.repo.localeCompare(b.repo));

      // The board sizes bays by the largest request; with the suggestions, by the largest of the
      // requests after every repo that doesn't fit takes its suggestion (one that fits keeps its own).
      const cpuNow = known(t.runnerCpuM) ? t.runnerCpuM : NaN;
      const changes = (r) => r.suggest && r.verdict !== "fits";
      const after = repos.map((r) => (changes(r) ? r.suggest : { cpuM: r.request.cpuM, mem: r.request.mem }));
      const cpuAfter = Math.max(...after.map((a) => (known(a.cpuM) ? a.cpuM : 0)));
      const mems = after.map((a) => a.mem);
      const memAfter = mems.length && mems.every(known) ? Math.max(...mems) : NaN;
      return {
        id: t.id,
        name: t.name,
        manualBays: Boolean(t.slotsPerNode),
        baysNow: baysFor(t, cpuNow),
        baysAfter: repos.some(changes) ? baysFor(t, cpuAfter, memAfter) : NaN,
        repos,
      };
    }),
  };
}
