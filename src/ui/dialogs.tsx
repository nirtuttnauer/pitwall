// The two dialogs: runner targets (settings) and the failed-job log.

import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { newTarget, validateConfig } from "../config.js";
import { ExtLink } from "./bits";
import { closeLog, saveConfig, setSettingsOpen, useStore } from "./store";
import type { Config, TargetConfig } from "./types";

type Errors = Record<string, string>; // keyed "index.field", or "_" for the whole form
type Draft = Omit<TargetConfig, "hosts" | "slotsPerNode"> & { hosts: string; slotsPerNode: string };

const toDraft = (t: TargetConfig): Draft => ({ ...t, hosts: t.hosts.join(", "), slotsPerNode: t.slotsPerNode == null ? "" : String(t.slotsPerNode) });
const fromDraft = (d: Draft): TargetConfig => ({
  ...d,
  hosts: d.hosts.split(",").map((h) => h.trim()).filter(Boolean),
  label: d.label.trim(),
  slotsPerNode: d.slotsPerNode === "" ? null : Number(d.slotsPerNode),
});

function Field({ id, name, hint, error, ...input }: { id: string; name: string; hint: React.ReactNode; error?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs">{name}</Label>
      <Input id={id} aria-invalid={!!error} className="h-8 font-mono text-[13px]" spellCheck={false} autoCapitalize="off" {...input} />
      <p className={cn("text-[11px] leading-snug", error ? "text-fail-ink" : "text-muted-foreground")}>{error ?? hint}</p>
    </div>
  );
}

export function SettingsDialog() {
  const { settingsOpen, config } = useStore();
  const [draft, setDraft] = useState<Draft[]>([]);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  // Each time it opens, start from the saved targets (or one blank target on first run).
  useEffect(() => {
    if (!settingsOpen) return;
    const targets = config.targets.length ? config.targets : [newTarget() as TargetConfig];
    setDraft(targets.map(toDraft));
    setErrors({});
  }, [settingsOpen]);

  const edit = (i: number, patch: Partial<Draft>) => setDraft(draft.map((t, k) => (k === i ? { ...t, ...patch } : t)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const checked = validateConfig({ targets: draft.map(fromDraft) });
    setErrors(checked.errors as Errors);
    if (Object.keys(checked.errors).length) return;
    setSaving(true);
    try {
      await saveConfig(checked.config as Config);
      setSettingsOpen(false);
    } catch (err: any) {
      setErrors(err?.errors ?? { _: String(err?.message ?? err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <DialogContent className="max-h-[calc(100vh-3rem)] gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <form onSubmit={submit} noValidate className="flex max-h-[inherit] flex-col">
          <DialogHeader className="p-6 pb-4">
            <DialogTitle>Runner targets</DialogTitle>
            <DialogDescription>Each target is a Kubernetes cluster with Actions Runner Controller. Pitwall connects over SSH and finds its nodes, runner pods and repos.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 overflow-y-auto px-6 pb-2">
            {!draft.length && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No targets yet. Add one for each cluster you want to watch.</p>}
            {draft.map((t, i) => (
              <fieldset key={t.id} className={cn("grid gap-3 rounded-lg border bg-muted/40 p-4", !t.enabled && "opacity-60")}>
                <div className="flex items-center gap-2.5">
                  <Input value={t.name} onChange={(e) => edit(i, { name: e.target.value })} placeholder="Name, e.g. Pi in the closet" aria-label="Target name" aria-invalid={!!errors[`${i}.name`]}
                    className="h-8 flex-1 border-transparent bg-transparent px-0 text-[15px] font-semibold shadow-none focus-visible:px-2" />
                  <Switch checked={t.enabled} onCheckedChange={(enabled) => edit(i, { enabled })} aria-label="Watch this target" />
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${t.name || "target"}`} onClick={() => { setDraft(draft.filter((_, k) => k !== i)); setErrors({}); }}><Trash2 /></Button>
                </div>
                {errors[`${i}.name`] && <p className="text-[11px] text-fail-ink">{errors[`${i}.name`]}</p>}
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Field id={`hosts-${t.id}`} name="SSH hosts" value={t.hosts} onChange={(e) => edit(i, { hosts: e.target.value })} placeholder="my-pi.local, my-pi" error={errors[`${i}.hosts`]}
                      hint="Aliases from ~/.ssh/config or host names, tried in order. Use the cluster's control-plane host." />
                  </div>
                  <Field id={`label-${t.id}`} name="Runner label" value={t.label} onChange={(e) => edit(i, { label: e.target.value })} placeholder="pi-k3s" error={errors[`${i}.label`]}
                    hint={<>The <code className="font-mono">runs-on</code> label your workflows use for these runners.</>} />
                  <Field id={`slots-${t.id}`} name="Bays per node" type="number" min={1} max={32} value={t.slotsPerNode} onChange={(e) => edit(i, { slotsPerNode: e.target.value })} placeholder="Auto" error={errors[`${i}.slotsPerNode`]}
                    hint="Leave on auto to size from each node's CPU and the runner pod's CPU request." />
                </div>
              </fieldset>
            ))}
            {errors._ && <p className="text-xs text-fail-ink">{errors._}</p>}
          </div>
          <DialogFooter className="mt-2 border-t px-6 py-4 sm:justify-between">
            <Button type="button" variant="outline" onClick={() => setDraft([...draft, toDraft(newTarget() as TargetConfig)])}><Plus />Add target</Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setSettingsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={saving}>Save</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const LINE: Record<string, string> = {
  error: "bg-fail/10 font-semibold text-fail-ink shadow-[inset_3px_0_0_var(--fail)]",
  warning: "text-run-ink",
  command: "text-foreground",
  group: "pt-1.5 font-semibold text-foreground",
};

export function LogDialog() {
  const { log } = useStore();
  const firstError = useRef<HTMLSpanElement>(null);
  const ex = log?.excerpt;
  useEffect(() => { firstError.current?.scrollIntoView({ block: "center" }); }, [ex]);
  const note = "border-dashed px-5 py-2 text-xs text-muted-foreground";
  return (
    <Dialog open={!!log} onOpenChange={(open) => { if (!open) closeLog(); }}>
      <DialogContent className="flex h-[min(760px,calc(100vh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[980px]">
        <DialogHeader className="flex-row items-center gap-3 border-b py-3.5 pr-14 pl-5">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-[15px]">{log?.title ?? "Job log"}</DialogTitle>
            <DialogDescription className="truncate text-xs">{log?.sub}</DialogDescription>
          </div>
          {log && <Button asChild variant="outline" size="sm"><ExtLink href={log.url} className="hover:no-underline">Open on GitHub</ExtLink></Button>}
        </DialogHeader>
        <div className="selectable flex-1 overflow-auto bg-muted/50">
          {log?.error ? <p className="px-5 py-7 text-sm text-muted-foreground">{log.error}</p>
            : !ex ? <p className="px-5 py-7 text-sm text-muted-foreground">Loading the log…</p>
            : !ex.lines.length ? <p className="px-5 py-7 text-sm text-muted-foreground">The log is empty.</p>
            : (
              <>
                {ex.skipped > 0 && <div className={cn(note, "border-b")}>{ex.skipped.toLocaleString()} earlier lines not shown</div>}
                <pre className="min-w-max py-3 font-mono text-xs leading-[1.55]">
                  {ex.lines.map((l, i) => <span key={i} ref={i === ex.firstError ? firstError : undefined} className={cn("block px-5 whitespace-pre text-muted-foreground", LINE[l.kind])}>{l.text || " "}</span>)}
                </pre>
                {ex.cut > 0 && <div className={cn(note, "border-t")}>{ex.cut.toLocaleString()} later lines not shown</div>}
              </>
            )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
