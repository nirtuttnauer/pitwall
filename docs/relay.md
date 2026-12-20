# Running a relay

A relay is an ordinary Pitwall instance that other Pitwalls exchange bundles
with. There is no separate service to run: the browser version already serves
`GET /api/bundle` (this server's config, history and health as one JSON
bundle) and `POST /api/bundle[?config=1]` (merge one in), with the same merge
rules as `pitwall import` (`docs/` "Team sync" in the CLI README).

## Who may talk to it

- **The page itself** - the existing own-page rule (`X-Pitwall: 1` and this
  server's Origin for writes).
- **Another instance with the shared token** - set `PITWALL_SYNC_TOKEN`, and
  every `/api/bundle` request must send `Authorization: Bearer <token>`
  (compared in constant time).
- **Another instance with an identity provider** - instead of, or beside, the
  token: `PITWALL_OIDC_ISSUER` and `PITWALL_OIDC_AUDIENCE` accept a verified
  RS256 bearer (signature checked against the issuer's JWKS first). Reads
  need only a valid token; writes need a role:
  `PITWALL_OIDC_ROLE_CLAIM` (default `roles`) and `PITWALL_OIDC_WRITE_ROLES`
  (comma-separated). Without `PITWALL_OIDC_WRITE_ROLES` no OIDC bearer writes.

Keep the relay on a trusted network or behind TLS (an ingress or reverse
proxy), and name its public address in `PITWALL_HOSTS` so the API's Host check
accepts requests that arrive through it. The data lives in `PITWALL_DATA`
(default: the folder with `config.json`).

## Docker

```bash
docker run -d --name pitwall-relay \
  -p 4377:4377 \
  -e PITWALL_SYNC_TOKEN="a long random secret" \
  -e PITWALL_HOSTS="relay.example.com" \
  -v pitwall:/data \
  ghcr.io/nirtuttnauer/pitwall
```

## Helm

The chart's `extraEnv` carries the same settings:

```yaml
# values.yaml
extraEnv:
  - name: PITWALL_SYNC_TOKEN
    value: "a long random secret"
  - name: PITWALL_HOSTS
    value: "relay.example.com"
ingress:
  enabled: true
  hosts:
    - host: relay.example.com
      paths:
        - path: /
          pathType: Prefix
```

```bash
helm upgrade --install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall -f values.yaml
```

## Exchanging a bundle

From another machine (the token, or an OIDC bearer, in place of the token):

```bash
curl -sS -H "Authorization: Bearer $PITWALL_SYNC_TOKEN" https://relay.example.com/api/bundle > team.json
pitwall bundle inspect team.json     # what is in it
pitwall import team.json --dry-run  # what it would change here
pitwall import team.json             # merge it (add --config to take its targets)
```

```bash
pitwall export --out team.json      # the same bundle shape, from this machine
curl -sS -X POST -H "Authorization: Bearer $PITWALL_SYNC_TOKEN" \
  -H "Content-Type: application/json" --data @team.json \
  https://relay.example.com/api/bundle
```

`POST /api/bundle?config=1` also replaces the relay's targets. That write is recorded in
Recent changes like a Settings save, and it is refused when the bundle names a GitLab host the
relay doesn't already use (other than gitlab.com), because `GITLAB_TOKEN` is sent to that host.
Add a new GitLab instance in the relay's own Settings first.

The relay moves plain JSON over TLS; for a bundle that travels by other means
(email, a chat), use `pitwall export --encrypt` and `pitwall import`, which
age-encrypts it with a passphrase (README's Team sync section).
