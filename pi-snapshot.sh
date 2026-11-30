# Runs ON the Pi over SSH (server.js reads this file; the Tauri app compiles it in).
# Prints one JSON object: runner scale sets, pods, and the Pi's vitals.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
echo '{"ars":'; kubectl get autoscalingrunnersets -A -o json
echo ',"pods":'; kubectl get pods -A -l actions-ephemeral-runner=True -o json
read -r load _ < /proc/loadavg
temp=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo null)
set -- $(free -b | awk '/^Mem:/ { print $2, $7 }')
printf ',"vitals":{"load":%s,"cpus":%s,"tempMilliC":%s,"memTotal":%s,"memAvailable":%s,"uptime":%s}}\n' \
  "$load" "$(nproc)" "$temp" "$1" "$2" "$(cut -d. -f1 /proc/uptime)"
