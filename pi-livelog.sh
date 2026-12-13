# Runs ON a target's control-plane host over SSH, after NS=<namespace> POD=<runner pod> are
# set by the caller (both checked to be plain Kubernetes names first). Prints the end of
# the log the runner is writing for the job it is running: the same lines GitHub shows
# once the job has finished.

fail() { echo "$*" >&2; exit 3; }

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

# The runner writes step output in pages under _diag; oldest first gives the log in order.
kubectl --request-timeout=8s exec -n "$NS" "$POD" -c runner -- sh -c \
  'ls -tr "${RUNNER_HOME:-/home/runner}"/_diag/pages/*.log 2>/dev/null | xargs -r cat | tail -c 300000' 2>/dev/null ||
  fail "Couldn't read the log from $POD: the runner may have just finished."
