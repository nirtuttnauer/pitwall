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
