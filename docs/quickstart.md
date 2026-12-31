# Quickstart

From nothing to your own jobs on the screen, in four steps. When something doesn't work,
[Troubleshooting](#troubleshooting) lists the messages Pitwall shows and what to do about each.

Just curious? See it on fictional data first, with only Docker:

```bash
docker run --rm --init -p 127.0.0.1:4377:4377 -e PITWALL_DEMO=1 ghcr.io/nirtuttnauer/pitwall
```

Open http://localhost:4377, and stop it with `Ctrl-C`. Nothing is saved.

## 1. Find your case

What you need depends on where your runners live:

| Your runners | Pitwall reads them from | You need |
| ------------ | ----------------------- | -------- |
| The `actions/runner` service on a Mac, PC, Linux box or Pi | GitHub | A GitHub login that is an **admin** of the repos |
| Actions Runner Controller (ARC) on Kubernetes | The cluster, over SSH or from inside it | The same login with access to the repos' Actions, and SSH to the cluster or Helm |
| GitLab runners | GitLab | A token in `GITLAB_TOKEN`: follow [gitlab.md](gitlab.md) instead of steps 2 and 4, and in step 3 use Docker, Helm or source (the desktop app doesn't read a GitLab token yet) |

No runners yet? [`runner-setup/`](../runner-setup/) sets up ARC on k3s, and
[this-machine.md](this-machine.md) makes the computer Pitwall runs on a runner.

## 2. Sign in to GitHub

Pitwall has no login of its own: it uses the [GitHub CLI](https://cli.github.com)'s. On the
computer that will run it:

```bash
gh auth login
gh auth status
```

## 3. Start Pitwall

Pick one. They show the same dashboard.

**Desktop app.** Download it from
[Releases](https://github.com/nirtuttnauer/pitwall/releases/latest) and open it:

| System | File |
| ------ | ---- |
| macOS (Apple silicon and Intel) | `Pitwall_<version>_universal.dmg` |
| Windows | `Pitwall_<version>_x64-setup.exe`, or the `.msi` |
| Linux (x86_64) | `.AppImage`, `.deb` or `.rpm` |

macOS and Windows warn the first time, because the builds aren't notarized or code-signed. The
README says [how to open it anyway](../README.md#run).

**Docker.** For plain runners, which need no SSH:

```bash
docker run -d --init --name pitwall --restart unless-stopped -p 127.0.0.1:4377:4377 \
  -v pitwall:/data -e GH_TOKEN="$(gh auth token)" ghcr.io/nirtuttnauer/pitwall
```

For a cluster, add `-v ~/.ssh:/ssh:ro` before the image's name, so it can use your SSH keys.
Then open http://localhost:4377.

**Inside the cluster, with Helm.** No SSH, and the cluster is added for you. Use your scale
set's name in place of `arc-runner-set`:

```bash
helm install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall \
  --namespace pitwall --create-namespace \
  --set target.label=arc-runner-set --set github.token="$(gh auth token)"
kubectl port-forward -n pitwall svc/pitwall 4377:4377
```

Open http://localhost:4377 and skip to [Check that it works](#check-that-it-works).

To run it from source, in a terminal or for scripts, see [Run](../README.md#run) in the README.

## 4. Add your runners

The first time, Pitwall asks **Where do your runners live?** Later, the same form is under
**Settings › Runner targets › Add target**.

**Runners on a Mac, PC or Pi.** Press **Add these runners** and fill in:

- **Name**: anything, like `Mac mini`.
- **Repos**: `owner/name` of each repo that uses them, separated by commas.
- **Runner label**: a label from your workflows' `runs-on` that these runners have, like
  `self-hosted`.
- **Bays**: leave empty.

**A Kubernetes cluster with ARC.** First check that Pitwall will be able to connect. This has
to print your nodes without asking for anything (use your own host in place of `my-pi`):

```bash
ssh -o BatchMode=yes my-pi kubectl get nodes
```

If it doesn't, the README's [Before you start](../README.md#before-you-start) covers the key and
the kubeconfig. Then press **Add a cluster** and fill in:

- **Name**: anything, like `Pi in the closet`.
- **SSH hosts**: the host from the command above.
- **Runner label**: your workflows' `runs-on` label, which is the scale set's name.
- **Bays per node**: leave empty.

### Check that it works

1. In **Settings › Runner targets**, the target says **Connected**, with its number of bays.
2. On **Now**, each runner or node shows its bays, free or busy.
3. Start a workflow that uses the label. Its job shows up in the queue (`Q`), then in a bay.

Next: [what each screen shows](../README.md#what-you-get), [plain runners in
detail](plain-runners.md), [the Helm chart's values](../charts/pitwall/README.md) and [the
`pitwall` CLI and MCP server](../crates/cli/README.md).

## Troubleshooting

The dashboard shows a target's error under its name, and problems with GitHub at the top. The
most common cluster errors (SSH keys, `k3s.yaml`, macOS's Local Network permission, no scale
sets, no CPU or memory) are in the README's [Troubleshooting](../README.md#troubleshooting)
table. These are the rest.

### Starting it

| What you see | Why, and what to do |
| ------------ | ------------------- |
| **The Pitwall server isn't running**, but it is | You opened it on another port than the server's own, for example with `-p 8080:4377` or a port-forward to `8080`. Pitwall answers only its own address, so use the same port on both sides. For port 8080 in Docker: `-e PORT=8080 -p 127.0.0.1:8080:8080`. |
| `EADDRINUSE` when it starts, or Docker says the port is already allocated | Something else uses port 4377, perhaps another Pitwall. Stop it, or pick another port: `PORT=4380 npm start`, then open http://localhost:4380. |
| A blank page with a 404, from source | The page wasn't built. Start it with `npm start`, which builds it, and not with `node server.js`. |
| Your targets are gone, and the server printed `Couldn't read … config.json` | The file was damaged. Pitwall kept a copy beside it, `config.json.damaged-<number>`: fix that copy, put it back as `config.json` and start again. |
| `PITWALL_DISPLAY_PORT needs PITWALL_DISPLAY_TOKEN.` or another line that names two settings | Those settings only work together. Set both, or neither. |

### GitHub

| What you see | Why, and what to do |
| ------------ | ------------------- |
| `spawn gh ENOENT` or `Couldn't run gh` | The GitHub CLI isn't installed, or Pitwall can't find it. [Install it](https://cli.github.com), then start Pitwall again. |
| `no oauth token found` | `gh` isn't signed in. Run `gh auth login`. In Docker, `GH_TOKEN` was empty when the container was made: sign in, `docker rm -f pitwall`, and run it again. Your targets are in the `pitwall` volume and stay. |
| `GitHub 401 on …` or **GitHub turned the token down** | The token expired or was revoked. Run `gh auth login`. Docker and Helm keep the token they were given, so make the container again, or update the chart's token and run `kubectl rollout restart -n pitwall deploy/pitwall`. |
| **Can't list its runners** | GitHub lists a repo's runners only to its admins. If you are one, run `gh auth refresh -s repo`. If not, set **Bays** to how many runners you have, and they fill from the running jobs. |
| **Repo not found** | Check the `owner/name`, and that the account in `gh auth status` can open the repo. |
| **No runner with the label …** | The runners have other labels, and Settings lists them: use one of those. If GitHub lists no runners at all, they may belong to the organization: set **Bays** to how many you have ([why](plain-runners.md#runners-github-wont-list-to-you)). |
| **GitHub's hourly request limit is nearly used up** | Nothing to fix: Pitwall pauses and goes on at the time it shows. The limit is shared with everything else that uses your login. |
| **GitHub has no log for this job yet** | GitHub gives a log once the job finishes, and deletes it after a while. Live logs need a cluster. |

### Clusters

| What you see | Why, and what to do |
| ------------ | ------------------- |
| `no answer within 20s` | The host answered too slowly, or not at all. Run the [check from step 4](#4-add-your-runners) and see how long it takes. |
| `Could not resolve hostname` in Docker, while `ssh` works in a terminal | The container can't look up `.local` names. Put the host's IP address in `~/.ssh/config` or in **SSH hosts**, and restart the container if you changed the file. |
| `kubectl isn't installed on …`, but it is | A command over SSH can have a shorter `PATH` than your terminal. If `ssh my-pi 'command -v kubectl'` prints nothing, link `kubectl` into a folder on that `PATH`, such as `/usr/bin`. |
| `my-pi: ENOENT`, or `ssh isn't installed on this machine` in the desktop app | The computer Pitwall runs on has no `ssh` command. Install the OpenSSH client. |
| `this host only works when Pitwall runs inside Kubernetes` | The SSH host `in-cluster` is for the Helm chart. Anywhere else, use the cluster's SSH host. |
| A new `target.label` in Helm changes nothing | The chart's `target.*` values are used only the first time. Change the target in **Settings**. |

### GitLab

| What you see | Why, and what to do |
| ------------ | ------------------- |
| `No GitLab token. Set GITLAB_TOKEN.` | Set it where Pitwall runs: before `npm start`, with `-e GITLAB_TOKEN=…` in Docker, or in your shell for the CLI and terminal UI. The desktop app doesn't read a GitLab token yet, so use one of the others. |
| `GitLab 401 …` or `403`, with `check GITLAB_TOKEN` | The token expired, or can't read those runners or jobs. [gitlab.md](gitlab.md) says what it needs. |

### Still stuck?

Look at what Pitwall printed: in the terminal for `npm start`, `docker logs pitwall`, or
`kubectl logs -n pitwall deploy/pitwall`. Then
[open an issue](https://github.com/nirtuttnauer/pitwall/issues/new/choose) with the message and
how you run Pitwall. Take out tokens and private names first: issues are public.
