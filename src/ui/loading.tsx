// What each screen shows before the first answer from the server: its own shape in grey, so
// nothing jumps when the numbers arrive. The screens' grids are repeated here on purpose.

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Section } from "./bits";

const Bar = ({ className }: { className: string }) => <Skeleton className={className} />;

/** A section heading, while the screen does not know its counts yet. */
const Heading = ({ w = "w-24" }: { w?: string }) => <Bar className={`h-4 ${w}`} />;

export function NowLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading the runners" className="grid gap-7">
      <section className="grid gap-3">
        <Heading w="w-20" />
        <div className="flex items-center gap-3">
          <Bar className="size-4 rounded-md" />
          <Bar className="h-4 w-28" />
          <Bar className="ml-auto h-3 w-40" />
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-4">
          {[0, 1].map((i) => (
            <Card key={i} className="h-[216px] gap-3 px-5 py-4">
              <Bar className="h-3 w-24" />
              <Bar className="h-6 w-3/5" />
              <Bar className="mt-2 h-1.5 w-full" />
              <div className="mt-auto grid grid-cols-3 gap-4">
                <Bar className="h-8" />
                <Bar className="h-8" />
                <Bar className="h-8" />
              </div>
            </Card>
          ))}
        </div>
      </section>
      <section className="grid gap-3">
        <Heading w="w-16" />
        <Card>
          <CardContent className="grid gap-4">
            <Bar className="h-4 w-3/4" />
            {[0, 1, 2].map((i) => (
              <div key={i} className="grid grid-cols-[3rem_minmax(0,1fr)] items-center">
                <Bar className="h-3 w-8" />
                <Bar className="h-6 rounded-md" />
              </div>
            ))}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

/** Pull request rows, as the list draws them. */
export function RowsLoading({ rows = 6 }: { rows?: number }) {
  return (
    <ul aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="border-t px-4 py-4 first:border-t-0">
          <Bar className="h-4 w-2/3" />
          <Bar className="mt-2 h-3 w-1/3" />
        </li>
      ))}
    </ul>
  );
}

export function PrsLoading() {
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Bar className="h-8 w-64 rounded-md" />
        <Bar className="ml-auto h-8 w-72 rounded-md" />
      </div>
      <Card className="gap-0 overflow-hidden py-0">
        <RowsLoading />
      </Card>
    </div>
  );
}

export function MachineLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading machine health" className="grid gap-6">
      <Card className="gap-3 px-6 py-5">
        <Bar className="h-5 w-40" />
        <Bar className="h-3 w-72" />
      </Card>
      <div className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-3 @5xl/main:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Card key={i} className="gap-2 px-4 py-4">
            <Bar className="h-3 w-16" />
            <Bar className="h-6 w-20" />
            <Bar className="h-1.5 w-full" />
          </Card>
        ))}
      </div>
      <Bar className="h-72 w-full rounded-xl" />
    </div>
  );
}

/** Insights' stat cards and first sections, on the screen's own grid. */
export function InsightsLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading insights" className="grid gap-7">
      <div className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Card key={i} className="gap-2 py-5">
            <CardHeader>
              <Bar className="h-4 w-28" />
              <Bar className="h-8 w-20" />
            </CardHeader>
          </Card>
        ))}
      </div>
      {["Fix first", "Day by day"].map((title) => (
        <Section key={title} title={title}>
          <Card>
            <CardContent>
              <Bar className="h-36 w-full" />
            </CardContent>
          </Card>
        </Section>
      ))}
    </div>
  );
}

/** The queue pane before the first answer: a few waiting pushes. */
export function QueueLoading() {
  return (
    <ul aria-busy="true" aria-label="Loading the queue" className="grid gap-3 px-5 py-4">
      {[0, 1, 2].map((i) => (
        <li key={i} className="grid gap-1.5">
          <Bar className="h-3.5 w-3/4" />
          <Bar className="h-3 w-1/2" />
        </li>
      ))}
    </ul>
  );
}
