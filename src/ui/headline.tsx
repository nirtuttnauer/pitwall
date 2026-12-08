// The stat tile the Insights headline is made of: built like the machine page's live readings
// (icon and name, then the value, then one quiet line), so the two screens read as one product.

import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function StatCard({
  icon,
  title,
  value,
  note,
  tone,
}: {
  icon?: ReactNode;
  title: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  tone?: string;
}) {
  return (
    <Card className="min-w-0 gap-2 px-4 py-4">
      <div className="flex items-start gap-2 text-xs text-muted-foreground [&_svg]:mt-px [&_svg]:size-3.5 [&_svg]:shrink-0">
        {icon}
        {/* A long title wraps to a second line on a small tile instead of losing its end. */}
        <span className="line-clamp-2">{title}</span>
      </div>
      <div className={cn("text-2xl font-semibold tracking-tight tabular-nums", tone)}>{value}</div>
      {note && <div className="line-clamp-2 text-xs text-muted-foreground">{note}</div>}
    </Card>
  );
}
