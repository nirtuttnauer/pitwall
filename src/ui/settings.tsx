// Settings: the runner targets Pitwall watches, and how the app looks and notifies.

import { Pencil, Plus, RefreshCw, Server, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn, errorText } from "@/lib/utils";
import { newTarget, validateConfig } from "../config.js";
import { timeLabel } from "../format.js";
import { ExtLink, Field, Section } from "./bits";
import { HostRunnerSection } from "./host-runner";
import { accessFix } from "./logic";
import { PluginSlot, useLoadedPlugins } from "./plugins";
import { CopyCommand } from "./runners";
import {
  checkNow,
  installUpdate,
  readAudit,
  type State,
  saveConfig,
  setAutoUpdate,
  setNotify,
  setTargetDialog,
  setTheme,
  setupNotifications,
  tauri,
  useStore,
} from "./store";
import type { AuditEntry, Config, Model, Notify, TargetConfig, Theme } from "./types";

type Draft = Omit<TargetConfig, "hosts" | "repos" | "slotsPerNode" | "source" | "host" | "group" | "instance"> & {
  source: "ssh" | "github" | "gitlab";
  hosts: string;
  repos: string;
  group: string;
  instance: boolean;
  host: string;
  slotsPerNode: string;
};
const toDraft = (t: TargetConfig): Draft => ({
  ...t,
  source: t.source === "github" ? "github" : t.source === "gitlab" ? "gitlab" : "ssh",
  hosts: t.hosts.join(", "),
  repos: (t.repos ?? []).join(", "),
  group: t.group ?? "",
  instance: t.instance === true,
  host: t.host ?? "",
  slotsPerNode: t.slotsPerNode == null ? "" : String(t.slotsPerNode),
});
const split = (text: string) =>
  text
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
const fromDraft = (d: Draft): TargetConfig => {
  // instance is a GitLab-only field: kept when it is on, left out otherwise.
  const { instance, ...rest } = d;
  return {
    ...rest,
    hosts: d.source === "ssh" ? split(d.hosts) : [],
    repos: d.source === "ssh" ? [] : split(d.repos),
    group: d.source === "gitlab" ? d.group.trim() : "",
    host: d.source === "gitlab" ? d.host.trim() : "",
    ...(d.source === "gitlab" && instance ? { instance: true } : {}),
    label: d.label.trim(),
    slotsPerNode: d.slotsPerNode === "" ? null : Number(d.slotsPerNode),
  };
};

/** Add or edit one target. Saving writes the whole list back with this target in place. */
function TargetDialog() {
  const { targetDialog, config, newTargetSource } = useStore();
  const [draft, setDraft] = useState<Draft>(() => toDraft(newTarget() as TargetConfig));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const isNew = targetDialog === "new";
  // The target's id as it was when the dialog opened: the list can change while it is open
  // (a host-runner registration finishing, say), and saving must not land on another target.
  const [editingId, setEditingId] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the form is filled once when the dialog opens; a poll must not overwrite what is being typed
  useEffect(() => {
    if (targetDialog === null) return;
    const t = isNew
      ? ({ ...newTarget(), source: newTargetSource } as TargetConfig)
      : config.targets[targetDialog as number];
    setEditingId(isNew ? null : t.id);
    setDraft(toDraft(t));
    setErrors({});
  }, [targetDialog]);

  const edit = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const remote = draft.source !== "ssh";
  const gitlab = draft.source === "gitlab";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const targets = [...config.targets];
    const at = editingId === null ? -1 : targets.findIndex((t) => t.id === editingId);
    // A new target appends; an edited one is found by id, and re-appended if it was removed
    // while the dialog was open rather than overwriting whatever moved into its place.
    const index = at === -1 ? targets.length : at;
    targets[index] = fromDraft(draft);
    const checked = validateConfig({ targets });
    // Errors come back keyed "index.field"; only this target's are shown.
    const mine = Object.fromEntries(
      Object.entries(checked.errors as Record<string, string>)
        .filter(([k]) => k.startsWith(`${index}.`))
        .map(([k, v]) => [k.split(".")[1], v]),
    );
    setErrors(mine);
    if (Object.keys(mine).length) return;
    setSaving(true);
    try {
      await saveConfig(checked.config as Config);
      setTargetDialog(null);
    } catch (err) {
      setErrors({ _: errorText(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={targetDialog !== null}
      onOpenChange={(open) => {
        if (!open) setTargetDialog(null);
      }}
    >
      <DialogContent className="sm:max-w-[520px]">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>{isNew ? "Add a runner target" : `Edit ${draft.name || "target"}`}</DialogTitle>
            <DialogDescription>
              {gitlab
                ? "GitLab project, group and instance runners, read from GitLab. Pitwall lists each runner as a node and the projects' jobs in the queue."
                : remote
                  ? "Self-hosted runners on any machine, without Kubernetes. Pitwall reads them and their jobs from GitHub, so there is nothing to set up on the machines."
                  : "A Kubernetes cluster with Actions Runner Controller. Pitwall connects over SSH and finds its nodes, runner pods and repos."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label id="t-source">Runners</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                aria-labelledby="t-source"
                value={draft.source}
                onValueChange={(v) => v && edit({ source: v as Draft["source"] })}
                className="w-full"
              >
                <ToggleGroupItem value="ssh" className="flex-1">
                  Kubernetes (ARC)
                </ToggleGroupItem>
                <ToggleGroupItem value="github" className="flex-1">
                  Any machine
                </ToggleGroupItem>
                <ToggleGroupItem value="gitlab" className="flex-1">
                  GitLab
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
            <Field
              id="t-name"
              name="Name"
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
              placeholder="Pi in the closet"
              error={errors.name}
              hint="What to call it in Pitwall."
              spellCheck
            />
            {remote ? (
              <>
                <Field
                  id="t-repos"
                  name="Repos"
                  className="font-mono text-[13px]"
                  value={draft.repos}
                  onChange={(e) => edit({ repos: e.target.value })}
                  placeholder={gitlab ? "group/project, group/subgroup/project" : "octo-org/app, octo-org/api"}
                  error={errors.repos}
                  hint={
                    gitlab
                      ? "Path of each GitLab project whose runners and jobs these are, like group/project or group/subgroup/project (up to 5 parts), separated by commas."
                      : "owner/name of each repo whose jobs run on these runners, separated by commas."
                  }
                />
                {gitlab && (
                  <Field
                    id="t-group"
                    name="Group"
                    className="font-mono text-[13px]"
                    value={draft.group}
                    onChange={(e) => edit({ group: e.target.value })}
                    placeholder="platform, platform/team"
                    error={errors.group}
                    hint="A GitLab group path (subgroups too): its runners are listed as well. Give at least one repo, a group or instance runners; without repos there are runners but no jobs."
                  />
                )}
                {gitlab && (
                  <label className="flex items-start gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={draft.instance}
                      onChange={(e) => edit({ instance: e.target.checked })}
                    />
                    <span>
                      Instance runners
                      <span className="block text-xs leading-snug text-muted-foreground">
                        Every runner this instance shows your token (GET /api/v4/runners). Listing them may need an
                        admin token; whatever the token can see is what is shown.
                      </span>
                    </span>
                  </label>
                )}
                {gitlab && (
                  <Field
                    id="t-host"
                    name="GitLab host"
                    className="font-mono text-[13px]"
                    value={draft.host}
                    onChange={(e) => edit({ host: e.target.value })}
                    placeholder="https://gitlab.com"
                    error={errors.host}
                    hint="Leave empty for gitlab.com, or give your instance's https URL with no path."
                  />
                )}
              </>
            ) : (
              <Field
                id="t-hosts"
                name="SSH hosts"
                className="font-mono text-[13px]"
                value={draft.hosts}
                onChange={(e) => edit({ hosts: e.target.value })}
                placeholder="my-pi.local, my-pi"
                error={errors.hosts}
                hint="Aliases from ~/.ssh/config or host names, tried in order. Use the cluster's control-plane host."
              />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                id="t-label"
                name="Runner label"
                className="font-mono text-[13px]"
                value={draft.label}
                onChange={(e) => edit({ label: e.target.value })}
                placeholder={remote ? (gitlab ? "gitlab-runner" : "self-hosted") : "pi-k3s"}
                error={errors.label}
                hint={
                  <>
                    The <code className="font-mono">runs-on</code> label your workflows use.
                  </>
                }
              />
              <Field
                id="t-slots"
                name={remote ? "Bays" : "Bays per node"}
                type="number"
                min={1}
                max={32}
                value={draft.slotsPerNode}
                onChange={(e) => edit({ slotsPerNode: e.target.value })}
                placeholder="Auto"
                error={errors.slotsPerNode}
                hint={
                  gitlab
                    ? "Leave empty: one per runner GitLab lists."
                    : remote
                      ? "Leave empty: one per runner GitHub lists. Set it for org runners it doesn't list to you."
                      : "Leave empty to size from each node's CPU."
                }
              />
            </div>
            {errors._ && <p className="text-sm text-fail-ink">{errors._}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setTargetDialog(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {isNew ? "Add target" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One target: what it is, whether Pitwall reaches it, and the controls to change it. */
function TargetRow({
  t,
  index,
  m,
  onError,
}: {
  t: TargetConfig;
  index: number;
  m: Model | null;
  onError: (text: string) => void;
}) {
  const { config } = useStore();
  const [confirm, setConfirm] = useState(false);
  const live = m?.targets.find((T) => T.id === t.id);
  const save = (targets: TargetConfig[]) => saveConfig({ targets }).catch((e) => onError(errorText(e)));
  const nodes = live?.nodes.length ?? 0;
  const status = !t.enabled
    ? { text: "Not watched", pill: "border-border text-muted-foreground", dot: "bg-idle/50" }
    : !live?.checkedAt
      ? { text: "Connecting…", pill: "border-border text-muted-foreground", dot: "bg-idle/50 animate-pulse" }
      : live.ok
        ? { text: "Connected", pill: "border-pass/30 bg-pass/10 text-pass-ink", dot: "bg-pass" }
        : { text: "Can't reach it", pill: "border-fail/30 bg-fail/10 text-fail-ink", dot: "bg-fail" };
  const runners = live?.nodes.filter((n) => n.runner).length ?? 0;
  const bays = `${live?.slots} bay${live?.slots === 1 ? "" : "s"}`;
  const size =
    t.enabled && live?.ok
      ? t.source === "github" || t.source === "gitlab"
        ? runners
          ? `${runners} runner${runners === 1 ? "" : "s"} · ${bays}`
          : bays
        : `${nodes} node${nodes === 1 ? "" : "s"} · ${bays}`
      : null;
  // The repos GitHub wouldn't list runners for, each with what to do about it.
  const problems =
    t.enabled && t.source === "github"
      ? (live?.access ?? []).flatMap((a) => {
          const fix = accessFix(a, t.label);
          return fix ? [{ repo: a.repo, ...fix }] : [];
        })
      : [];
  return (
    <li className="grid gap-2 border-t px-5 py-4 first:border-t-0">
      <div className="flex items-center gap-3.5">
        {/* A tile for the cluster, as connected accounts are shown in settings elsewhere. */}
        <span
          aria-hidden="true"
          className={cn(
            "grid size-9 shrink-0 place-items-center self-start rounded-lg border bg-muted text-muted-foreground",
            !t.enabled && "opacity-60",
          )}
        >
          <Server className="size-4" />
        </span>
        <div className={cn("min-w-0 flex-1", !t.enabled && "opacity-60")}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <b className="truncate text-sm font-semibold">{t.name}</b>
            <span
              className={cn(
                "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium",
                status.pill,
              )}
            >
              <i aria-hidden="true" className={cn("size-1.5 rounded-full", status.dot)} />
              {status.text}
            </span>
            {size && <span className="text-xs text-muted-foreground tabular-nums">{size}</span>}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {(t.source === "github" || t.source === "gitlab"
              ? [
                  ...(t.repos ?? []),
                  ...(t.source === "gitlab" && t.group ? [`group: ${t.group}`] : []),
                  ...(t.source === "gitlab" && t.instance ? ["instance: all runners"] : []),
                ]
              : t.hosts
            ).map((h) => (
              <Badge key={h} variant="outline" className="font-mono font-normal text-muted-foreground">
                {h}
              </Badge>
            ))}
          </div>
          <div className="mt-1.5 text-xs text-muted-foreground">
            runs-on <span className="font-mono text-foreground/80">{t.label}</span> ·{" "}
            {t.source === "github"
              ? "runners from GitHub"
              : t.source === "gitlab"
                ? "runners from GitLab"
                : t.slotsPerNode
                  ? `${t.slotsPerNode} bays per node`
                  : "bays sized automatically"}
          </div>
          {problems.length > 0 && (
            <ul className="mt-2.5 grid gap-2">
              {problems.map((p) => (
                <li key={p.repo} className="flex items-start gap-2 text-xs leading-snug">
                  <i aria-hidden="true" className="mt-1 size-1.5 shrink-0 rounded-full bg-run" />
                  <div className="min-w-0 flex-1">
                    <span className="font-mono text-foreground/80">{p.repo}</span>
                    <span className="font-medium text-run-ink"> · {p.title}.</span>{" "}
                    <span className="text-muted-foreground">{p.fix}</span>
                  </div>
                  {p.command && <CopyCommand text={p.command} label="Copy command" />}
                </li>
              ))}
            </ul>
          )}
        </div>
        <Switch
          checked={t.enabled}
          aria-label={`Watch ${t.name}`}
          onCheckedChange={(enabled) => save(config.targets.map((x, k) => (k === index ? { ...x, enabled } : x)))}
        />
        <Button variant="ghost" size="icon-sm" aria-label={`Edit ${t.name}`} onClick={() => setTargetDialog(index)}>
          <Pencil />
        </Button>
        {confirm ? (
          <Button
            variant="destructive"
            size="sm"
            onBlur={() => setConfirm(false)}
            onClick={() => save(config.targets.filter((_, k) => k !== index))}
          >
            Remove?
          </Button>
        ) : (
          <Button variant="ghost" size="icon-sm" aria-label={`Remove ${t.name}`} onClick={() => setConfirm(true)}>
            <Trash2 />
          </Button>
        )}
      </div>
      {t.enabled && live && !live.ok && live.checkedAt && (
        <p className="selectable ml-[3.125rem] font-mono text-xs break-words text-fail-ink">{live.error}</p>
      )}
    </li>
  );
}

/** A labelled setting with its control on the right. */
function Setting({ name, note, children }: { name: string; note: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t px-5 py-4 first:border-t-0">
      <div className="min-w-0">
        <div className="text-sm font-medium">{name}</div>
        <div className="text-xs text-muted-foreground">{note}</div>
      </div>
      {children}
    </div>
  );
}

function Choice<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={value}
      aria-label={label}
      onValueChange={(v) => {
        if (v) onChange(v as T);
      }}
    >
      {options.map(([v, text]) => (
        <ToggleGroupItem key={v} value={v} className="h-8 px-3 text-xs">
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** What notifications do here, and what stands in their way in a browser. */
function NotifyNote({ permission, off }: { permission: State["notifyPermission"]; off: boolean }) {
  if (tauri || off || permission === "granted")
    return <>When a job Pitwall watched run finishes{tauri ? "" : ", while this tab is open"}.</>;
  if (permission === "denied")
    return (
      <span className="text-run-ink">
        Your browser blocks notifications from this page. Allow them in the site settings (the icon left of the
        address).
      </span>
    );
  return (
    <>
      When a job Pitwall watched run finishes.{" "}
      <button
        type="button"
        className="text-foreground/80 underline underline-offset-4"
        onClick={() => setupNotifications(true)}
      >
        Allow notifications
      </button>
    </>
  );
}

const RELEASES = "https://github.com/nirtuttnauer/pitwall/releases";

const CHECK_NOTE = {
  idle: "",
  checking: "Checking…",
  current: "You're up to date.",
  failed: "Couldn't check: no release found, or you're offline.",
};

/** When an entry happened: its time today, or the day and time for older ones. */
function whenLabel(at: number): string {
  const then = new Date(at);
  const day =
    then.toDateString() === new Date().toDateString()
      ? ""
      : `${then.toLocaleDateString([], { month: "short", day: "numeric" })} `;
  return `${day}${timeLabel(at)}`;
}

/**
 * The audit log's latest entries (audit.jsonl): what changed here and how it went. Read when
 * the screen opens and on Refresh, never with the poll.
 */
function RecentChanges() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the Refresh button: bumping it reads again
  useEffect(() => {
    let live = true;
    setBusy(true);
    readAudit(20)
      .then((list) => {
        if (!live) return;
        setEntries(list);
        setError("");
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  return (
    <Section
      title="Recent changes"
      note="what changed here, newest first"
      action={
        <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)} disabled={busy}>
          <RefreshCw />
          Refresh
        </Button>
      }
    >
      <Card className="gap-0 py-0">
        {error ? (
          <CardContent className="py-4 text-sm text-fail-ink">{error}</CardContent>
        ) : entries === null ? (
          <CardContent className="py-4 text-sm text-muted-foreground">Reading the audit log…</CardContent>
        ) : entries.length === 0 ? (
          <CardContent className="py-8 text-center text-sm text-muted-foreground">Nothing recorded yet.</CardContent>
        ) : (
          <ul>
            {entries.map((e, i) => (
              <li
                key={`${e.at}-${i}`}
                className="flex min-w-0 items-baseline gap-2 border-t px-5 py-2.5 text-xs first:border-t-0"
              >
                <i
                  role="img"
                  aria-label={e.ok ? "Applied" : "Failed"}
                  title={e.ok ? "Applied" : "Failed"}
                  className={cn("size-1.5 shrink-0 self-center rounded-full", e.ok ? "bg-pass" : "bg-fail")}
                />
                <span className="shrink-0 font-mono text-muted-foreground tabular-nums">{whenLabel(e.at)}</span>
                <span className="shrink-0 font-medium">{e.source}</span>
                <span className="shrink-0 text-muted-foreground">{e.action}</span>
                {e.target && <span className="max-w-40 shrink-0 truncate font-mono">{e.target}</span>}
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {e.message ?? (e.ok ? "done" : "failed")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Section>
  );
}

type RailItem = { id: string; label: string; pro: boolean };

/**
 * The sections down the left, read from the page itself, so a plugin's section (Pro's licence,
 * Fleet rules, Garage commands) gets its own entry without telling anyone.
 */
function SettingsRail({ root }: { root: React.RefObject<HTMLDivElement | null> }) {
  const [items, setItems] = useState<RailItem[]>([]);
  const [active, setActive] = useState("");
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const scan = () => {
      const next = [...el.querySelectorAll("h2")]
        .map((h) => {
          const sec = (h.closest("section, .pwp-section") as HTMLElement | null) ?? h;
          const label = (h.textContent ?? "").trim();
          if (!sec.id) sec.id = `settings-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
          return { id: sec.id, label, pro: !!h.closest("[data-slot=settings]") };
        })
        .filter((x) => x.label);
      setItems((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [root]);
  // The entry for the section nearest the top of the view is the lit one.
  useEffect(() => {
    if (!items.length) return;
    const io = new IntersectionObserver(
      (es) => {
        const seen = es
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (seen[0]) setActive(seen[0].target.id);
      },
      { rootMargin: "0px 0px -70% 0px" },
    );
    for (const it of items) {
      const node = document.getElementById(it.id);
      if (node) io.observe(node);
    }
    return () => io.disconnect();
  }, [items]);
  const go = (id: string) => {
    setActive(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const link = (it: RailItem) => (
    <button
      key={it.id}
      type="button"
      onClick={() => go(it.id)}
      aria-current={active === it.id ? "true" : undefined}
      className="flex h-8 items-center rounded-[7px] px-2.5 text-left text-[13.5px] text-dim transition-colors hover:bg-accent hover:text-foreground aria-[current]:bg-accent aria-[current]:text-foreground"
    >
      <span className="truncate">{it.label}</span>
    </button>
  );
  const general = items.filter((x) => !x.pro);
  const pro = items.filter((x) => x.pro);
  return (
    <nav
      aria-label="Settings sections"
      className="sticky top-0 hidden w-[200px] shrink-0 flex-col gap-[18px] self-start @4xl/main:flex"
    >
      <div className="grid gap-0.5">{general.map(link)}</div>
      {pro.length > 0 && (
        <div className="grid gap-0.5">
          <div className="cap px-2.5 pb-1.5 text-muted-foreground">Plugins</div>
          {pro.map(link)}
        </div>
      )}
    </nav>
  );
}

export function SettingsScreen({ m }: { m: Model | null }) {
  const s = useStore();
  const [error, setError] = useState("");
  const targets = s.config.targets;
  const body = useRef<HTMLDivElement>(null);
  // Settings read as a form, so they keep a form's measure instead of the dashboard's full width,
  // with the sections listed down the left where there is room.
  return (
    <div className="flex w-full gap-10">
      <SettingsRail root={body} />
      <div
        ref={body}
        className="grid w-full min-w-0 max-w-3xl gap-10 [&_h2]:text-xl [&_h2]:tracking-[-0.02em] [&_section]:scroll-mt-6"
      >
        <Section
          title="Runner targets"
          note="the clusters Pitwall watches; each one shows up as machines on Now"
          action={
            <Button onClick={() => setTargetDialog("new")}>
              <Plus />
              Add target
            </Button>
          }
        >
          <Card className="gap-0 py-0">
            {targets.length ? (
              <ul>
                {targets.map((t, i) => (
                  <TargetRow key={t.id} t={t} index={i} m={m} onError={setError} />
                ))}
              </ul>
            ) : (
              <CardContent className="py-8 text-center text-sm text-muted-foreground">
                No targets yet. Add one for each cluster you want to watch.
              </CardContent>
            )}
          </Card>
          {error && <p className="text-sm text-fail-ink">{error}</p>}
          {s.demo && (
            <p className="text-xs text-muted-foreground">This is the demo: changes to targets aren't saved.</p>
          )}
        </Section>

        <HostRunnerSection />

        <Section title="General">
          <Card className="gap-0 py-0">
            <Setting name="Appearance" note="Follow the system, or stay light or dark.">
              <Choice<Theme>
                label="Appearance"
                value={s.theme}
                onChange={setTheme}
                options={[
                  ["system", "System"],
                  ["light", "Light"],
                  ["dark", "Dark"],
                ]}
              />
            </Setting>
            {s.notifyPermission !== "unsupported" && (
              <Setting
                name="Notifications"
                note={<NotifyNote permission={s.notifyPermission} off={s.notify === "off"} />}
              >
                <Choice<Notify>
                  label="Notifications"
                  value={s.notify}
                  onChange={setNotify}
                  options={[
                    ["all", "Every job"],
                    ["failures", "Failures only"],
                    ["off", "Off"],
                  ]}
                />
              </Setting>
            )}
          </Card>
        </Section>

        <Section title="About">
          <Card className="gap-0 py-0">
            <Setting
              name={`Pitwall ${__APP_VERSION__}`}
              note={
                <>
                  Source and releases on{" "}
                  <ExtLink href="https://github.com/nirtuttnauer/pitwall" className="text-foreground/80">
                    GitHub
                  </ExtLink>
                  .
                  {!tauri && s.update && (
                    <>
                      {" "}
                      To update with Docker, <code>docker pull ghcr.io/nirtuttnauer/pitwall</code> and run the container
                      again; from source, <code>git pull</code>, <code>npm install</code> and <code>npm start</code>.
                    </>
                  )}
                </>
              }
            >
              {!tauri && !s.demo && (
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <span className="text-xs text-muted-foreground">
                    {s.update ? (
                      <>
                        Version {s.update.version} is available.{" "}
                        <ExtLink href={s.update.url ?? RELEASES} className="text-foreground/80">
                          What's new
                        </ExtLink>
                      </>
                    ) : (
                      CHECK_NOTE[s.updateCheck]
                    )}
                  </span>
                  {!s.update && (
                    <Button size="sm" variant="outline" disabled={s.updateCheck === "checking"} onClick={checkNow}>
                      Check for updates
                    </Button>
                  )}
                </div>
              )}
              {tauri && !s.demo && (
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {s.update ? `Version ${s.update.version} is available.` : CHECK_NOTE[s.updateCheck]}
                  </span>
                  {s.update ? (
                    <Button size="sm" disabled={s.update.busy} onClick={installUpdate}>
                      {s.update.busy ? "Updating…" : "Update and restart"}
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={s.updateCheck === "checking"} onClick={checkNow}>
                      Check for updates
                    </Button>
                  )}
                </div>
              )}
            </Setting>
            {tauri && !s.demo && (
              <Setting
                name="Install updates automatically"
                note="New versions install while this window is in the background, then Pitwall reopens."
              >
                <Switch
                  checked={s.autoUpdate}
                  aria-label="Install updates automatically"
                  onCheckedChange={setAutoUpdate}
                />
              </Setting>
            )}
          </Card>
        </Section>
        <RecentChanges />
        <PluginsSection />
        <PluginSlot name="settings" className="grid gap-10" />
        <TargetDialog />
      </div>
    </div>
  );
}

/** The plugins the server loaded (PITWALL_PLUGINS), and any that failed. Hidden when there are none. */
function PluginsSection() {
  const { plugins, errors } = useLoadedPlugins();
  if (!plugins.length && !errors.length) return null;
  return (
    <Section title="Plugins" note="loaded from PITWALL_PLUGINS">
      <Card>
        <CardContent className="grid gap-2 text-sm">
          {plugins.map((p) => (
            <div key={p.id} className="flex items-center gap-2">
              <span className="font-medium">{p.name}</span>
              <span className="font-mono text-xs text-muted-foreground">{p.id}</span>
              {p.version && <Badge variant="outline">{p.version}</Badge>}
            </div>
          ))}
          {errors.map((e) => (
            <p key={e} className="text-xs text-fail-ink">
              {e}
            </p>
          ))}
        </CardContent>
      </Card>
    </Section>
  );
}
