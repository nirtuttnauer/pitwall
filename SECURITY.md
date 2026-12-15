# Security

Pitwall runs `ssh` and `kubectl` against your clusters and reads your GitHub token through
the GitHub CLI, so a flaw in how it builds those commands or handles that token matters.

## Reporting a vulnerability

Please don't open a public issue. Report it privately through
[GitHub's security advisories](https://github.com/nirtuttnauer/pitwall/security/advisories/new)
with what you found, how to reproduce it and the version you used. You'll get an answer
there, and a fix is released before the details are made public.

## Supported versions

Only the latest release gets fixes.

## What Pitwall does with your access

- Watching only reads from the cluster (`kubectl get`, and logs from runner pods). Live logs
  need `exec` in the runner namespace, and adding or removing a repo needs write access, so a
  read-only kubeconfig covers watching.
- Host and resource names are checked in JavaScript and again in Rust before they reach
  a command line, and SSH runs with `BatchMode`, so it never answers a prompt.
- The GitHub token stays with the GitHub CLI and is sent only to `api.github.com`.
- Targets, history and settings stay on your machine and are never sent anywhere.
