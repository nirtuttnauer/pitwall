// The page's side of plugins (see src/plugins.js for the server's side).
//
// A plugin's script runs as a module and reaches the page through `window.pitwall`:
//
//   window.pitwall.slot("now", (el, ctx) => {
//     el.textContent = `${ctx.state()?.repos.length ?? 0} repos`;
//     const off = ctx.subscribe(() => { el.textContent = `${ctx.state()?.repos.length ?? 0} repos`; });
//     return off; // called when the slot goes away
//   });
//
// Slots are the places a plugin can draw into: "header" (beside the Queue button), "now" (under
// the Now screen) and "settings" (under the settings). A plugin can also add whole pages, each
// with its own place in the sidebar:
//
//   const page = window.pitwall.page({ id: "report", title: "Report", icon: ["M3 3v18h18"] }, (el, ctx) => { … });
//   page.badge("3 new"); // a short note beside it in the sidebar, or null for none
//
// A plugin draws with plain DOM, so it does not need this page's React or build. Plugins load
// only in the browser version, from its server.

import { useEffect, useRef, useSyncExternalStore } from "react";
import { getState, type State, subscribe as subscribeStore } from "./store/state";
import { openSettings, setScreen } from "./store/view";
import { tauri } from "./tauri";
import type { Screen } from "./types";

export type SlotName = "header" | "now" | "settings";
export const SLOTS: readonly SlotName[] = ["header", "now", "settings"];

export interface SlotContext {
  /** The dashboard's latest data, as /api/state answers it (null before the first poll). */
  state(): State["data"];
  /** Called after every change to the page's data; returns the function that stops it. */
  subscribe(fn: () => void): () => void;
  /** fetch() for this plugin's own routes, with the header that lets it change things. */
  api(path: string, init?: RequestInit): Promise<Response>;
  /**
   * Go to a screen: a built-in one ("now", "prs", "insights", "replay", "settings"), one of this
   * plugin's pages by its id, or another plugin's page as "<plugin>/<page>".
   */
  go(to: string): void;
}
export type Mount = (el: HTMLElement, ctx: SlotContext) => undefined | (() => void);

export interface PluginInfo {
  id: string;
  name: string;
  version: string | null;
  scripts: string[];
  styles: string[];
}

const mounts = new Map<SlotName, { id: string; mount: Mount }[]>();

/** A page a plugin added. Its screen is "x:<plugin>/<page>". */
export interface PluginPage {
  screen: `x:${string}`;
  plugin: string;
  title: string;
  /** The sidebar icon: SVG path data on a 24-unit grid, stroked like the built-in (Lucide) icons. */
  icon: string[];
  /** The sidebar's heading over a plugin's pages; the plugin's name when unset. */
  group: string | null;
  badge: string | null;
  /** Where it sits among plugins' pages: lower first, then in the order they were added. */
  order: number;
  mount: Mount;
}
const pages: PluginPage[] = [];
const PAGE_ID = /^[a-z0-9-]+$/;
let loaded: { plugins: PluginInfo[]; errors: string[] } = { plugins: [], errors: [] };
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const l of listeners) l();
};

function context(id: string): SlotContext {
  return {
    state: () => getState().data,
    subscribe: subscribeStore,
    api: (path, init = {}) =>
      fetch(`/api/x/${id}/${path.replace(/^\/+/, "")}`, {
        ...init,
        headers: { "X-Pitwall": "1", "Content-Type": "application/json", ...(init.headers ?? {}) },
      }),
    go: (to) => go(to, id),
  };
}

const BUILT_IN = ["now", "prs", "insights", "replay", "machine"];
function go(to: string, plugin: string) {
  if (to === "settings") return openSettings();
  if (BUILT_IN.includes(to)) return setScreen(to as Screen);
  const screen = `x:${to.includes("/") ? to : `${plugin}/${to}`}` as const;
  if (pages.some((p) => p.screen === screen)) setScreen(screen);
}

/** What plugin scripts call to add a page. Returns a handle to set the page's badge. */
function page(
  opts: { id: string; title: string; icon?: string | string[]; group?: string; order?: number },
  mount: Mount,
  plugin = currentPlugin(),
) {
  if (!opts || !PAGE_ID.test(opts.id ?? ""))
    throw new Error("pitwall.page: id must be lowercase letters, digits and dashes");
  if (!opts.title) throw new Error("pitwall.page: a page needs a title");
  if (typeof mount !== "function") throw new Error("pitwall.page: mount must be a function");
  const screen = `x:${plugin}/${opts.id}` as const;
  if (pages.some((p) => p.screen === screen))
    throw new Error(`pitwall.page: ${plugin} already has a page "${opts.id}"`);
  const entry: PluginPage = {
    screen,
    plugin,
    title: opts.title,
    icon: [opts.icon ?? []].flat().filter((d) => typeof d === "string" && d),
    group: opts.group ?? null,
    badge: null,
    order: Number.isFinite(opts.order) ? Number(opts.order) : 100,
    mount,
  };
  // Scripts load in any order, so pages say where they go; equal ones keep the order they came in.
  const at = pages.findIndex((p) => p.order > entry.order);
  pages.splice(at < 0 ? pages.length : at, 0, entry);
  changed();
  return {
    badge(text: string | null) {
      const next = text ? String(text) : null;
      if (next === entry.badge) return;
      entry.badge = next;
      changed();
    },
  };
}

/** What plugin scripts call. `id` defaults to the script's plugin, read from its URL. */
function slot(name: SlotName, mount: Mount, id = currentPlugin()) {
  if (!SLOTS.includes(name)) throw new Error(`pitwall.slot: no slot named "${name}" (try ${SLOTS.join(", ")})`);
  if (typeof mount !== "function") throw new Error("pitwall.slot: mount must be a function");
  mounts.set(name, [...(mounts.get(name) ?? []), { id, mount }]);
  changed();
}
// A plugin's scripts are served at /x/<id>/…, so the script that is running names its plugin.
// The outermost one in the stack wins: a plugin may call through a module another plugin serves.
function currentPlugin(): string {
  const src = (document.currentScript as HTMLScriptElement | null)?.src ?? new Error().stack ?? "";
  return [...src.matchAll(/\/x\/([a-z0-9-]+)\//g)].at(-1)?.[1] ?? "unknown";
}

declare global {
  interface Window {
    pitwall?: { slot: typeof slot; page: typeof page; version: number };
  }
}

/** Load the plugins the server names. Does nothing in the desktop app, which has no server. */
export async function loadPlugins() {
  if (tauri) return settle();
  window.pitwall = { slot, page, version: 2 };
  try {
    const res = await fetch("/api/plugins", { cache: "no-store" });
    if (!res.ok) return settle(); // an older server, or the demo of one
    loaded = await res.json();
  } catch {
    return settle();
  }
  for (const p of loaded.plugins) {
    for (const href of p.styles) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      document.head.append(link);
    }
    for (const src of p.scripts) {
      const script = document.createElement("script");
      script.type = "module";
      script.src = src;
      // Pages are added as scripts run; once they all have, a page that never came is gone.
      waiting.push(
        new Promise((done) => {
          script.onload = script.onerror = () => done();
        }),
      );
      document.head.append(script);
    }
  }
  changed();
  await Promise.all(waiting);
  settle();
}
const waiting: Promise<void>[] = [];
let settled = false;
function settle() {
  settled = true;
  changed();
}

const subscribePlugins = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getPluginVersion = () => version;

function usePlugins() {
  useSyncExternalStore(subscribePlugins, getPluginVersion);
  return { mounts, loaded, pages, settled };
}

/** The pages plugins added, in the order they were added, for the sidebar and shortcuts. */
export function usePluginPages() {
  return usePlugins().pages;
}
export const pluginPages = () => pages;

/** The plugins that loaded and the ones that failed, for Settings. */
export function useLoadedPlugins() {
  return usePlugins().loaded;
}

function Mounted({ id, mount }: { id: string; mount: Mount }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let off: undefined | (() => void);
    try {
      off = mount(el, context(id));
    } catch (e) {
      el.textContent = `Plugin ${id} failed: ${e instanceof Error ? e.message : e}`;
    }
    return () => {
      off?.();
      el.replaceChildren();
    };
  }, [id, mount]);
  return <div ref={ref} data-plugin={id} />;
}

/** A plugin's page as a screen: its own mount while its plugin loads, then Now if it never came. */
export function PluginPageScreen({ screen }: { screen: Screen }) {
  const { pages, settled } = usePlugins();
  const p = pages.find((x) => x.screen === screen);
  useEffect(() => {
    if (!p && settled) setScreen("now");
  }, [p, settled]);
  if (!p) return null;
  return <Mounted key={p.screen} id={p.plugin} mount={p.mount} />;
}

/** Where plugins draw: renders nothing until one has claimed this slot. */
export function PluginSlot({ name, className }: { name: SlotName; className?: string }) {
  const { mounts } = usePlugins();
  const here = mounts.get(name) ?? [];
  if (!here.length) return null;
  return (
    <div className={className} data-slot={name}>
      {here.map((m, i) => (
        <Mounted key={`${m.id}-${i}`} id={m.id} mount={m.mount} />
      ))}
    </div>
  );
}
