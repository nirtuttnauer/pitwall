// Chart pieces shared by the screens, kept out of bits.tsx so the panel's bundle stays
// free of the chart library.

import { ReferenceLine } from "recharts";

/**
 * A dashed line across a graph at a limit worth watching (a temperature, a share per core),
 * with its name at the top left. Nothing when there is no limit.
 */
export function LimitLine({ limit }: { limit?: { y: number; label: string } | null }) {
  if (!limit) return null;
  return (
    <ReferenceLine
      y={limit.y}
      stroke="var(--fail)"
      strokeDasharray="4 4"
      strokeOpacity={0.55}
      label={{ value: limit.label, position: "insideTopLeft", fontSize: 10, fill: "var(--muted-foreground)" }}
    />
  );
}
