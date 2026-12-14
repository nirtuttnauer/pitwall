// Time on screen: the ticking clock the screens share, and when data counts as stale.

import { type ReactNode, useEffect, useRef, useState } from "react";

/** The data source's time, refreshed every second so clocks and estimates tick. */
export function useNow(skew: number) {
  const skewRef = useRef(skew);
  skewRef.current = skew;
  const [now, setNow] = useState(() => Date.now() + skew);
  useEffect(() => {
    const tick = () => setNow(Date.now() + skewRef.current);
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A coarser clock quantized to `stepMs` so screens without 1s stopwatches don't re-render every second. */
export function useCoarseNow(skew: number, stepMs = 10_000) {
  const skewRef = useRef(skew);
  skewRef.current = skew;
  const [now, setNow] = useState(() => Math.floor((Date.now() + skew) / stepMs) * stepMs);
  useEffect(() => {
    const timer = setInterval(() => {
      const next = Math.floor((Date.now() + skewRef.current) / stepMs) * stepMs;
      setNow((prev) => (prev === next ? prev : next));
    }, 1000);
    return () => clearInterval(timer);
  }, [stepMs]);
  return now;
}

/** Subscribes a single subtree to the 1s ticking clock without re-rendering its parents. */
export function LiveClock({ skew, children }: { skew: number; children: (now: number) => ReactNode }) {
  return children(useNow(skew));
}

/** Data this old is no longer a fair picture of the cluster. */
export const STALE_MS = 2 * 60_000;
export const isStale = (checkedAt: number | undefined, now: number) => !!checkedAt && now - checkedAt > STALE_MS;
