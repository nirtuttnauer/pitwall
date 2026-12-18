# Desk displays: `/api/display`

A small box on your desk can show what Pitwall knows: a lamp that turns red when main breaks,
an e-ink panel with the bays and the queue, a 20x4 LCD with what is running. The browser
version of Pitwall (`node server.js`, or the Docker image) serves one compact summary for
them at `/api/display`. The desktop app has no server, so run the browser version for this.

## Reaching it from a device

By default `/api/display` answers only this machine, like the rest of the API. To let a
device on your network read it, set a token and a display port. Pitwall then opens a second
port that serves `/api/display` and nothing else, while the dashboard stays on 127.0.0.1:

```bash
PITWALL_DISPLAY_TOKEN="$(openssl rand -hex 16)" PITWALL_DISPLAY_PORT=4378 npm start
```

With Docker, keep the dashboard on this machine and publish only the display port:

```bash
docker run -d --name pitwall -p 127.0.0.1:4377:4377 -p 4378:4378 \
  -e PITWALL_DISPLAY_TOKEN=… -e PITWALL_DISPLAY_PORT=4378 \
  -v pitwall:/data -v ~/.ssh:/ssh:ro --env-file pitwall.env ghcr.io/nirtuttnauer/pitwall
```

(`pitwall.env` holds `GH_TOKEN=…`, so the token isn't on the command line. `PITWALL_DISPLAY_HOST`
picks the display port's address; it defaults to every interface.)

The device then sends the token as `Authorization: Bearer <token>`, or `?token=<token>` if it
can't set headers (a query string can end up in proxy logs, so prefer the header):

```bash
curl -H "Authorization: Bearer $TOKEN" http://192.168.1.20:4378/api/display
```

The display port answers this one read-only route. Don't set `HOST=0.0.0.0` or publish
port 4377 on your network to reach it: Pitwall has no login, and the checks that keep other
websites out of its API don't stop another machine, which can send any `Host` header it
likes and then cancel runs or change targets. The connection is plain HTTP, so keep it on a
network you trust.

## Options

| Query | Default | Does |
| --- | --- | --- |
| `format=text` | JSON | Plain ASCII lines instead of JSON |
| `width=N` | 20 | Text only: the widest a line may be (10 to 80) |
| `max=N` | 4 (12 for wall) | How many running and queued jobs to list (0 to 10; 0 to 20 for wall) |
| `layout=fleet\|wall\|prs` | fleet | Which document to send (see Layouts) |

An unknown `layout` is a 400 with the valid ones in the error.

## JSON

Every number is a whole number and the lists are short, so an ESP32 parses it with little
memory. `v` is the format's version; `layout` says which document this is; fields are only
ever added within a version.

```json
{
  "v": 1,
  "layout": "fleet",
  "at": 1796948811328,
  "lamp": "green",
  "why": "Running",
  "bays": { "busy": 3, "total": 9, "stuck": 0 },
  "queue": { "count": 3, "oldestS": 300 },
  "running": [
    { "repo": "webshop", "job": "Unit tests", "branch": "fix/cart-rounding", "elapsedS": 120, "leftS": 239 }
  ],
  "queued": [
    { "repo": "api", "job": "Container image", "branch": "main", "waitS": 300, "startsS": 0 }
  ],
  "broken": [],
  "last": { "repo": "api", "job": "Build and test", "result": "pass", "agoS": 965 },
  "hosts": [
    { "name": "garage-pi", "ok": true, "tempC": 58, "load": 85, "memPct": 51, "diskPct": 53, "throttled": false }
  ],
  "sig": "cb3cd7da"
}
```

- `lamp` is one colour for a device that can show only one: `red`, `amber`, `green`, or `off`
  while Pitwall is starting. `why` is its reason in a few words. Red: a target is down,
  GitHub can't be reached, or a repo's latest run on `main` (or `master`) failed. Amber: a
  runner is stuck, a job has waited 10 minutes or more, or a host is at 75 °C or more,
  throttled, or 90% full. The first that applies wins, in that order.
- `bays.busy` counts bays a runner holds, including one still picking up its job.
- `running[].leftS` and `queued[].startsS` are estimates from past run times, or `null`
  when there are none (or the queue is stalled).
- `broken` lists repos whose main is failing, by short name.
- `hosts[]` has one entry per machine reporting vitals, plus `{ "name", "ok": false, "error" }`
  for a target that is down, without its last readings, which are stale by then. `load` is
  the load average as a percentage of all cores.
- `sig` changes only when something worth redrawing changes (the lamp, the counts, which jobs
  run or wait), not as the clocks tick. An e-ink panel can skip a refresh when it matches the
  last one.

## Layouts

The core fields above are in every document. A layout adds its own:

- `fleet` (the default): nothing more. The document above.
- `wall`: for a big screen. `max` defaults to 12, and `targets` has one entry per target:

  ```json
  { "name": "garage", "ok": true, "error": null, "busy": 3, "total": 9, "queued": 3, "stuck": 0, "oldestWaitS": 300 }
  ```

  `busy` is the bays in use (a starting runner counts), `total` the bays the target offers,
  `queued` its waiting jobs, `stuck` runners up without work, and `oldestWaitS` how long the
  oldest waiting job has waited (or `null`). A down target has `ok: false` and its `error`.
- `prs`: pull-request oriented. `prs` lists the active repos' changes, newest first, at most
  6. A change is a pull request, or a branch pushed to without one, with its latest run:

  ```json
  { "key": "acme/webshop#12", "repo": "webshop", "title": "Fix rounding in cart totals",
    "kind": "running", "jobs": 3, "running": 2, "queued": 1, "failed": 0, "at": 1796948811328 }
  ```

  `kind` is the run's overall state (`running`, `queued`, `failure`, `success` or
  `cancelled`), `jobs` how many jobs its latest run has, and `running`, `queued` and
  `failed` how many of those are in each state. `at` is when that run was created.

## Text

`?format=text` sends the same summary as plain lines, none wider than `width`. The first
line is always the lamp, the bays and the queue; then the reason; then running jobs (`>`,
with their clock on the right), queued jobs (`+`) and hosts. `wall` adds a line per target
(`= garage 3/9 Q3`), and `prs` a line per change (`# webshop main >2`).

```
GREEN 3/9 Q3
Running
> webshop Brow~ 9:00
> api Build an~ 4:00
> webshop Unit~ 2:00
+ api Container ima~
+ webshop Browser t~
+ docs Build site
garage-pi 58C 85%
```

A 20x4 LCD shows the first four lines.

## Example: a lamp in MicroPython

An ESP32 with an RGB LED (or a NeoPixel) on your Wi-Fi:

```python
import network, time, urequests
from machine import Pin, PWM

URL = "http://192.168.1.20:4378/api/display?max=0"
TOKEN = "your-token"
COLOURS = {"green": (0, 255, 0), "amber": (255, 120, 0), "red": (255, 0, 0), "off": (0, 0, 0)}
pins = [PWM(Pin(p), freq=1000) for p in (25, 26, 27)]

wlan = network.WLAN(network.STA_IF)
wlan.active(True)
wlan.connect("your-ssid", "your-password")
while not wlan.isconnected():
    time.sleep(1)

while True:
    try:
        s = urequests.get(URL, headers={"Authorization": "Bearer " + TOKEN}).json()
        for pin, level in zip(pins, COLOURS.get(s["lamp"], (0, 0, 255))):
            pin.duty(level * 4)
    except Exception:
        pass  # keep the last colour through a blip
    time.sleep(15)
```

Polling every 10 to 30 seconds is plenty; Pitwall itself refreshes about that often.
