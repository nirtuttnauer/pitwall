// If the page fails to start, say so in the window instead of leaving it blank.
// Loaded on its own, before the app, so it also catches errors in the app's imports.

function show(error: unknown) {
  const root = document.getElementById("root");
  if (!root || root.childElementCount) return; // the app is on screen; leave it be
  const text = error instanceof Error ? `${error.message}\n\n${error.stack ?? ""}` : String(error);
  const box = document.createElement("pre");
  box.style.cssText =
    "margin:0;padding:56px 28px;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;user-select:text;-webkit-user-select:text;cursor:text";
  box.textContent = `Pitwall couldn't start.\n\n${text}`;
  root.append(box);
}

window.addEventListener("error", (e) => show(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => show(e.reason));
