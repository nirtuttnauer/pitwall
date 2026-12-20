# Runs ON a target's control-plane host over SSH (server.js reads this file; the Tauri app
# compiles it in). Gives one repo its runner scale set, or takes it away, the way
# runner-setup/add-repo.sh does. Instead of reading that script's files it copies a scale set
# already on the cluster: its Helm values, chart version, token secret and network policies.
# So the new repo runs exactly like the others, whatever was tuned on the host.
#
# Set by the caller, already checked: OP=add|remove OWNER=<github owner> REPO=<repo> LABEL=<runs-on label>
# Progress goes to stdout, one line per step. A failure prints one readable line to stderr.

fail() { echo "$*" >&2; exit 3; }
step() { echo "$*"; }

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
host=$(hostname)
command -v kubectl >/dev/null 2>&1 || fail "kubectl isn't installed on $host"
command -v python3 >/dev/null 2>&1 || fail "python3 isn't installed on $host"
[ -r "$KUBECONFIG" ] || fail "$(whoami) can't read $KUBECONFIG (see the README's Troubleshooting)"
HELM=$(command -v helm || ls "$HOME/.local/bin/helm" /usr/local/bin/helm 2>/dev/null | head -n 1)
[ -n "$HELM" ] || fail "helm isn't installed on $host"
k() { kubectl --request-timeout=20s "$@"; }
py() { python3 -c "$@"; }
url="https://github.com/$OWNER/$REPO"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

ars=$(k get autoscalingrunnersets -A -o json 2>&1) ||
  fail "No runner scale sets on $host: is Actions Runner Controller installed? ($(echo "$ars" | tail -n 1))"
# found: how many scale sets serve this repo. ns/release: this repo's scale set, or for a new
# repo the one to copy (preferring one with the same label). peers: scale sets in that namespace.
read -r found ns release peers <<EOF
$(printf '%s' "$ars" | URL="$url" LABEL="$LABEL" py '
import json, os, sys
items = json.load(sys.stdin)["items"]
url = os.environ["URL"].lower()
mine = [s for s in items if s["spec"].get("githubConfigUrl", "").rstrip("/").lower() == url]
others = sorted((s for s in items if s not in mine), key=lambda s: s["spec"].get("runnerScaleSetName") != os.environ["LABEL"])
pick = (mine or others or [None])[0]
if pick is None:
    print(0, "-", "-", 0)
else:
    m = pick["metadata"]
    release = (m.get("annotations") or {}).get("meta.helm.sh/release-name") or (m.get("labels") or {}).get("app.kubernetes.io/instance") or "-"
    print(len(mine), m["namespace"], release, sum(s["metadata"]["namespace"] == m["namespace"] for s in items))
')
EOF

if [ "$OP" = remove ]; then
  [ "$found" != 0 ] || fail "$OWNER/$REPO has no runners on $host."
  [ "$release" != - ] || fail "The scale set in $ns wasn't installed with Helm, so Pitwall can't remove it."
  busy=$(k -n "$ns" get pods -l actions-ephemeral-runner=True --no-headers 2>/dev/null | wc -l)
  [ "$busy" -gt 0 ] && step "Stopping $busy runner pod(s) in $ns"
  step "Uninstalling $release from $ns"
  out=$("$HELM" -n "$ns" uninstall "$release" --wait --timeout 3m 2>&1) || fail "helm uninstall: $(echo "$out" | tail -n 1)"
  # The namespace goes too, but only one of add-repo.sh's: never the controller's or the token's.
  case "$ns" in
  arc-systems | arc-runners) ;;
  arc-*)
    if [ "$peers" = 1 ]; then
      step "Deleting namespace $ns"
      out=$(k delete namespace "$ns" --timeout=2m 2>&1) || fail "Couldn't delete namespace $ns: $(echo "$out" | tail -n 1)"
    fi
    ;;
  esac
  step "Done: $OWNER/$REPO no longer has runners on $host"
  exit 0
fi

[ "$OP" = add ] || fail "Unknown operation."
[ "$found" = 0 ] || fail "$OWNER/$REPO already has runners on $host (namespace $ns)."
[ "$ns" != - ] || fail "No runner scale set on $host to copy settings from. Register the first repo with runner-setup/add-repo.sh."
[ "$release" != - ] || fail "The scale set in $ns wasn't installed with Helm, so there are no settings to copy."
new="arc-$(printf '%s' "$REPO" | tr '[:upper:]_.' '[:lower:]--' | sed 's/-*$//')"
[ ${#new} -le 63 ] || fail "The repo name is too long for a Kubernetes namespace ($new)."
if k get namespace "$new" >/dev/null 2>&1; then
  # Never install over the controller's or the token's namespace, and never over another repo's
  # scale set: "helm upgrade" would re-point that release at this repo and break the other one.
  case "$new" in
  arc-systems | arc-runners) fail "The namespace $new belongs to the controller or its token, not to $OWNER/$REPO." ;;
  esac
  foreign=$(printf '%s' "$ars" | URL="$url" NS="$new" py '
import json, os, sys
url = os.environ["URL"].rstrip("/").lower()
ns = os.environ["NS"]
print(", ".join(sorted({s["spec"].get("githubConfigUrl") or "(a scale set with no repo)"
    for s in json.load(sys.stdin)["items"]
    if s["metadata"]["namespace"] == ns and (s["spec"].get("githubConfigUrl") or "").rstrip("/").lower() != url})))
')
  [ -z "$foreign" ] ||
    fail "The namespace $new already serves $foreign, not $OWNER/$REPO. Remove that repo first, or give this one a different name."
  step "Namespace $new is already there; reusing it"
fi

step "Copying the settings of $release in $ns"
"$HELM" -n "$ns" get values "$release" -o json >"$tmp/values.json" 2>"$tmp/err" ||
  fail "helm get values: $(tail -n 1 "$tmp/err")"
chart=$("$HELM" -n "$ns" list -o json 2>"$tmp/err" | REL="$release" py '
import json, os, sys
for r in json.load(sys.stdin):
    if r["name"] == os.environ["REL"]:
        print(r["chart"].rsplit("-", 1)[1])
') || fail "helm list: $(tail -n 1 "$tmp/err")"
[ -n "$chart" ] || fail "Couldn't tell which chart version $release in $ns uses."
read -r secret label <<EOF
$(py '
import json, sys
v = json.load(open(sys.argv[1])) or {}
s = v.get("githubConfigSecret")
print(s if isinstance(s, str) and s else "-", v.get("runnerScaleSetName") or "-")
' "$tmp/values.json")
EOF
[ "$label" = - ] && label=$LABEL

step "Creating namespace $new"
k create namespace "$new" --dry-run=client -o yaml | k apply -f - >/dev/null 2>"$tmp/err" ||
  fail "Couldn't create namespace $new: $(tail -n 1 "$tmp/err")"

# The network policies that keep job pods off the home network.
policies=$(k -n "$ns" get networkpolicies -o json 2>"$tmp/err") || fail "Couldn't read the network policies in $ns: $(tail -n 1 "$tmp/err")"
count=$(printf '%s' "$policies" | py '
import json, sys
items = [{"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
          "metadata": {"name": p["metadata"]["name"], "labels": p["metadata"].get("labels") or {}},
          "spec": p["spec"]} for p in json.load(sys.stdin)["items"]]
json.dump({"apiVersion": "v1", "kind": "List", "items": items}, open(sys.argv[1], "w"))
print(len(items))
' "$tmp/netpol.json")
case $count in
'' | *[!0-9]*) fail "Couldn't read the network policies in $ns." ;;
esac
if [ "$count" -gt 0 ]; then
  step "Copying $count network polic$([ "$count" = 1 ] && echo y || echo ies)"
  k -n "$new" apply -f "$tmp/netpol.json" >/dev/null 2>"$tmp/err" || fail "Couldn't copy the network policies: $(tail -n 1 "$tmp/err")"
fi

# The GitHub token the runners register with: a copy of the secret the other scale set uses.
if [ "$secret" != - ]; then
  step "Copying the GitHub token secret ($secret)"
  k -n "$ns" get secret "$secret" -o json 2>"$tmp/err" | py '
import json, sys
s = json.load(sys.stdin)
print(json.dumps({"apiVersion": "v1", "kind": "Secret", "type": s.get("type", "Opaque"), "metadata": {"name": s["metadata"]["name"]}, "data": s["data"]}))
' | k -n "$new" apply -f - >/dev/null 2>>"$tmp/err" || fail "Couldn't copy the token secret: $(tail -n 1 "$tmp/err")"
fi

step "Installing the scale set (chart $chart); this can take a minute"
out=$("$HELM" upgrade --install "$release" \
  oci://ghcr.io/actions/actions-runner-controller-charts/gha-runner-scale-set \
  --version "$chart" --namespace "$new" -f "$tmp/values.json" \
  --set githubConfigUrl="$url" --wait --timeout 3m 2>&1) || fail "helm install: $(echo "$out" | tail -n 1)"

# The controller now starts a listener that registers the scale set with GitHub. A token that
# doesn't cover this repo shows up here, as a listener that keeps failing.
step "Waiting for GitHub to accept the scale set"
for _ in $(seq 1 30); do
  sleep 3
  read -r lns lname <<EOF
$(k get autoscalinglisteners -A -o json 2>/dev/null | NS="$new" py '
import json, os, sys
for l in json.load(sys.stdin)["items"]:
    if l["spec"].get("autoscalingRunnerSetNamespace") == os.environ["NS"]:
        print(l["metadata"]["namespace"], l["metadata"]["name"]); break
else:
    print("-", "-")
')
EOF
  [ "$lname" = - ] && continue
  read -r phase restarts <<EOF
$(k -n "$lns" get pod "$lname" -o json 2>/dev/null | py '
import json, sys
p = json.load(sys.stdin)
cs = (p.get("status") or {}).get("containerStatuses") or [{}]
print(p["status"].get("phase", "Pending"), sum(c.get("restartCount", 0) for c in cs))
' 2>/dev/null || echo "Pending 0")
EOF
  if [ "$restarts" -gt 0 ] || [ "$phase" = Failed ]; then
    why=$( (k -n "$lns" logs "$lname" --previous --tail=50 || k -n "$lns" logs "$lname" --tail=50) 2>/dev/null |
      grep -iE 'error|fail|40[134]' | tail -n 1 | cut -c1-300)
    fail "The scale set is installed, but GitHub refused its listener${why:+ ($why)}. Does the token on $host cover $OWNER/$REPO? Fix the token, or remove the repo again."
  fi
  if [ "$phase" = Running ]; then
    running=$((${running:-0} + 1))
    # Running for a few checks in a row: it has talked to GitHub and stayed up.
    if [ "$running" -ge 4 ]; then
      step "Done: $OWNER/$REPO can use runs-on: $label"
      exit 0
    fi
  else
    running=0 # not in a row otherwise: a flapping listener is not "Done"
  fi
done
step "Installed. The listener hasn't settled yet; watch for $OWNER/$REPO's jobs to start (runs-on: $label)."
