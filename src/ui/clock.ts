// Time on screen: the ticking clock the screens share, and when data counts as stale.

import { useEffect, useRef, useState } from "react";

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

/** Data this old is no longer a fair picture of the cluster. */
export const STALE_MS = 2 * 60_000;
export const isStale = (checkedAt: number | undefined, now: number) => !!checkedAt && now - checkedAt > STALE_MS;
