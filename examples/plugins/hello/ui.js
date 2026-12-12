// The page side of the hello plugin: plain DOM in the "now" slot, refreshed with the dashboard.
window.pitwall.slot("now", (el, ctx) => {
  const card = document.createElement("div");
  card.className = "rounded-xl border bg-card p-4 text-sm";
  el.append(card);
  const draw = async () => {
    const res = await ctx.api("summary");
    const { running, queued } = await res.json();
    card.textContent = `Hello from a plugin: ${running} running, ${queued} queued.`;
  };
  draw();
  const timer = setInterval(draw, 5000);
  return () => clearInterval(timer);
});

// And a page of its own, with a place in the sidebar under "Hello plugin".
const page = window.pitwall.page(
  {
    id: "hello",
    title: "Hello",
    group: "Hello plugin",
    icon: "M7 11V6a2 2 0 0 1 4 0v5m0-1V4a2 2 0 0 1 4 0v6m0 0V6a2 2 0 0 1 4 0v8a7 7 0 0 1-14 0v-3a2 2 0 0 1 4 0",
  },
  (el, ctx) => {
    const card = document.createElement("div");
    card.className = "rounded-xl border bg-card p-4 text-sm";
    const back = document.createElement("button");
    back.textContent = "Back to Now";
    back.onclick = () => ctx.go("now");
    card.append("A whole page from a plugin. ", back);
    el.append(card);
  },
);
page.badge("new");
