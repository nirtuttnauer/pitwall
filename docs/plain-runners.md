# Plain self-hosted runners (no Kubernetes)

Most self-hosted runners aren't on Kubernetes: they are the `actions/runner` service installed on
a Mac mini, a Linux box, a Raspberry Pi or a Windows PC. Pitwall watches those too. A target
whose **Runners** are set to **Any machine** reads everything from GitHub, so there is nothing to
install or open on the machines: no SSH, no kubectl, no Actions Runner Controller.

To make the machine Pitwall runs on a runner too, see [this-machine.md](this-machine.md).

## Set it up

In **Settings**, add a target and pick **Any machine**:

| Field        | Meaning |
| ------------ | ------- |
| Name         | What the dashboard calls it |
| Repos        | `owner/name` of each repo whose jobs run on these runners, separated by commas (up to 50) |
| Runner label | A `runs-on` label these runners have and the others don't, like `mac-mini`, or `self-hosted` for all of them |
| Bays         | Leave empty. Set it only for runners GitHub doesn't list to you (below) |

In `config.json` the same target reads:

```json
{ "id": "mini", "name": "Mac mini", "source": "github", "repos": ["octo-org/app", "octo-org/api"],
  "label": "mac-mini", "slotsPerNode": null, "enabled": true }
```

Pitwall uses the same GitHub login as for any target (`gh auth token`, or `GH_TOKEN` in Docker).

## What you see

- **One node per runner, one bay each.** A runner runs one job at a time, so each runner GitHub
  lists for the repos (`GET /repos/{owner}/{repo}/actions/runners`) with the target's label is a
  node with one bay. An offline runner shows as *offline* and offers no bay.
- **Jobs in the runner that runs them.** GitHub says which runner took each job, so a running
  job is drawn in that runner's bay, with its steps, time left and the queue behind it.
- **Everything built on jobs works as on a cluster:** Pull requests, Insights (Fix first, pass
  rate, waits, slow steps), Replay, notifications, `/api/display` and `/metrics`.

## What it can't show

Without a way into the machines, Pitwall has no CPU, memory or temperature for them, so the host
graphs, per-job usage and **Right-size runners** stay empty for these targets, and a running job's
log appears when it finishes rather than live. Giving a repo runners from the dashboard (the
**Add repo** button) is for clusters; register plain runners on GitHub.

## Runners GitHub won't list to you

Listing a repo's runners needs admin rights on the repo, and runners registered on an
organization aren't in a repo's list at all. When Pitwall finds none with the target's label, it
shows the target as one node with **Bays** bays (one when unset), filled from the jobs GitHub
reports running on that label. Set **Bays** to how many runners you have, so the queue's start
estimates are right.

## The terminal UI and the CLI

`pitwall-tui` and the `pitwall` CLI read the same `config.json`. For these targets they load the
repos' jobs, so `pitwall jobs`, `pitwall log` and the MCP server work, and say that the bays are
shown in the desktop app and the browser version.
