// The desktop app's bridge to its Rust side (Tauri's global API), typed for the handful of
// calls Pitwall makes. In a browser there is no bridge and `tauri` is undefined.

interface TauriWindow {
  hide(): Promise<void>;
  setTitle(title: string): Promise<void>;
  setBadgeCount(count?: number): Promise<void>;
  setSize(size: object): Promise<void>;
}

export interface Tauri {
  core: {
    /** Call a Rust command (see src-tauri/src) or a plugin's. */
    invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
    /** Messages a Rust command streams back while it runs. */
    Channel: new <T>() => { onmessage: (message: T) => void };
  };
  event: {
    /** Resolves to the function that stops listening. */
    listen<T>(name: string, handler: (event: { payload: T }) => void): Promise<() => void>;
    emit(name: string, payload?: unknown): Promise<void>;
    emitTo(window: string, name: string, payload?: unknown): Promise<void>;
  };
  window: { getCurrentWindow(): TauriWindow };
  dpi: { LogicalSize: new (width: number, height: number) => object };
}

declare global {
  interface Window {
    // Present only inside the desktop app (withGlobalTauri).
    __TAURI__?: Tauri;
  }
}

export const tauri: Tauri | undefined = window.__TAURI__;
