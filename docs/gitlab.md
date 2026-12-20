# GitLab instance, group and project runners and jobs

Pitwall can watch GitLab projects, groups and whole instances as well as GitHub runners. A
GitLab target is **read-only**: Pitwall reads its **runners**, its projects' **jobs** (from the
repos, and from a group's projects) and what each online runner is executing. Each runner is
shown as a node with one bay, because a runner runs one job at a time, and the jobs fill the
queue and those bays.

GitLab answers a list one page at a time: when its `x-next-page` header names a page,
Pitwall reads it too, at most **5 pages** (500 items) per list, so a huge project, group or
instance stays bounded. A page that fails fails that whole list, like a first-page failure:
no half list is shown, the source's warning is, and the rest still updates.

## Set it up

In **Settings**, add a target and pick **GitLab**:

| Field | Meaning |
| --- | --- |
| Name | What the dashboard calls it |
| Repos | Path of each GitLab project to watch, like `group/project` or `group/subgroup/project` (up to 5 parts), separated by commas (up to 50). Optional when a group or instance runners are given |
| Group | A GitLab group path whose runners and projects' jobs to watch too, like `platform` or `platform/team`. Optional when repos or instance runners are given |
| Instance runners | A checkbox: list every runner the instance shows your token, from `GET /api/v4/runners`. Optional when repos or a group are given |
| GitLab host | Leave empty for `https://gitlab.com`, or give your instance's https URL with no path |
| Runner label | The label these runners have, like `gitlab-runner` |
| Bays | Leave empty: one per runner GitLab lists |

At least one of **Repos**, **Group** and **Instance runners** is needed. A group also reads
its projects' jobs (up to 50 projects, newest activity first); an instance alone has no project
queue, but its online runners still show the jobs they are running, so list a repo or a group
too if you want the waiting queue.

Pitwall needs a GitLab token in `GITLAB_TOKEN` with access to each project's and group's
runners, the instance's runners, the projects' jobs and the listed runners' jobs (a personal,
group or project access token that can read them). Listing runners instance-wide may need an
admin token; whatever the token can see is what is shown. In the browser version the token is
read from the server's environment; the terminal UI and CLI read it from theirs. Without one,
the target says so instead of guessing.

In `config.json` the same target reads:

```json
{ "id": "gl", "name": "GitLab fleet", "source": "gitlab", "host": "https://gitlab.com",
  "repos": ["group/app", "group/web"], "group": "platform/team", "instance": true,
  "label": "gitlab-runner", "slotsPerNode": null, "enabled": true }
```

`host` may be left out, and `hosts` (the SSH hosts of a cluster target) must be empty. At least
one of `repos`, `group` and `instance` is needed (`instance` is `true` or left out). A repo is a
GitLab project path: 1 to 5 segments joined by `/`, so `group/project`, `group/subgroup/project`
and deeper subgroups work. Each segment is letters, digits, `.`, `_` and `-`, starting with a
letter, digit or `_` (the same rule as a group path, checked before it reaches a URL or a
shell). A group is 1 to 5 such segments too, so a subgroup is just a longer path. A GitHub
target's repos stay `owner/name`, exactly two parts.

## What you see

- **One node per runner, one bay each.** Every runner of the projects, of the group and of the
  instance, from `GET /api/v4/projects/{group%2Fproject}/runners`,
  `GET /api/v4/groups/{group}/runners` and `GET /api/v4/runners`, is a node named from its
  description (or `runner-<id>` when it has none). A runner listed by more than one of them
  counts once, by its id. An offline runner shows as offline and offers no bay.
- **The projects' jobs**, from `GET /api/v4/projects/{group%2Fproject}/jobs?per_page=100` for
  each repo and each of the group's projects, under each project's full name. A project path
  is encoded whole for the API, slashes included: `group/subgroup/project` is
  `group%2Fsubgroup%2Fproject`. GitLab's fields
  become the dashboard's:
  - the pipeline's id is the run and the stage is the workflow; the ref is the branch (the
    pipeline's ref when the job has none, else empty), and the title is the commit's title
    when the answer carries a commit (the ref otherwise);
  - `created_at` is the created time; without it, `started_at` minus `queued_duration`
    seconds says when the job left the queue, and without those its pipeline's `created_at`
    is used. A value GitLab gives is never overridden; `started_at` and `finished_at` stay
    the started and completed times;
  - a `refs/merge-requests/<n>/head` or `/merge` ref gives pull request `<n>`;
  - `running` is running, `pending` and `created` are queued, and `success`, `failed`,
    `canceled` and `skipped` are completed with that conclusion (another status stays as
    GitLab wrote it);
  - the runner's description (or `runner-<id>`) is the machine, `web_url` the link, and
    `tag_list` the labels. The job is tagged with the target's own label and id.

  Jobs are listed once each, newest first. When the answer carries them, the job's `commit`
  fills the sha (else the pipeline's), the title and the message the author is read from, and
  its `user` fills the actor and the login, `bot` saying whether that is a bot. So the author
  is the person or bot who started the job, or the agent a `claude/...`-style branch or a
  commit trailer names. Without them the title is the ref and the author comes from the ref
  alone (no login).
- **What the runners are running**, from
  `GET /api/v4/runners/{id}/jobs?status=running&per_page=100`: for at most **20 online
  runners** (offline ones are not asked), each runner's running jobs. They map like project
  jobs, except that the runner's description (or `runner-<id>`) is the machine, the status is
  `in_progress` (it is running) with no conclusion, and the job carries the target's label and
  id. A job is listed once: a project's copy comes first if both list it.
- **A group's projects**, from
  `GET /api/v4/groups/{group}/projects?per_page=100&include_subgroups=true&archived=false&order_by=last_activity_at&sort=desc&simple=true`:
  subgroups included, archived ones left out, newest activity first. Their jobs are read
  like a repo's, from at most **50 projects** (up to 5 API pages of 100 are looked at), so a
  huge group stays bounded. A project listed both in `repos` and by the group is read once.
- **An instance has no project queue**, but its online runners' running jobs show as above:
  an instance-only target has its runners and whatever they are running. It asks GitHub for
  nothing.
- **One failing instance, project, group or runner keeps the others.** Its runners or jobs are
  missing and the target names it (`instance`, `group ...`, `group/project` or `runner <id>`)
  in a warning; the rest still update, and a failed project or group keeps its last good jobs.
  A 401 or 403 says to check `GITLAB_TOKEN`, and when every runner source fails the target is
  an error.
- **The page and the terminal UI** show the target like any other: its runner nodes, their
  bays, the queue GitLab's jobs make, and the targets' union of repos.

## What it can't show yet

GitLab's jobs have no steps in this answer, so a job shows as one row rather than a step bar,
and its log isn't fetched (no GitLab log viewer). There is no CPU, memory or temperature
either: GitLab does not report the machine, and Pitwall does not SSH into it. The GitHub repo
admin flow (**Add repo**) is for cluster targets only and is not offered for GitLab ones.

GitLab repos are never sent to GitHub's API: the poller keeps them out of its GitHub requests,
even though they stay in the dashboard's combined repo list.
