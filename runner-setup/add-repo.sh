#!/usr/bin/env bash
# Register one or more GitHub repos with the host's runner pool.
# Each repo gets its own namespace (arc-<repo>) so every repo can use the same
# label, `runs-on: pi-k3s`. The namespace gets the LAN-blocking NetworkPolicy and a
# copy of the token stored in arc-runners by set-token.sh.
#
# Usage (on the cluster host):  OWNER=acme ./add-repo.sh my-repo another-repo ...
# Once one repo is registered, Pitwall can add and remove the rest (pi-repo.sh, "Add repo").
# Remove one:         helm -n arc-<repo> uninstall pi-k3s && kubectl delete ns arc-<repo>
set -euo pipefail

OWNER="${OWNER:?Set OWNER to your GitHub user or organization, e.g. OWNER=acme ./add-repo.sh my-repo}"
# The host's own LAN address: runner pods wait until they can no longer reach it (see runner-values.yaml).
HOST_LAN_IP="${HOST_LAN_IP:-$(hostname -I | awk '{print $1}')}"
CHART_VERSION="${CHART_VERSION:-0.15.1}"
HERE="$(cd "$(dirname "$0")" && pwd)"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
HELM="${HELM:-$HOME/.local/bin/helm}"

[ $# -gt 0 ] || { echo "usage: $0 <repo> [repo...]" >&2; exit 1; }
kubectl -n arc-runners get secret gh-pat >/dev/null || { echo "Run set-token.sh first." >&2; exit 1; }

for repo in "$@"; do
  ns="arc-$(echo "$repo" | tr '[:upper:]_.' '[:lower:]--')"
  echo "==> $OWNER/$repo  (namespace $ns)"

  kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  sed "s/namespace: arc-runners/namespace: $ns/" "$HERE/runner-netpol.yaml" | kubectl apply -f - >/dev/null
  kubectl -n arc-runners get secret gh-pat -o json \
    | python3 -c 'import json,sys; s=json.load(sys.stdin); print(json.dumps({"apiVersion":"v1","kind":"Secret","type":s.get("type","Opaque"),"metadata":{"name":"gh-pat"},"data":s["data"]}))' \
    | kubectl -n "$ns" apply -f - >/dev/null

  "$HELM" upgrade --install pi-k3s \
    oci://ghcr.io/actions/actions-runner-controller-charts/gha-runner-scale-set \
    --version "$CHART_VERSION" \
    --namespace "$ns" \
    -f <(sed "s/__HOST_LAN_IP__/$HOST_LAN_IP/" "$HERE/runner-values.yaml") \
    --set githubConfigUrl="https://github.com/$OWNER/$repo" \
    --wait --timeout 3m >/dev/null
  echo "    deployed"
done
