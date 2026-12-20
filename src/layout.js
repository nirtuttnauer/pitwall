// @ts-check
// Where the two side panels sit and whether they start open: the sidebar on the left and the
// queue on the right. Kept apart from React so the rules can be tested.

/** From this width the queue sits beside the page; below it, it is a drawer over the page. */
export const QUEUE_BESIDE = 1180;
/** From this width the sidebar is docked; below it, it slides out over the page. */
export const SIDEBAR_DOCKED = 1024;

/** The queue beside each screen, until it is opened or closed there: open where it is the point, closed beside charts. @type {Record<string, boolean>} */
const QUEUE_DEFAULT = { now: true, prs: true, insights: false, replay: false, machine: false, settings: false };

/** The storage key that remembers the queue on one screen. @param {string} screen @returns {string} */
export const queueKey = (screen) => `pitwall:queue:${screen}`;

/**
 * Whether the queue starts open on a screen. What was chosen on that screen wins; then the
 * one choice older versions kept for every screen ("pitwall:rail"); then the screen's default.
 * `get(key, fallback)` reads storage.
 * @param {(key: string, fallback: string) => string} get
 * @param {string} screen
 * @returns {boolean}
 */
export function savedQueueOpen(get, screen) {
  const v = get(queueKey(screen), "") || get("pitwall:rail", "");
  if (v === "open" || v === "closed") return v === "open";
  // Plugins' pages are reports, like the charts: the queue starts closed beside them.
  return QUEUE_DEFAULT[screen] ?? !String(screen).startsWith("x:");
}

/** Whether the queue is open after moving to a screen: beside the page it follows that screen's choice; as a drawer it starts closed. @param {(key: string, fallback: string) => string} get @param {string} screen @param {boolean} wide @returns {boolean} */
export const queueOnScreen = (get, screen, wide) => (wide ? savedQueueOpen(get, screen) : false);

/** Whether the sidebar is docked at this window width. @param {number} width @returns {boolean} */
export const sidebarDocked = (width) => width >= SIDEBAR_DOCKED;

/**
 * Whether the slide-out sidebar is open after something happens. It only exists on narrow
 * windows: the toggle flips it; dismissing it (Escape, or a click on the page behind it),
 * going to another screen and the window growing wide enough to dock it all close it.
 * @param {boolean} open
 * @param {string} event
 * @returns {boolean}
 */
export function slideOutAfter(open, event) {
  switch (event) {
    case "toggle":
      return !open;
    case "dismiss":
    case "navigate":
    case "docked":
      return false;
    default:
      return open;
  }
}

/** The session storage key that asks for the sample-data preview (see store/source.ts). */
export const PREVIEW_KEY = "pitwall:preview";

/**
 * Whether this tab asked to look around with sample data. `storage` is sessionStorage, or null where there is none.
 * @param {{ getItem(key: string): string | null } | null | undefined} storage
 * @returns {boolean}
 */
export function previewRequested(storage) {
  try {
    return storage?.getItem(PREVIEW_KEY) === "1";
  } catch {
    return false; // storage turned off: no preview
  }
}
