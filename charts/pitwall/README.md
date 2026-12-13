# Pitwall Helm chart

Runs Pitwall's browser version inside the cluster it watches, next to
[Actions Runner Controller](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller).
It reads the runner scale sets, runner pods and nodes through the Kubernetes API with a
read-only service account (no SSH), and GitHub with a token you give it.

## Install

```bash
helm install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall \
  --namespace pitwall --create-namespace \
  --set target.label=arc-runner-set \
  --set github.token="$(gh auth token)"
kubectl port-forward -n pitwall svc/pitwall 4377:4377
```

Then open http://localhost:4377. `target.label` is the `runs-on` label your workflows use
(with ARC, the scale set's name). Keep the local port at 4377: the dashboard only answers
its own address.

Just looking? `--set demo=true` shows fictional data and needs neither a label nor a token.

## What it can do in your cluster

| Access | Why |
| ------ | --- |
| `get`, `list` scale sets (`actions.github.com`), pods, nodes, and their metrics, cluster-wide | The bays, the jobs in them and live CPU and memory |
| `get` pods and `create` pods/exec, only in `rbac.liveLogs.namespaces` (default `arc-runners`) | Live logs: the running job's log file, read from inside its runner pod |

Set `rbac.liveLogs.enabled=false` for strictly read-only access; the logs of finished jobs
still come from GitHub. Giving a repo runners from the dashboard needs write access and is
not granted, so that stays with `runner-setup/` or the desktop app.

The GitHub token decides what the dashboard can do there. A fine-grained token with
**Actions: read** and **Metadata: read** on the repos is enough to watch; **Actions: write**
adds re-run and cancel.

## Values

| Value | Default | Meaning |
| ----- | ------- | ------- |
| `target.label` | `""` | The runners' `runs-on` label. Adds this cluster as the first target |
| `target.name` | release name | What the dashboard calls it |
| `target.slotsPerNode` | `null` | Bays per node; `null` works it out from each node's CPU |
| `github.token` | `""` | GitHub token, kept in a Secret the chart makes |
| `github.existingSecret` / `existingSecretKey` | `""` / `GH_TOKEN` | Or a Secret of your own |
| `demo` | `false` | Fictional data |
| `persistence.enabled` / `size` | `true` / `1Gi` | History, health samples and targets |
| `rbac.liveLogs.enabled` / `namespaces` | `true` / `[arc-runners]` | See above |
| `ingress.enabled` | `false` | An Ingress; its hosts are allowed automatically |
| `extraHosts` | `[]` | Other names Pitwall is reached at (`PITWALL_HOSTS`) |
| `displayToken` | `""` | Lets a desk display read `/api/display` ([docs/display.md](../../docs/display.md)) |
| `metricsToken` | `""` | Lets Prometheus read `/metrics` with this Bearer token ([docs/metrics.md](../../docs/metrics.md)) |
| `disableUpdateCheck` | `false` | Stop asking GitHub for newer releases |
| `image.tag` | chart's appVersion | The Pitwall image |

The target is added the first time Pitwall starts. After that, targets live in Settings and
on the volume, so later changes to `target.*` don't overwrite them.

**Exposing it.** Anyone who can open the dashboard can re-run and cancel jobs with its token.
Use `kubectl port-forward`, or put your own sign-in (oauth2-proxy, your ingress's auth) in
front before turning on `ingress.enabled`.

## Uninstall

```bash
helm uninstall pitwall -n pitwall
kubectl delete pvc -n pitwall pitwall   # the history volume is kept on uninstall
```
