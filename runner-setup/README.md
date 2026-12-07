# Runner setup

The scripts behind the cluster Pitwall was built for: GitHub's Actions Runner Controller (ARC)
on k3s, with one runner scale set per repo, Docker-in-Docker for jobs that build or run
containers, and a network policy that keeps job pods off your home network.

They are a starting point, not a product: read them before running them.

## Steps (on the cluster host)

1. Install [k3s](https://k3s.io) and [Helm](https://helm.sh).
2. Install the controller:

   ```bash
   ./install-controller.sh
   ```

3. Store a GitHub fine-grained token for the repos you want runners for (repository
   permission **Administration: read and write**; GitHub's ARC documentation lists the
   current requirements). It is typed without echo and kept only as a Kubernetes secret:

   ```bash
   ./set-token.sh
   ```

4. Register repos. Each gets its own namespace, so every repo can use the same label:

   ```bash
   OWNER=your-github-name ./add-repo.sh my-repo another-repo
   ```

   After the first repo, you can add and remove the others from Pitwall instead: **Add repo**
   beside the Repos heading lists your GitHub repos, and gives the one you pick its own scale
   set, copied from one already on the cluster (Helm values, chart version, token secret and
   network policies), so `runner-values.yaml` changes made on the host carry over. That
   needs `helm` and `python3` on the host, and an SSH user that can create namespaces.

5. In those repos' workflows, use `runs-on: pi-k3s`.

## What to adjust

- `runner-values.yaml`: `maxRunners` and the pod's CPU request decide how many jobs run at
  once (2 pods of 1.6 cores suit a 4-core Pi; a third overloaded it). Pitwall reads the
  request to size its bays. The runner and Docker images are pinned to versions that have
  run here; raise them on purpose, not by surprise.
- `runner-netpol.yaml`: job pods may reach the public internet and cluster DNS, and nothing
  on private address ranges. `add-repo.sh` passes the host's LAN address (`HOST_LAN_IP`,
  detected by default) so each pod waits until that block is in force before running a job.
- The runner label `pi-k3s` is `runnerScaleSetName` in `runner-values.yaml`.
