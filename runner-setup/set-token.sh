#!/usr/bin/env bash
# Store (or rotate) the GitHub fine-grained PAT the runners use. The token is read
# without echo and passed to kubectl on stdin, so it never lands in shell history or argv.
set -euo pipefail
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

read -rsp "Paste the GitHub token (input hidden), then press Enter: " token
echo
case "$token" in
  github_pat_*) ;;
  "") echo "No token entered." >&2; exit 1 ;;
  *) echo "That doesn't look like a fine-grained token (github_pat_...). Not saved." >&2; exit 1 ;;
esac

printf '%s' "$token" | kubectl -n arc-runners create secret generic gh-pat \
  --from-file=github_token=/dev/stdin --dry-run=client -o yaml | kubectl apply -f - >/dev/null
unset token
echo "Saved secret arc-runners/gh-pat."

# Rotate the copy in every connected repo's namespace too.
for ns in $(kubectl get ns -o name | sed -n 's|^namespace/\(arc-.*\)|\1|p'); do
  case "$ns" in arc-runners|arc-systems) continue ;; esac
  kubectl -n arc-runners get secret gh-pat -o json \
    | python3 -c 'import json,sys; s=json.load(sys.stdin); print(json.dumps({"apiVersion":"v1","kind":"Secret","type":s.get("type","Opaque"),"metadata":{"name":"gh-pat"},"data":s["data"]}))' \
    | kubectl -n "$ns" apply -f - >/dev/null
  echo "Updated $ns/gh-pat."
done
