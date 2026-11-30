// Turns a raw GitHub Actions job log into the part worth reading after a failure.

const STAMP = /^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z /;
const MAX_LINES = 600;
const BEFORE_ERROR = 80;

/** → { lines: [{ text, kind: "error" | "warning" | "command" | "group" | "" }], firstError, skipped } */
export function excerpt(raw) {
  // Drop color codes and other control characters (tabs stay).
  const clean = String(raw ?? "").replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  const all = clean.split("\n").map((l) => l.replace(STAMP, ""));
  while (all.length && !all.at(-1).trim()) all.pop();
  const classify = (t) =>
    t.startsWith("##[error]") ? "error" :
    t.startsWith("##[warning]") ? "warning" :
    t.startsWith("##[group]") || t.startsWith("##[endgroup]") ? "group" :
    t.startsWith("[command]") || t.startsWith("##[command]") ? "command" : "";
  // Start a little before the first error; with no error, show the end.
  const errorAt = all.findIndex((t) => t.startsWith("##[error]"));
  let start = errorAt >= 0 ? Math.max(0, errorAt - BEFORE_ERROR) : Math.max(0, all.length - MAX_LINES);
  let end = Math.min(all.length, start + MAX_LINES);
  const lines = all.slice(start, end)
    .filter((t) => !t.startsWith("##[endgroup]"))
    .map((t) => ({ kind: classify(t), text: t.replace(/^##\[(error|warning|group|command)\]/, "").replace(/^\[command\]/, "$ ") }));
  return { lines, firstError: lines.findIndex((l) => l.kind === "error"), skipped: start, cut: all.length - end };
}
