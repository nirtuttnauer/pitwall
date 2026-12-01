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

# Every call gives up after a few seconds, so a struggling API server can't hang the snapshot.
k() { kubectl --request-timeout=8s "$@"; }

# FULL=0 skips what rarely changes (the scale sets and the node list): the caller reuses
# its last full snapshot for those. Each skipped call is one less process on a busy host.
if [ "${FULL:-1}" = 1 ]; then
  ars=$(k get autoscalingrunnersets -A -o json 2>&1) ||
    fail "No runner scale sets on $(hostname): is Actions Runner Controller installed? ($(echo "$ars" | tail -n 1))"
  nodes=$(k get nodes -o json 2>&1) || fail "Couldn't list the nodes on $(hostname) ($(echo "$nodes" | tail -n 1))"
else
  ars=null nodes=null
fi
pods=$(k get pods -A -l actions-ephemeral-runner=True -o json 2>&1) ||
  fail "The cluster on $(hostname) isn't answering ($(echo "$pods" | tail -n 1))"

echo '{"ars":'; echo "$ars"
echo ',"pods":'; echo "$pods"
echo ',"nodes":'; echo "$nodes"
echo ',"nodeMetrics":'; k get --raw /apis/metrics.k8s.io/v1beta1/nodes 2>/dev/null || echo null
echo ',"podMetrics":'; k get --raw '/apis/metrics.k8s.io/v1beta1/pods?labelSelector=actions-ephemeral-runner%3DTrue' 2>/dev/null || echo null
read -r load _ < /proc/loadavg
temp=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo null)
set -- $(free -b | awk '/^Mem:/ { print $2, $7 }')
# Raspberry Pi power flags (bit 0: under-voltage now) and how often the service manager has
# had to restart k3s: both say "the host is in trouble", which explains jobs that died.
throttled=$(vcgencmd get_throttled 2>/dev/null | sed -n 's/^throttled=\(0x[0-9a-fA-F]*\)$/"\1"/p')
restarts=$(systemctl show k3s -p NRestarts --value 2>/dev/null | grep -E '^[0-9]+$')
printf ',"vitals":{"hostname":"%s","load":%s,"cpus":%s,"tempMilliC":%s,"memTotal":%s,"memAvailable":%s,"uptime":%s,"throttled":%s,"k3sRestarts":%s}}\n' \
  "$(hostname)" "$load" "$(nproc)" "$temp" "$1" "$2" "$(cut -d. -f1 /proc/uptime)" "${throttled:-null}" "${restarts:-null}"
