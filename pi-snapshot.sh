# Runs ON a target's control-plane host over SSH (server.js reads this file; the Tauri
# app compiles it in). Prints one JSON object: runner scale sets, runner pods, the
# cluster's nodes and runner pods with live usage, and the SSH host's own vitals.
# Failures print one readable line to stderr, which the dashboard shows as the error.

fail() { echo "$*" >&2; exit 3; }

# Kubeconfig: $KUBECONFIG, else ~/.kube/config, else k3s's (root-only unless made readable).
if [ -z "$KUBECONFIG" ]; then
  if [ -r "$HOME/.kube/config" ]; then KUBECONFIG=$HOME/.kube/config; else KUBECONFIG=/etc/rancher/k3s/k3s.yaml; fi
fi
export KUBECONFIG
command -v kubectl >/dev/null 2>&1 || fail "kubectl isn't installed on $(hostname)"
[ -r "$KUBECONFIG" ] || fail "$(whoami) can't read $KUBECONFIG (see the README's Troubleshooting)"

ars=$(kubectl get autoscalingrunnersets -A -o json 2>&1) ||
  fail "No runner scale sets on $(hostname): is Actions Runner Controller installed? ($(echo "$ars" | tail -n 1))"

echo '{"ars":'; echo "$ars"
echo ',"pods":'; kubectl get pods -A -l actions-ephemeral-runner=True -o json
echo ',"nodes":'; kubectl get nodes -o json
echo ',"nodeMetrics":'; kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes 2>/dev/null || echo null
echo ',"podMetrics":'; kubectl get --raw '/apis/metrics.k8s.io/v1beta1/pods?labelSelector=actions-ephemeral-runner%3DTrue' 2>/dev/null || echo null
read -r load _ < /proc/loadavg
temp=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo null)
set -- $(free -b | awk '/^Mem:/ { print $2, $7 }')
printf ',"vitals":{"hostname":"%s","load":%s,"cpus":%s,"tempMilliC":%s,"memTotal":%s,"memAvailable":%s,"uptime":%s}}\n' \
  "$(hostname)" "$load" "$(nproc)" "$temp" "$1" "$2" "$(cut -d. -f1 /proc/uptime)"
