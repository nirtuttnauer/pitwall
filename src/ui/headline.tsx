// The stat card the Insights headline is made of.

import type { ReactNode } from "react";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function StatCard({
  title,
  value,
  note,
  tone,
}: {
  title: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  tone?: string;
}) {
  return (
    <Card className="gap-2 py-5">
      <CardHeader className="gap-1.5">
        <CardDescription>{title}</CardDescription>
        <CardTitle className={cn("text-3xl font-semibold tracking-tight tabular-nums", tone)}>{value}</CardTitle>
      </CardHeader>
      {note && <CardFooter className="line-clamp-2 block text-xs text-muted-foreground">{note}</CardFooter>}
    </Card>
  );
}
