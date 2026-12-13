# Right-size runners

Insights › **Right-size runners** compares what each repo's runner pod asks Kubernetes for (its
scale set's CPU and memory request) with what that repo's jobs really used, and suggests a
request. It reads; it changes nothing in the cluster.

## Why it matters

Actions Runner Controller starts one pod per job, and the scheduler places it by its request,
not by what it will use. Pitwall counts a node's bays the same way: how many of the largest
runner request fit in 95% of the node's CPU. So:

- **A request that is too big wastes bays.** A repo whose jobs peak at 0.8 cores but ask for 2
  holds a whole bay's worth of CPU idle. If it is the largest request, every node offers fewer
  bays than it could, and jobs wait in the queue for no reason.
- **A request that is too small hides contention.** Jobs that use more CPU than they ask for
  share it with their neighbours, so everything on the node slows down, and the board shows more
  bays than the machine can really run. Jobs that use more memory than they ask for are the first
  to be evicted when the node runs short.
- **A pod that asks for nothing** is placed blind: the scheduler will pack as many as it likes.

## How it measures

While a job runs, Pitwall samples its runner pod from the metrics server (`kubectl top`), and
keeps each job's peak CPU and peak memory in history. For each repo it takes the last 14 days of
jobs that were sampled (at least 5 of them), and:

| | |
| --- | --- |
| **Jobs used** | the 95th percentile of the jobs' CPU peaks, and the highest memory peak |
| **Suggested CPU** | that 95th percentile + 20%, rounded up to 100m (at least 100m) |
| **Suggested memory** | the larger of the 95th percentile + 25% and the highest peak + 10%, rounded up to 128Mi (at least 256Mi) |

The verdict:

- **asks for too much**: the suggestion is a quarter or more below the request.
- **asks for too little**: the jobs' CPU peaks run more than 10% over the request, or one job's
  memory went over it.
- **asks for nothing**: the pod has no CPU request.
- **fits**: none of these. A repo that fits keeps its request.
- **too few runs yet**: fewer than 5 sampled jobs in 14 days. No suggestion.

Under the table, Pitwall works out the target's bays if every repo that doesn't fit took its
suggestion (the largest CPU request decides, as on the board, and nodes' memory caps it). Bays
set by hand in Settings don't depend on requests, so they don't change.

The request it compares with is read from each `AutoscalingRunnerSet`'s pod template: the
pod-level `resources.requests` when set, else the sum over its containers (the runner and, in
dind mode, the docker sidecar).

## Applying a suggestion

**Values for …** under the table gives the scale set's values. In ARC's
`gha-runner-scale-set` chart, `template.spec.containers` replaces the default list, so the
snippet repeats the runner container's image and command:

```yaml
template:
  spec:
    containers:
      - name: runner
        image: ghcr.io/actions/actions-runner:latest
        command: ["/home/runner/run.sh"]
        resources:
          requests:
            cpu: 800m
            memory: 1536Mi
```

Merge it into the values you installed the scale set with (keep your own image, volumes and
sidecars if you have them), then:

```sh
helm upgrade <release> oci://ghcr.io/actions/actions-runner-controller-charts/gha-runner-scale-set \
  -n <namespace> -f values.yaml
```

New runner pods get the new request; Pitwall picks it up on its next snapshot.

## Limits

- Peaks are sampled every poll, so a spike shorter than the poll interval can be missed. The
  headroom covers most of that; look at **What jobs use** for the raw numbers.
- A job that was throttled by a CPU *limit* never shows more than the limit. If a repo sits right
  at its limit, raise the limit too.
- Jobs that ran before the metrics server was installed, or on the desktop app while it was
  closed, have no usage and don't count.
