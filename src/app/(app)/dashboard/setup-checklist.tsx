import { CircleCheck, Circle } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/display";
import type { SetupStep } from "@/lib/dashboard/logic";

import { dismissSetupAction } from "./actions";

/** Getting-started steps for owners and admins of a new workspace. */
export function SetupChecklist({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <Card>
      <CardHeader
        title="Get your workspace ready"
        description={`${done} of ${steps.length} done. Each step ticks itself off when it's done.`}
      />
      <ol className="divide-y divide-line">
        {steps.map((s) => (
          <li key={s.key} className="flex items-start gap-3 px-5 py-3">
            {s.done ? (
              <CircleCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
            ) : (
              <Circle className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              {s.done ? (
                <p className="text-sm font-medium text-muted line-through">
                  {s.label}
                  <span className="sr-only"> (done)</span>
                </p>
              ) : (
                <Link href={s.href} className="text-sm font-medium text-fg underline-offset-2 hover:underline">
                  {s.label}
                </Link>
              )}
              {!s.done && <p className="mt-0.5 text-sm text-muted">{s.hint}</p>}
            </div>
          </li>
        ))}
      </ol>
      <form action={dismissSetupAction} className="border-t border-line px-5 py-3">
        <Button type="submit" variant="ghost">
          Hide this checklist
        </Button>
      </form>
    </Card>
  );
}
