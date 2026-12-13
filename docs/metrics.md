# Metrics for Prometheus: `/metrics`

The browser version of Pitwall (`node server.js`, the Docker image or the Helm chart) serves
what it knows at `/metrics`, in Prometheus' text format. Prometheus or VictoriaMetrics can
scrape it, Grafana can graph it next to the rest of your systems, and Alertmanager can tell
you when main goes red or the queue stops moving. The OpenTelemetry Collector reads it with
its `prometheus` receiver and sends it on as OTLP. The desktop app has no server, so run the
browser version for this.

## What it reports

Right now, from the last poll:

| Metric | Labels | What it is |
| --- | --- | --- |
| `pitwall_info` | `version` | Always 1. |
| `pitwall_target_up` | `target` | 1 when the target's cluster answered its last snapshot. |
| `pitwall_github_up` | | 1 when GitHub answered the last poll. |
| `pitwall_github_rate_limit_remaining` | | GitHub API requests left this hour. |
| `pitwall_bays`, `pitwall_bays_busy` | `target` | Runner bays, and those taken. |
| `pitwall_runners_stuck` | `target` | Runners up with no job while jobs wait. |
| `pitwall_queue_jobs` | `target` | Jobs waiting for a runner. |
| `pitwall_queue_oldest_wait_seconds` | `target` | How long the oldest of them has waited. |
| `pitwall_jobs_running`, `pitwall_jobs_queued` | `repo` | The repo's jobs running and waiting now. |
| `pitwall_main_failing` | `repo` | 1 when the latest finished run on main (or master) has a failed job. |
| `pitwall_host_temperature_celsius` | `target`, `node` | CPU temperature. |
| `pitwall_host_load_per_core` | `target`, `node` | 1-minute load average divided by cores. |
| `pitwall_host_memory_used_ratio`, `pitwall_host_disk_used_ratio` | `target`, `node` | 0 to 1. |
| `pitwall_host_throttled` | `target`, `node` | 1 when a Raspberry Pi is under-voltage or throttled now. |

From the stored history of finished jobs:

| Metric | Labels | What it is |
| --- | --- | --- |
| `pitwall_jobs_finished_total` | `repo`, `result` | A counter of finished jobs: `success`, `failure`, `cancelled`, `timed_out`, `skipped`. |
| `pitwall_job_duration_seconds` | `repo` | A histogram of how long passed and failed jobs ran. |
| `pitwall_job_wait_seconds` | `repo` | A histogram of how long jobs waited for a runner. |

A reading Pitwall doesn't have (a host with no temperature sensor, a target that is down) is
left out, never sent as 0. The counters start from the history Pitwall keeps (90 days) when it
starts, so a restart looks like a counter reset, which `rate()` and `increase()` handle.

## Scraping it

On the same machine, no setup is needed:

```bash
curl http://localhost:4377/metrics
```

From another machine, set a token. Like the rest of Pitwall's API, `/metrics` answers only
this machine without one. With `PITWALL_METRICS_PORT`, Pitwall opens a second port that serves
`/metrics` and nothing else, so the dashboard and its API stay on 127.0.0.1:

```bash
PITWALL_METRICS_TOKEN="$(openssl rand -hex 16)" PITWALL_METRICS_PORT=4379 npm start
```

With Docker, publish only the metrics port:

```bash
docker run -d --name pitwall -p 127.0.0.1:4377:4377 -p 4379:4379 \
  -e PITWALL_METRICS_TOKEN=… -e PITWALL_METRICS_PORT=4379 \
  -v pitwall:/data -v ~/.ssh:/ssh:ro --env-file pitwall.env ghcr.io/nirtuttnauer/pitwall
```

(`PITWALL_METRICS_HOST` picks the metrics port's address; it defaults to every interface.)
The scraper sends the token as `Authorization: Bearer <token>`. Pitwall doesn't take it in
the query string, which can end up in proxy logs. In Prometheus:

```yaml
scrape_configs:
  - job_name: pitwall
    authorization:
      credentials_file: /etc/prometheus/pitwall-token
    static_configs:
      - targets: ["192.168.1.20:4379"]
```

With the Helm chart, set `metricsToken` and scrape the pod's `http` port with the same
header. The token opens `/metrics` and nothing else. The connection is plain HTTP, so keep it
on a network you trust.

## Alerts you can write with it

A few rules for Alertmanager, as a start:

```yaml
groups:
  - name: pitwall
    rules:
      - alert: MainFailing
        expr: pitwall_main_failing == 1
        for: 5m
        annotations:
          summary: "main is failing in {{ $labels.repo }}"
      - alert: RunnerHostDown
        expr: pitwall_target_up == 0
        for: 5m
        annotations:
          summary: "{{ $labels.target }} isn't answering"
      - alert: QueueNotMoving
        expr: pitwall_queue_oldest_wait_seconds > 900
        annotations:
          summary: "a job on {{ $labels.target }} has waited over 15 minutes"
      - alert: RunnersStuck
        expr: pitwall_runners_stuck > 0
        for: 10m
      - alert: PiThrottled
        expr: pitwall_host_throttled == 1
        for: 5m
```

And for a graph of the failure rate per repo:

```promql
sum by (repo) (rate(pitwall_jobs_finished_total{result="failure"}[1h]))
  / sum by (repo) (rate(pitwall_jobs_finished_total{result=~"success|failure"}[1h]))
```

## With the OpenTelemetry Collector

```yaml
receivers:
  prometheus:
    config:
      scrape_configs:
        - job_name: pitwall
          scrape_interval: 30s
          authorization:
            credentials_file: /etc/otelcol/pitwall-token
          static_configs:
            - targets: ["192.168.1.20:4379"]
exporters:
  otlp:
    endpoint: your-backend:4317
service:
  pipelines:
    metrics:
      receivers: [prometheus]
      exporters: [otlp]
```
