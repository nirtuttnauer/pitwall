# Runs ON a target's control-plane host over SSH (server.js reads this file; the Tauri
# app compiles it in). Prints one JSON object: runner scale sets, runner pods, the
# cluster's nodes and runner pods with live usage, and the SSH host's own vitals.
# Failures print one readable line to stderr, which the dashboard shows as the error.

fail() { echo "$*" >&2; exit 3; }

# Kubeconfig: $KUBECONFIG, else ~/.kube/config, else k3s's (root-only unless made readable).
if [ -z "$KUBECONFIG" ]; then
  if [ -r "$HOME/.kube/config" ]; then KUBECONFIG=$HOME/.kube/config
  elif [ -n "$KUBERNETES_SERVICE_HOST" ]; then
    # In a pod (the Helm chart's in-cluster target): the pod's service account. kubectl only
    # finds it alone when given no flags, and every call here has some, so spell it out.
    sa=/var/run/secrets/kubernetes.io/serviceaccount api=$KUBERNETES_SERVICE_HOST
    case $api in *:*) api="[$api]" ;; esac
    KUBECONFIG=${TMPDIR:-/tmp}/pitwall-in-cluster.kubeconfig
    printf 'apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: "https://%s:%s", certificate-authority: %s/ca.crt}}]\nusers: [{name: u, user: {tokenFile: %s/token}}]\ncontexts: [{name: c, context: {cluster: c, user: u}}]\ncurrent-context: c\n' \
      "$api" "${KUBERNETES_SERVICE_PORT:-443}" "$sa" "$sa" > "$KUBECONFIG.$$" && mv "$KUBECONFIG.$$" "$KUBECONFIG"
  else KUBECONFIG=/etc/rancher/k3s/k3s.yaml; fi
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
# Memory and swap from /proc/meminfo, as free(1) reads them (a slim container image has no free).
set -- $(awk '/^MemTotal:/ { t = $2 } /^MemAvailable:/ { a = $2 } END { printf "%.0f %.0f", t * 1024, a * 1024 }' /proc/meminfo)
# Raspberry Pi power flags (bit 0: under-voltage now) and how often the service manager has
# had to restart k3s: both say "the host is in trouble", which explains jobs that died.
throttled=$(vcgencmd get_throttled 2>/dev/null | sed -n 's/^throttled=\(0x[0-9a-fA-F]*\)$/"\1"/p')
restarts=$(systemctl show k3s -p NRestarts --value 2>/dev/null | grep -E '^[0-9]+$')
# Counters for the machine page's graphs: the caller turns two readings into rates.
# CPU time (busy and total jiffies), bytes read and written on whole disks, bytes in and out
# on physical network interfaces (veth and bridges would count pod traffic twice).
cpustat=$(awk '/^cpu / { idle = $5 + $6; total = 0; for (i = 2; i <= 9; i++) total += $i; print "[" total - idle "," total "]" }' /proc/stat)
diskio=$(awk '$3 ~ /^(mmcblk[0-9]+|sd[a-z]+|nvme[0-9]+n[0-9]+|vd[a-z]+)$/ { r += $6; w += $10; n++ }
  END { if (n) printf "[%.0f,%.0f]", r * 512, w * 512; else print "null" }' /proc/diskstats)
net=$(awk 'NR > 2 { sub(/:/, " "); if ($1 ~ /^(eth|en|wl|usb)/) { rx += $2; tx += $10; n++ } }
  END { if (n) printf "[%.0f,%.0f]", rx, tx; else print "null" }' /proc/net/dev)
# The root filesystem (k3s keeps images and volumes under /var/lib/rancher, usually on it).
disk=$(df -P -B1 / 2>/dev/null | awk 'NR == 2 { printf "[%s,%s]", $2, $3 }')
freq=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq 2>/dev/null | grep -E '^[0-9]+$')
swap=$(awk '/^SwapTotal:/ { t = $2 } /^SwapFree:/ { f = $2 } END { printf "[%.0f,%.0f]", t * 1024, (t - f) * 1024 }' /proc/meminfo)
printf ',"vitals":{"hostname":"%s","load":%s,"cpus":%s,"tempMilliC":%s,"memTotal":%s,"memAvailable":%s,"uptime":%s,"throttled":%s,"k3sRestarts":%s,"cpuStat":%s,"diskIo":%s,"net":%s,"disk":%s,"freqKHz":%s,"swap":%s}}\n' \
  "$(hostname)" "$load" "$(nproc)" "$temp" "$1" "$2" "$(cut -d. -f1 /proc/uptime)" "${throttled:-null}" "${restarts:-null}" \
  "${cpustat:-null}" "${diskio:-null}" "${net:-null}" "${disk:-null}" "${freq:-null}" "${swap:-null}"
