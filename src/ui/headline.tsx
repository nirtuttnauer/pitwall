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
      <div className="flex items-center gap-2 text-xs text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">
        {icon}
        <span className="truncate">{title}</span>
      </div>
      <div className={cn("text-2xl font-semibold tracking-tight tabular-nums", tone)}>{value}</div>
      {note && <div className="line-clamp-2 text-xs text-muted-foreground">{note}</div>}
    </Card>
  );
}
