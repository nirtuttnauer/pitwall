# This machine as a runner

The computer Pitwall runs on can be a self-hosted GitHub Actions runner too, set up in one step.
Pitwall downloads GitHub's own runner, checks it, registers it with your repos, keeps it running
and shows it on **Now** with this machine's live CPU and memory. **Remove** undoes all of it.

It is off until you register a runner: nothing is downloaded, registered or started before you
press **Register** (or answer yes in the CLI).

## Before you do it: who can run code here

A workflow on a self-hosted runner runs on this computer, **as you**: it can read your files and
use your network. On a **public** repo, anyone can open a pull request from a fork, and its
workflow can run here. So:

- Register it for **private** repos, or
- for an organization, use a **runner group** that doesn't allow public repositories.

Pitwall checks this before it registers anything. When a repo is public, or it can't tell, or the
organization's runner group allows public repos (or can't be read), it says why, and goes on only
if you tick **I understand** (`--accept-public` in the CLI). GitHub's own advice:
[Security hardening for self-hosted runners](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions#hardening-for-self-hosted-runners).

## Set it up

In the app or the browser version: **Settings › This machine as a runner › Register this machine**.

| Field          | Meaning |
| -------------- | ------- |
| For            | **Repos**: one runner per repo, up to 5. **An organization**: one runner for its repos |
| Repos          | `owner/name`, separated by commas. You need admin rights on each |
| Organization   | Its name on GitHub. You need to be an owner |
| Runner group   | The organization's group; empty for its default group |
| Repos to show  | For an organization: whose jobs Pitwall shows for this runner |
| Labels         | Default `pitwall-local`. Workflows pick this machine with `runs-on: [self-hosted, pitwall-local]` |
| Runner name    | Default: this machine's host name. With several repos, each runner adds the repo's name |

Press **Check**: Pitwall asks GitHub whether the repos are private (or what the runner group
allows) and registers nothing. Then **Register**. Its progress shows line by line.

From the command line, with the same config.json and runners:

```sh
pitwall host-runner add octo-org/app                       # one runner for one repo
pitwall host-runner add octo-org/app octo-org/api --labels mac-mini
pitwall host-runner add --org octo-org --group "Private boxes" --watch octo-org/app
pitwall host-runner                                        # what is registered here
pitwall host-runner remove <name>
```

## What it does

For each runner:

1. Asks GitHub for a registration token, with the same login Pitwall already uses (`gh auth token`).
2. Downloads the current runner for this OS and CPU from
   [actions/runner](https://github.com/actions/runner/releases) and checks its SHA-256 against the
   checksum GitHub publishes for it. A download without a published checksum, or with two that
   disagree, is refused, and nothing is installed.
3. Unpacks it into `~/.pitwall/runners/<name>` and runs its `config.sh` with the name and labels.
4. Keeps it running:
   - **macOS**: the runner's own launchd service (`svc.sh`), started when you log in.
   - **Linux**: a systemd user service, `pitwall-runner-<name>.service`.
   - **Windows**, or Linux without a systemd user session: a background process that Pitwall
     starts again whenever Pitwall starts.

The runners are listed in `~/.pitwall/runners/runners.json`, shared by the desktop app, the
browser version and the CLI. `$PITWALL_RUNNERS` puts them somewhere else.

After registering, Pitwall adds an **Any machine** target called **This machine** for the
runners' label and repos (or adds the repos to a GitHub target that already has that label), so
they show up on **Now**. Their node says **this machine** and shows its CPU and memory, which
GitHub can't give for other self-hosted runners.

**Remove** stops the service, unregisters the runner on GitHub with a removal token, deletes its
folder, and drops the **This machine** target once no runner here uses its label (a target you
renamed stays). If GitHub can't be reached, the runner shows there as offline until you remove it
in the repo's **Settings › Actions › Runners**.

## Where it is off

- The demo.
- When Pitwall runs as root (the runner refuses to), for example in the Docker image.
- In a Kubernetes pod: give repos runners with **Add repo** instead.
- On an OS or CPU GitHub publishes no runner for.
- When `PITWALL_HOST_RUNNER=0` is set.
