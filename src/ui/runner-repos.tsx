// Which repos have runners: add one from your GitHub repos, or take one away, without
// running runner-setup/add-repo.sh by hand. The work runs on the target's host (pi-repo.sh)
// and its progress shows here line by line.

import { Check, CircleAlert, Info, LoaderCircle, Lock, Plus, RotateCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn, errorText } from "@/lib/utils";
import { ago } from "../format.js";
import { now as clock, useStore } from "./store";
import { addableRepos, changeRepo, demo } from "./store/source";
import type { AddableRepo, RepoChange } from "./types";

/** The parts of a polled target this screen reads. */
interface LiveTarget {
  id: string;
  name: string;
  label: string;
  ok: boolean;
  source?: "ssh" | "github";
  repos?: { owner: string; name: string; url: string }[];
}

interface Run extends RepoChange {
  lines: string[];
  status: "running" | "ok" | "failed";
  result: string;
}

const key = (owner: string, name: string) => `${owner}/${name}`;

/** The section's button, and the dialog it opens. The dialog's work outlives closing it. */
export function RunnerRepos() {
  const { data } = useStore();
  // Only clusters get runners from here; plain runners are registered on GitHub.
  const targets = ((data?.targets ?? []) as unknown as LiveTarget[]).filter((t) => t.id && t.source !== "github");
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [addable, setAddable] = useState<{ list: AddableRepo[] | null; error: string | null; loading: boolean }>({
    list: null,
    error: null,
    loading: false,
  });
  const target = targets.find((t) => t.id === targetId) ?? targets.find((t) => t.ok) ?? targets[0];

  const loadSeq = useRef(0);
  const load = useCallback(async (id: string) => {
    const seq = ++loadSeq.current;
    setAddable((a) => ({ ...a, loading: true, error: null }));
    try {
      const list = await addableRepos(id);
      if (seq === loadSeq.current) setAddable({ list, error: null, loading: false });
    } catch (e) {
      if (seq === loadSeq.current) setAddable({ list: null, error: errorText(e), loading: false });
    }
  }, []);
  useEffect(() => {
    if (open && target?.id) load(target.id);
  }, [open, target?.id, load]);

  const start = async (change: RepoChange) => {
    setRun({ ...change, lines: [], status: "running", result: "" });
    const onLine = (line: string) => setRun((r) => r && { ...r, lines: [...r.lines, line] });
    try {
      const result = await changeRepo(change, onLine);
      setRun((r) => r && { ...r, status: "ok", result });
    } catch (e) {
      setRun((r) => r && { ...r, status: "failed", result: errorText(e) });
    }
  };

  if (!targets.length) return null;
  const busy = run?.status === "running";
  return (
    <>
      <Button variant="outline" size="xs" onClick={() => setOpen(true)} aria-haspopup="dialog">
        {busy ? <LoaderCircle className="animate-spin" /> : <Plus />}
        {busy ? `${run.op === "add" ? "Adding" : "Removing"} ${run.repo}…` : "Add repo"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[min(720px,calc(100vh-4rem))] flex-col gap-4 sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle>Repos with runners</DialogTitle>
            <DialogDescription>
              Each repo gets its own runner scale set{target ? ` on ${target.name}` : ""}, set up like the ones already
              there. Its workflows use <code className="font-mono text-xs">runs-on: {target?.label}</code>.
            </DialogDescription>
          </DialogHeader>
          {targets.length > 1 && (
            <fieldset className="flex flex-wrap gap-1.5">
              <legend className="sr-only">Target</legend>
              {targets.map((t) => (
                <Button
                  key={t.id}
                  size="xs"
                  variant={t.id === target?.id ? "secondary" : "ghost"}
                  aria-pressed={t.id === target?.id}
                  disabled={busy}
                  onClick={() => setTargetId(t.id)}
                >
                  {t.name}
                </Button>
              ))}
            </fieldset>
          )}
          {run && <Progress run={run} onDismiss={() => setRun(null)} />}
          {target && (
            <div className="-mx-6 grid min-h-0 flex-1 gap-5 overflow-y-auto px-6">
              <Registered target={target} busy={busy} onRemove={start} jobs={data?.jobs ?? {}} />
              <Addable
                target={target}
                state={addable}
                busy={busy}
                now={clock()}
                onAdd={start}
                onRetry={() => load(target.id)}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Progress({ run, onDismiss }: { run: Run; onDismiss: () => void }) {
  const verb =
    run.op === "add" ? (run.status === "running" ? "Adding" : "Add") : run.status === "running" ? "Removing" : "Remove";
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
          {verb} {run.owner}/{run.repo}
          {run.status === "failed" && " failed"}
        </span>
        {run.status !== "running" && (
          <Button variant="ghost" size="icon-xs" onClick={onDismiss} aria-label="Dismiss">
            <X />
          </Button>
        )}
      </div>
      <ol className="mt-2 grid gap-0.5 font-mono text-xs text-muted-foreground">
        {run.lines.map((l, i) => (
          <li key={i} className={cn(i === run.lines.length - 1 && run.status === "running" && "text-foreground")}>
            {l}
          </li>
        ))}
        {run.status === "running" && !run.lines.length && <li>Connecting…</li>}
      </ol>
      {run.status === "failed" && <p className="mt-2 text-[13px] break-words text-fail-ink">{run.result}</p>}
    </div>
  );
}

function Registered({
  target,
  busy,
  onRemove,
  jobs,
}: {
  target: LiveTarget;
  busy: boolean;
  onRemove: (c: RepoChange) => void;
  jobs: Record<string, { status: string }[]>;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const repos = target.repos ?? [];
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">Have runners ({repos.length})</h3>
      {!repos.length && <p className="text-sm text-muted-foreground">None yet.</p>}
      <ul className="divide-y rounded-md border">
        {repos.map((r) => {
          const k = key(r.owner, r.name);
          const running = (jobs[k] ?? []).filter((j) => j.status === "in_progress").length;
          return (
            <li key={k} className="px-3 py-2 text-sm">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                {running > 0 && (
                  <Badge variant="outline" className="border-transparent bg-run/15 text-run-ink">
                    {running} running
                  </Badge>
                )}
                {confirm !== k && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground hover:text-fail-ink"
                    disabled={busy}
                    onClick={() => setConfirm(k)}
                  >
                    Remove
                  </Button>
                )}
              </div>
              {confirm === k && (
                <div className="reveal mt-2 grid gap-2 rounded-md bg-muted/60 px-3 py-2.5 text-[13px]">
                  <p>
                    Remove the runners for <b>{k}</b>?{" "}
                    {running > 0 && `Its ${running} running job${running === 1 ? "" : "s"} will stop. `}
                    Its workflows with <code className="font-mono text-xs">runs-on: {target.label}</code> will wait
                    until it is added again.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      size="xs"
                      variant="destructive"
                      onClick={() => {
                        setConfirm(null);
                        onRemove({ op: "remove", targetId: target.id, owner: r.owner, repo: r.name });
                      }}
                    >
                      Remove runners
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setConfirm(null)}>
                      Keep
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Addable({
  target,
  state,
  busy,
  now,
  onAdd,
  onRetry,
}: {
  target: LiveTarget;
  state: { list: AddableRepo[] | null; error: string | null; loading: boolean };
  busy: boolean;
  now: number;
  onAdd: (c: RepoChange) => void;
  onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  // The browser demo's server and the app's demo both answer with a sentence that starts this way.
  const demoNote = demo || /^This is the demo/.test(state.error ?? "");
  const owners = new Set((target.repos ?? []).map((r) => r.owner));
  // GitHub's list holds every repo you administer; the ones with runners are left out here, from
  // the live snapshot, so a repo moves between the lists as soon as a change shows up.
  const served = new Set((target.repos ?? []).map((r) => key(r.owner, r.name).toLowerCase()));
  const list = (state.list ?? []).filter(
    (r) =>
      !served.has(key(r.owner, r.name).toLowerCase()) &&
      (!q || r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)),
  );
  return (
    <section className="pb-1">
      <div className="mb-1.5 flex items-center gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">Add one of your repos</h3>
        {state.loading && <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />}
      </div>
      {state.error ? (
        // The demo has nothing to list, which is information, not a failure; a real failure is red and can be retried.
        <div
          className={cn(
            "flex items-start gap-2 rounded-md border px-3 py-2.5 text-[13px]",
            demoNote ? "bg-muted/50 text-muted-foreground" : "border-fail/40 text-fail-ink",
          )}
        >
          {demoNote ? <Info className="mt-0.5 size-4 shrink-0" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" />}
          <span className="min-w-0 flex-1 break-words">
            {demoNote ? state.error : `Couldn't list your GitHub repos: ${state.error}`}
          </span>
          {!demoNote && (
            <Button variant="ghost" size="xs" onClick={onRetry}>
              <RotateCw /> Retry
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a repo"
              className="h-8 pl-8 text-sm"
              aria-label="Find a repo"
            />
          </div>
          {state.list && !list.length && (
            <p className="px-1 text-sm text-muted-foreground">
              {q ? "No repo matches." : "Every repo you administer already has runners here."}
            </p>
          )}
          {!state.list && state.loading && <p className="px-1 text-sm text-muted-foreground">Asking GitHub…</p>}
          <ul className="divide-y rounded-md border empty:hidden">
            {list.map((r) => (
              <li key={key(r.owner, r.name)} className="flex items-center gap-3 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium">
                      {!owners.has(r.owner) && owners.size > 0 && (
                        <span className="font-normal text-muted-foreground">{r.owner}/</span>
                      )}
                      {r.name}
                    </span>
                    {r.private && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private" />}
                    {r.pushedAt && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        pushed {ago(Date.parse(r.pushedAt), now)}
                      </span>
                    )}
                  </div>
                  {r.description && <p className="truncate text-xs text-muted-foreground">{r.description}</p>}
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAdd({ op: "add", targetId: target.id, owner: r.owner, repo: r.name })}
                >
                  <Plus /> Add
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
