# GitLab project runners

Pitwall can watch runners registered on GitLab projects as well as GitHub runners.
This is the first slice: a GitLab target is **read-only**, and Pitwall reads its
**runners**, not its jobs. Each runner is shown as a node with one bay, because a
runner runs one job at a time.

## Set it up

In **Settings**, add a target and pick **GitLab**:

| Field | Meaning |
| --- | --- |
| Name | What the dashboard calls it |
| Repos | `group/project` of each project whose runners these are, separated by commas (up to 50) |
| GitLab host | Leave empty for `https://gitlab.com`, or give your instance's https URL with no path |
| Runner label | The `runs-on` label these runners have, like `gitlab-runner` |
| Bays | Leave empty: one per runner GitLab lists |

Pitwall needs a GitLab token in `GITLAB_TOKEN` with access to each project's runners
(a personal, group or project access token that can read them). In the browser version
it is read from the server's environment; the terminal UI and CLI read it from theirs.
Without one, the target says so instead of guessing.

In `config.json` the same target reads:

```json
{ "id": "gl", "name": "GitLab fleet", "source": "gitlab", "host": "https://gitlab.com",
  "repos": ["group/app", "group/web"], "label": "gitlab-runner", "slotsPerNode": null, "enabled": true }
```

`host` may be left out, and `hosts` (the SSH hosts of a cluster target) must be empty.
Only `group/project` paths are accepted: **GitLab subgroups are not supported in this
slice**, so `group/subgroup/project` is refused.

## What you see

- **One node per runner, one bay each.** Every runner of the projects, from
  `GET /api/v4/projects/{group%2Fproject}/runners`, is a node named from its
  description (or `runner-<id>` when it has none). An offline runner shows as offline
  and offers no bay.
- **One failing project keeps the others.** Its runners are missing and the target
  names it in a warning; the other projects still update. A 401 or 403 says to check
  `GITLAB_TOKEN`.
- **The page and the terminal UI** show the target like any other: its runner nodes,
  their bays, and the targets' union of repos.

## What it can't show yet

Pitwall does not fetch GitLab jobs in this slice, so a GitLab target has no queue,
running jobs, pull requests, history or insights from GitLab. Its runners are nodes
that are ready (or not) for work. There is also no CPU, memory or temperature: GitLab
does not report the machine, and Pitwall does not SSH into it. The GitHub repo admin
flow (**Add repo**) is for cluster targets only and is not offered for GitLab ones.

GitLab repos are never sent to GitHub's API: the poller keeps them out of its GitHub
requests, even though they stay in the dashboard's combined repo list.
