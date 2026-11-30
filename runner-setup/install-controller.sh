#!/usr/bin/env bash
# Install the Actions Runner Controller (ARC) on the host's k3s cluster. Safe to re-run.
set -euo pipefail

CHART_VERSION="${CHART_VERSION:-0.15.1}"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
HELM="${HELM:-$HOME/.local/bin/helm}"

"$HELM" upgrade --install arc \
  oci://ghcr.io/actions/actions-runner-controller-charts/gha-runner-scale-set-controller \
  --version "$CHART_VERSION" \
  --namespace arc-systems --create-namespace \
  --wait --timeout 5m

kubectl create namespace arc-runners --dry-run=client -o yaml | kubectl apply -f -
kubectl -n arc-systems get pods
