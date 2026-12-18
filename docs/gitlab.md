# GitLab instance, group and project runners and jobs

Pitwall can watch GitLab projects, groups and whole instances as well as GitHub runners. A
GitLab target is **read-only**: Pitwall reads its **runners** and its projects' **jobs**. Each
runner is shown as a node with one bay, because a runner runs one job at a time, and the
projects' jobs fill the queue and those bays.

## Set it up

In **Settings**, add a target and pick **GitLab**:

| Field | Meaning |
| --- | --- |
| Name | What the dashboard calls it |
| Repos | `group/project` of each project to watch, separated by commas (up to 50). Optional when a group or instance runners are given |
| Group | A GitLab group path whose runners to watch too, like `platform` or `platform/team`. Optional when repos or instance runners are given |
| Instance runners | A checkbox: list every runner the instance shows your token, from `GET /api/v4/runners`. Optional when repos or a group are given |
| GitLab host | Leave empty for `https://gitlab.com`, or give your instance's https URL with no path |
| Runner label | The label these runners have, like `gitlab-runner` |
| Bays | Leave empty: one per runner GitLab lists |

At least one of **Repos**, **Group** and **Instance runners** is needed. A group or instance
alone gives runners but no jobs (jobs come from projects), so list a repo too if you want its
queue.

Pitwall needs a GitLab token in `GITLAB_TOKEN` with access to each project's and group's
runners, the instance's runners and the projects' jobs (a personal, group or project access
token that can read them). Listing runners instance-wide may need an admin token; whatever the
token can see is what is shown. In the browser version the token is read from the server's
environment; the terminal UI and CLI read it from theirs. Without one, the target says so
instead of guessing.

In `config.json` the same target reads:

```json
{ "id": "gl", "name": "GitLab fleet", "source": "gitlab", "host": "https://gitlab.com",
  "repos": ["group/app", "group/web"], "group": "platform/team", "instance": true,
  "label": "gitlab-runner", "slotsPerNode": null, "enabled": true }
```

`host` may be left out, and `hosts` (the SSH hosts of a cluster target) must be empty. At least
one of `repos`, `group` and `instance` is needed (`instance` is `true` or left out). A repo is a
`group/project` path: GitLab subgroups are not supported as projects yet, so
`group/subgroup/project` is refused. A group is 1 to 5 path segments (each letters, digits, `.`,
`_` and `-`, starting with a letter, digit or `_`), joined by `/`, so a subgroup is just a longer
path; it is checked before it reaches a URL or a shell.

## What you see

- **One node per runner, one bay each.** Every runner of the projects, of the group and of the
  instance, from `GET /api/v4/projects/{group%2Fproject}/runners`,
  `GET /api/v4/groups/{group}/runners` and `GET /api/v4/runners`, is a node named from its
  description (or `runner-<id>` when it has none). A runner listed by more than one of them
  counts once, by its id. An offline runner shows as offline and offers no bay.
- **The projects' jobs**, from `GET /api/v4/projects/{group%2Fproject}/jobs?per_page=100`,
  under each project's full name. GitLab's fields become the dashboard's:
  - the pipeline's id is the run, the stage is the workflow, and the ref is the title and
    branch (there is no commit message in this answer);
  - a `refs/merge-requests/<n>/head` or `/merge` ref gives pull request `<n>`;
  - `running` is running, `pending` and `created` are queued, and `success`, `failed`,
    `canceled` and `skipped` are completed with that conclusion (another status stays as
    GitLab wrote it);
  - the runner's description (or `runner-<id>`) is the machine, `web_url` the link, and
    `tag_list` the labels. The job is tagged with the target's own label and id.

  Jobs are listed once each, newest first, and the author comes from the ref alone (GitLab
  gives no login here): a person, or the agent a `claude/...`-style branch names.
- **A group or an instance has no jobs here.** Their runners are listed, but jobs are read only
  from the projects in `repos`: a group-only or instance-only target has runners and an empty
  queue. An instance-only target asks GitHub for nothing.
- **One failing instance, project or group keeps the others.** Its runners or jobs are missing
  and the target names it (`instance`, `group ...` or `group/project`) in a warning; the rest
  still update, and a failed project keeps its last good jobs. A 401 or 403 says to check
  `GITLAB_TOKEN`, and when every runner source fails the target is an error.
- **The page and the terminal UI** show the target like any other: its runner nodes, their
  bays, the queue GitLab's jobs make, and the targets' union of repos.

## What it can't show yet

GitLab's jobs have no steps in this answer, so a job shows as one row rather than a step bar,
and its log isn't fetched (no GitLab log viewer). There is no CPU, memory or temperature
either: GitLab does not report the machine, and Pitwall does not SSH into it. The GitHub repo
admin flow (**Add repo**) is for cluster targets only and is not offered for GitLab ones.

GitLab repos are never sent to GitHub's API: the poller keeps them out of its GitHub requests,
even though they stay in the dashboard's combined repo list.
