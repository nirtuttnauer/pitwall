// Settings panel: edit the targets the dashboard watches. Uses a native <dialog>.
// The caller passes how to save; errors come back keyed "index.field" (see config.js).

import { esc } from "./format.js";
import { newTarget, validateConfig } from "./config.js";

let draft = [];
let errors = {};
let onSave = null;
let dialog = null;

const field = (i, key, label, input, hint = "") => `
  <label class="f">
    <span class="f-label">${label}</span>
    ${input}
    ${errors[`${i}.${key}`] ? `<span class="f-err">${esc(errors[`${i}.${key}`])}</span>` : hint ? `<span class="f-hint">${hint}</span>` : ""}
  </label>`;

function card(t, i) {
  const bad = (k) => (errors[`${i}.${k}`] ? ' aria-invalid="true"' : "");
  return `<fieldset class="t-card${t.enabled ? "" : " off"}" data-i="${i}">
    <div class="t-card-head">
      <input class="t-name" name="name" value="${esc(t.name)}" placeholder="Name, e.g. Pi in the closet" aria-label="Target name"${bad("name")}>
      <label class="switch" title="Watch this target"><input type="checkbox" name="enabled"${t.enabled ? " checked" : ""}><span></span></label>
      <button type="button" class="icon-btn" data-remove="${i}" aria-label="Remove ${esc(t.name || "target")}" title="Remove">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/></svg>
      </button>
    </div>
    ${errors[`${i}.name`] ? `<span class="f-err">${esc(errors[`${i}.name`])}</span>` : ""}
    <div class="t-fields">
      ${field(i, "hosts", "SSH hosts", `<input name="hosts" value="${esc(t.hosts.join(", "))}" placeholder="my-pi.local, my-pi" spellcheck="false" autocapitalize="off"${bad("hosts")}>`, "Aliases from ~/.ssh/config or host names, tried in order. Use the cluster's control-plane host.")}
      ${field(i, "label", "Runner label", `<input name="label" value="${esc(t.label)}" placeholder="pi-k3s" spellcheck="false" autocapitalize="off"${bad("label")}>`, "The <code>runs-on</code> label your workflows use for these runners.")}
      ${field(i, "slotsPerNode", "Bays per node", `<input name="slotsPerNode" type="number" min="1" max="32" value="${t.slotsPerNode ?? ""}" placeholder="Auto"${bad("slotsPerNode")}>`, "Leave on auto to size from each node's CPU and the runner pod's CPU request.")}
    </div>
  </fieldset>`;
}

function render() {
  dialog.querySelector(".t-list").innerHTML = draft.length
    ? draft.map(card).join("")
    : `<div class="t-empty">No targets yet. Add one for each cluster you want to watch.</div>`;
  const general = errors._ ? `<p class="f-err">${esc(errors._)}</p>` : "";
  dialog.querySelector(".s-error").innerHTML = general;
}

/** Copy the form's current values into the draft. */
function read() {
  dialog.querySelectorAll(".t-card").forEach((el) => {
    const t = draft[+el.dataset.i];
    t.name = el.querySelector("[name=name]").value;
    t.hosts = el.querySelector("[name=hosts]").value.split(",").map((h) => h.trim()).filter(Boolean);
    t.label = el.querySelector("[name=label]").value.trim();
    const slots = el.querySelector("[name=slotsPerNode]").value;
    t.slotsPerNode = slots === "" ? null : Number(slots);
    t.enabled = el.querySelector("[name=enabled]").checked;
  });
}

export function initSettings(el, save) {
  dialog = el;
  onSave = save;
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) return dialog.close(); // backdrop
    if (e.target.closest("[data-add]")) {
      read();
      draft.push(newTarget());
      render();
      dialog.querySelector(`.t-card[data-i="${draft.length - 1}"] .t-name`)?.focus();
    }
    const rm = e.target.closest("[data-remove]");
    if (rm) {
      read();
      draft.splice(+rm.dataset.remove, 1);
      errors = {};
      render();
    }
    if (e.target.closest("[data-cancel]")) dialog.close();
  });
  dialog.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    read();
    const checked = validateConfig({ targets: draft });
    errors = checked.errors;
    if (Object.keys(errors).length) return render();
    const btn = dialog.querySelector("[type=submit]");
    btn.disabled = true;
    try {
      await onSave(checked.config);
      dialog.close();
    } catch (err) {
      errors = err?.errors ?? { _: String(err?.message ?? err) };
      render();
    } finally {
      btn.disabled = false;
    }
  });
}

export function openSettings(config, { addFirst = false } = {}) {
  draft = structuredClone(config.targets);
  if (addFirst && !draft.length) draft.push(newTarget());
  errors = {};
  render();
  dialog.showModal();
}
