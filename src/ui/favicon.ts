// The browser version's stand-in for the Dock badge: the tab's icon with the queue length
// on it. The icon the page shipped with is kept in data-base, for notifications and resets.

const SIZE = 64;
let base: HTMLImageElement | null = null;
let shown = -1;

function link(): HTMLLinkElement | null {
  const el = document.querySelector<HTMLLinkElement>("link[rel=icon]");
  if (el && !el.dataset.base) el.dataset.base = el.href;
  return el;
}

function loadBase(src: string): Promise<HTMLImageElement> {
  if (base) return Promise.resolve(base);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      base = img;
      resolve(img);
    };
    img.onerror = reject;
    img.src = src;
  });
}

/** Show `count` on the tab's icon, or the plain icon for 0. */
export async function setFaviconBadge(count: number) {
  const el = link();
  if (!el?.dataset.base || count === shown) return;
  shown = count;
  if (!count) {
    el.href = el.dataset.base;
    return;
  }
  try {
    const img = await loadBase(el.dataset.base);
    if (count !== shown) return; // a newer count arrived while the icon loaded
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.drawImage(img, 0, 0, SIZE, SIZE);
    const text = count > 99 ? "99+" : String(count);
    const r = 17;
    const w = Math.max(r * 2, g.measureText(text).width + 16);
    const x = SIZE - w,
      y = SIZE - r * 2;
    // Pitwall's amber, with a ring so it reads on light and dark tab strips alike.
    g.fillStyle = "#d08a12";
    g.strokeStyle = "#fff";
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(x + 1.5, y + 1.5, w - 3, r * 2 - 3, r);
    g.fill();
    g.stroke();
    g.fillStyle = "#fff";
    g.font = `bold ${text.length > 2 ? 20 : 26}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, x + w / 2, y + r + 1);
    el.href = canvas.toDataURL("image/png");
  } catch {
    /* the icon couldn't be drawn; the title still carries the count */
  }
}

// Mark the shipped icon at start, before anything swaps it.
link();
