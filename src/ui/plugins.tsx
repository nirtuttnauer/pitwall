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
// the Now screen) and "settings" (under the settings). A plugin draws with plain DOM, so it does
// not need this page's React or build. Plugins load only in the browser version, from its server.

import { useEffect, useRef, useSyncExternalStore } from "react";
import { getState, type State, subscribe as subscribeStore } from "./store/state";
import { tauri } from "./tauri";

export type SlotName = "header" | "now" | "settings";
export const SLOTS: readonly SlotName[] = ["header", "now", "settings"];

export interface SlotContext {
  /** The dashboard's latest data, as /api/state answers it (null before the first poll). */
  state(): State["data"];
  /** Called after every change to the page's data; returns the function that stops it. */
  subscribe(fn: () => void): () => void;
  /** fetch() for this plugin's own routes, with the header that lets it change things. */
  api(path: string, init?: RequestInit): Promise<Response>;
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
function currentPlugin(): string {
  const src = (document.currentScript as HTMLScriptElement | null)?.src ?? new Error().stack ?? "";
  return src.match(/\/x\/([a-z0-9-]+)\//)?.[1] ?? "unknown";
}

declare global {
  interface Window {
    pitwall?: { slot: typeof slot; version: number };
  }
}

/** Load the plugins the server names. Does nothing in the desktop app, which has no server. */
export async function loadPlugins() {
  if (tauri) return;
  window.pitwall = { slot, version: 1 };
  try {
    const res = await fetch("/api/plugins", { cache: "no-store" });
    if (!res.ok) return; // an older server, or the demo of one
    loaded = await res.json();
  } catch {
    return;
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
      document.head.append(script);
    }
  }
  changed();
}

function usePlugins() {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  return { mounts, loaded };
}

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
