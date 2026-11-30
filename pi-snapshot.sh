# Runs ON a target's control-plane host over SSH (server.js reads this file; the Tauri
# app compiles it in). Prints one JSON object: runner scale sets, runner pods, the
# cluster's nodes with live usage, and the SSH host's own vitals.
export KUBECONFIG=${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}
echo '{"ars":'; kubectl get autoscalingrunnersets -A -o json
echo ',"pods":'; kubectl get pods -A -l actions-ephemeral-runner=True -o json
echo ',"nodes":'; kubectl get nodes -o json
echo ',"nodeMetrics":'; kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes 2>/dev/null || echo null
read -r load _ < /proc/loadavg
temp=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo null)
set -- $(free -b | awk '/^Mem:/ { print $2, $7 }')
printf ',"vitals":{"hostname":"%s","load":%s,"cpus":%s,"tempMilliC":%s,"memTotal":%s,"memAvailable":%s,"uptime":%s}}\n' \
  "$(hostname)" "$load" "$(nproc)" "$temp" "$1" "$2" "$(cut -d. -f1 /proc/uptime)"
