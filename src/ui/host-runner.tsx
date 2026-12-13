// This machine as a runner: register the computer Pitwall runs on as a self-hosted GitHub
// Actions runner in one step, see it on Now with this machine's CPU and memory, and remove it
// cleanly. Off until you register one: nothing is downloaded or registered before you press
// Register, and a request that would let public repos run code here needs your explicit OK.

import { Check, CircleAlert, Cpu, LoaderCircle, ShieldAlert, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn, errorText } from "@/lib/utils";
import { newTarget } from "../config.js";
import { ago } from "../format.js";
import { addHostTarget, DEFAULT_LABEL, dropHostTarget } from "../hostrunner.js";
import { Section } from "./bits";
import { now as clock, saveConfig, useStore } from "./store";
import { addHostRunner, checkHostRunner, hostRunnerStatus, removeHostRunner } from "./store/source";
import type { HostRunner, HostRunnerCheck, HostRunnerInput, HostRunnerStatus, TargetConfig } from "./types";

interface Run {
  what: string;
  lines: string[];
  status: "running" | "ok" | "failed";
  result: string;
}

const EMPTY: HostRunnerInput = { scope: "repos", repos: "", org: "", group: "", watch: "", labels: "", name: "" };

export function HostRunnerSection() {
  const { config, demo } = useStore();
  const [status, setStatus] = useState<HostRunnerStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const reload = useCallback(
    () =>
      hostRunnerStatus()
        .then((s) => {
          setStatus(s);
          setLoadError("");
        })
        .catch((e) => setLoadError(errorText(e))),
    [],
  );
  useEffect(() => {
    reload();
  }, [reload]);

  const remove = async (r: HostRunner) => {
    setRun({ what: `Removing ${r.name}`, lines: [], status: "running", result: "" });
    const onLine = (line: string) => setRun((x) => x && { ...x, lines: [...x.lines, line] });
    try {
      const result = await removeHostRunner(r.name, onLine);
      setRun((x) => x && { ...x, status: "ok", result });
      const left = ((await hostRunnerStatus().catch(() => null))?.runners ?? []).filter((x) => x.name !== r.name);
      const targets = dropHostTarget(config.targets, r.label, left) as TargetConfig[];
      if (targets !== config.targets) await saveConfig({ ...config, targets });
    } catch (e) {
      setRun((x) => x && { ...x, status: "failed", result: errorText(e) });
    } finally {
      reload();
    }
  };

  const runners = status?.runners ?? [];
  const busy = run?.status === "running" || !!status?.busy;
  return (
    <Section
      title="This machine as a runner"
      note="off until you register it"
      action={
        status?.available && (
          <Button variant="outline" disabled={busy} onClick={() => setOpen(true)} aria-haspopup="dialog">
            <Cpu />
            {runners.length ? "Add another" : "Register this machine"}
          </Button>
        )
      }
    >
      <Card className="gap-0 py-0">
        {runners.length ? (
          <ul>
            {runners.map((r) => (
              <RunnerRow key={r.name} r={r} busy={busy} onRemove={() => remove(r)} />
            ))}
          </ul>
        ) : (
          <CardContent className="py-6 text-sm text-muted-foreground">
            {loadError ||
              (status && !status.available
                ? status.reason
                : "Let GitHub Actions jobs run on the computer Pitwall is running on. Pitwall downloads GitHub's runner, checks it, registers it with your repos and keeps it running; Remove undoes all of it.")}
          </CardContent>
        )}
      </Card>
      {run && <Progress run={run} onDismiss={() => setRun(null)} />}
      {status?.available && !demo && (
        <SetupDialog
          open={open}
          onOpenChange={setOpen}
          status={status}
          onDone={async (input, result) => {
            setOpen(false);
            setRun({ what: "Registered this machine", lines: [], status: "ok", result });
            await reload();
            // Show the new runners on Now, with this machine's CPU and memory.
            const labels = input.labels.split(",").map((l) => l.trim());
            const label = labels.find(Boolean) || DEFAULT_LABEL;
            const watch = (input.scope === "org" ? input.watch : input.repos)
              .split(",")
              .map((r) => r.trim().replace(/^https:\/\/github\.com\//, ""))
              .filter(Boolean);
            const targets = addHostTarget(config.targets, { label, watch }, newTarget().id) as TargetConfig[];
            if (targets !== config.targets)
              await saveConfig({ ...config, targets }).catch((e) =>
                setRun((x) => x && { ...x, result: `${x.result} Couldn't add it to your targets: ${errorText(e)}` }),
              );
          }}
        />
      )}
    </Section>
  );
}

function RunnerRow({ r, busy, onRemove }: { r: HostRunner; busy: boolean; onRemove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const where = r.repo ?? `${r.org}${r.group ? ` · ${r.group}` : ""}`;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-5 py-4 first:border-t-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{r.name}</span>
          {r.running === false && (
            <Badge variant="outline" className="text-fail-ink">
              stopped
            </Badge>
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          {where} · runs-on: [self-hosted, {r.label}] · {SERVICE[r.service]} · runner {r.version} · added{" "}
          {ago(clock() - r.at)}
        </div>
      </div>
      {confirm ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Unregister it and delete its files?</span>
          <Button size="sm" variant="destructive" disabled={busy} onClick={onRemove}>
            Remove
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
            Keep
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(true)}>
          <Trash2 />
          Remove
        </Button>
      )}
    </li>
  );
}

const SERVICE: Record<HostRunner["service"], string> = {
  launchd: "starts with your login",
  systemd: "a systemd user service",
  process: "started by Pitwall",
};

function Field({
  id,
  name,
  hint,
  error,
  ...input
}: { id: string; name: string; hint: React.ReactNode; error?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{name}</Label>
      <Input id={id} aria-invalid={!!error} spellCheck={false} autoCapitalize="off" {...input} />
      <p className={cn("text-xs leading-snug", error ? "text-fail-ink" : "text-muted-foreground")}>{error ?? hint}</p>
    </div>
  );
}

/**
 * The form. Check asks GitHub what the request would expose (registers nothing); Register is
 * only offered once a check passed, and a risky one also needs "I understand" ticked.
 */
function SetupDialog({
  open,
  onOpenChange,
  status,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: HostRunnerStatus;
  onDone: (input: HostRunnerInput, result: string) => void;
}) {
  const [input, setInput] = useState<HostRunnerInput>(EMPTY);
  const [checked, setChecked] = useState<HostRunnerCheck | null>(null);
  const [accept, setAccept] = useState(false);
  const [phase, setPhase] = useState<"edit" | "checking" | "registering">("edit");
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setInput(EMPTY);
    setChecked(null);
    setAccept(false);
    setPhase("edit");
    setLines([]);
    setError("");
  }, [open]);
  // Any change asks for a new check, so what you accepted is what gets registered.
  const edit = (patch: Partial<HostRunnerInput>) => {
    setInput((d) => ({ ...d, ...patch }));
    setChecked(null);
    setAccept(false);
    setError("");
  };
  const errors = checked?.errors ?? {};
  const ok = checked && !Object.keys(errors).length;
  const risky = !!checked?.reasons.length;

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setPhase("checking");
    setError("");
    try {
      setChecked(await checkHostRunner(input));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPhase("edit");
    }
  }
  async function register() {
    setPhase("registering");
    setLines([]);
    setError("");
    const req = { ...input, acceptPublic: risky && accept };
    try {
      const result = await addHostRunner(req, (l) => setLines((x) => [...x, l]));
      onDone(req, result);
    } catch (err) {
      setError(errorText(err));
      setPhase("edit");
    }
  }

  const registering = phase === "registering";
  const repos = input.scope === "repos";
  return (
    <Dialog open={open} onOpenChange={(o) => !registering && onOpenChange(o)}>
      <DialogContent className="max-h-[min(760px,calc(100vh-4rem))] overflow-y-auto sm:max-w-[540px]">
        <form onSubmit={check} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Register this machine as a runner</DialogTitle>
            <DialogDescription>
              Pitwall downloads GitHub's runner for {status.hostname}, checks it against GitHub's published checksum,
              registers it with your GitHub sign-in and keeps it running. It runs as you, not as an administrator.
            </DialogDescription>
          </DialogHeader>
          <Alert>
            <ShieldAlert />
            <AlertTitle>Jobs run on this computer, as you</AlertTitle>
            <AlertDescription>
              <p>
                A workflow on this runner can read your files and use your network. On a public repo, anyone who opens a
                pull request from a fork can try to run code here. Use private repos, or an organization runner group
                that doesn't allow public repos.
              </p>
            </AlertDescription>
          </Alert>
          <fieldset disabled={registering} className="grid gap-4">
            <div className="grid gap-1.5">
              <Label id="hr-scope">For</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                aria-labelledby="hr-scope"
                value={input.scope}
                onValueChange={(v) => v && edit({ scope: v as HostRunnerInput["scope"] })}
                className="w-full"
              >
                <ToggleGroupItem value="repos" className="flex-1">
                  Repos
                </ToggleGroupItem>
                <ToggleGroupItem value="org" className="flex-1">
                  An organization
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
            {repos ? (
              <Field
                id="hr-repos"
                name="Repos"
                value={input.repos}
                onChange={(e) => edit({ repos: e.target.value })}
                placeholder="octo-org/app, octo-org/api"
                hint="Up to 5, separated by commas. Each gets its own runner; you need admin rights on each."
                error={errors.repos}
              />
            ) : (
              <>
                <Field
                  id="hr-org"
                  name="Organization"
                  value={input.org}
                  onChange={(e) => edit({ org: e.target.value })}
                  placeholder="octo-org"
                  hint="One runner for the organization's repos; you need to be an owner."
                  error={errors.org}
                />
                <Field
                  id="hr-group"
                  name="Runner group"
                  value={input.group}
                  onChange={(e) => edit({ group: e.target.value })}
                  placeholder="Default"
                  hint="Leave empty for the default group. A group limited to private repos is safest."
                  error={errors.group}
                />
                <Field
                  id="hr-watch"
                  name="Repos to show"
                  value={input.watch}
                  onChange={(e) => edit({ watch: e.target.value })}
                  placeholder="octo-org/app"
                  hint="Whose jobs Pitwall shows for this runner, separated by commas."
                  error={errors.watch}
                />
              </>
            )}
            <Field
              id="hr-labels"
              name="Labels"
              value={input.labels}
              onChange={(e) => edit({ labels: e.target.value })}
              placeholder={DEFAULT_LABEL}
              hint={`Workflows pick this machine with runs-on: [self-hosted, ${input.labels.split(",")[0]?.trim() || DEFAULT_LABEL}].`}
              error={errors.labels}
            />
            <Field
              id="hr-name"
              name="Runner name"
              value={input.name}
              onChange={(e) => edit({ name: e.target.value })}
              placeholder={status.defaultName}
              hint="How it shows on GitHub. With several repos, each runner adds the repo's name."
              error={errors.name}
            />
          </fieldset>
          {ok && !risky && (
            <p className="flex items-center gap-2 text-sm text-pass-ink">
              <Check className="size-4" />
              Only private repos can use it. Ready to register.
            </p>
          )}
          {ok && risky && (
            <div className="grid gap-2 rounded-md border border-fail/50 bg-fail/5 px-3.5 py-3 text-sm">
              <ul className="grid list-disc gap-1 pl-4 text-fail-ink">
                {checked.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={accept}
                  disabled={registering}
                  onChange={(e) => setAccept(e.target.checked)}
                />
                <span>I understand that people I don't know could run code on this computer, and I want to go on.</span>
              </label>
            </div>
          )}
          {registering && (
            <ol className="grid gap-0.5 font-mono text-xs text-muted-foreground" role="status" aria-live="polite">
              {lines.map((l, i) => (
                <li key={i} className={cn(i === lines.length - 1 && "text-foreground")}>
                  {l}
                </li>
              ))}
              {!lines.length && <li>Starting…</li>}
            </ol>
          )}
          {error && <p className="text-sm break-words text-fail-ink">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={registering} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {ok ? (
              <Button type="button" disabled={registering || (risky && !accept)} onClick={register}>
                {registering && <LoaderCircle className="animate-spin" />}
                {registering ? "Registering…" : "Register"}
              </Button>
            ) : (
              <Button type="submit" disabled={phase === "checking"}>
                {phase === "checking" && <LoaderCircle className="animate-spin" />}
                Check
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Progress({ run, onDismiss }: { run: Run; onDismiss: () => void }) {
  return (
    <div
      className={cn(
        "rounded-md border px-3.5 py-3 text-sm",
        run.status === "failed" && "border-fail/50 bg-fail/5",
        run.status === "ok" && "border-pass/50 bg-pass/5",
      )}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 font-medium">
        {run.status === "running" && <LoaderCircle className="size-4 animate-spin text-run-ink" />}
        {run.status === "ok" && <Check className="size-4 text-pass-ink" />}
        {run.status === "failed" && <CircleAlert className="size-4 text-fail-ink" />}
        <span className="min-w-0 flex-1 truncate">
          {run.what}
          {run.status === "failed" && " failed"}
        </span>
        {run.status !== "running" && (
          <Button variant="ghost" size="icon-xs" onClick={onDismiss} aria-label="Dismiss">
            <X />
          </Button>
        )}
      </div>
      {run.lines.length > 0 && (
        <ol className="mt-2 grid gap-0.5 font-mono text-xs text-muted-foreground">
          {run.lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      )}
      {run.result && (
        <p
          className={cn("mt-2 text-[13px] break-words", run.status === "failed" ? "text-fail-ink" : "text-foreground")}
        >
          {run.result}
        </p>
      )}
    </div>
  );
}
