# Runs ON a target's control-plane host over SSH, after NS=<namespace> POD=<runner pod> are
# set by the caller (both checked to be plain Kubernetes names first). Prints the end of
# the log the runner is writing for the job it is running: the same lines GitHub shows
# once the job has finished.

fail() { echo "$*" >&2; exit 3; }

if [ -z "$KUBECONFIG" ]; then
  if [ -r "$HOME/.kube/config" ]; then KUBECONFIG=$HOME/.kube/config; else KUBECONFIG=/etc/rancher/k3s/k3s.yaml; fi
fi
export KUBECONFIG

# The runner writes step output in pages under _diag; oldest first gives the log in order.
kubectl --request-timeout=8s exec -n "$NS" "$POD" -c runner -- sh -c \
  'ls -tr "${RUNNER_HOME:-/home/runner}"/_diag/pages/*.log 2>/dev/null | xargs -r cat | tail -c 300000' 2>/dev/null ||
  fail "Couldn't read the log from $POD: the runner may have just finished."
