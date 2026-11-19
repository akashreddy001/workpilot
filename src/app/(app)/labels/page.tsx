import { ArrowLeft, Tags } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { LabelChip } from "@/components/app/label-chip";
import { Card, CardHeader, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canManageLabels } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listLabels } from "@/lib/labels/data";
import { LABELS_PER_WORKSPACE } from "@/lib/labels/logic";

import { CreateLabelForm, LabelRowControls } from "./label-manager";

export const metadata: Metadata = { title: "Labels · WorkPilot" };

async function Labels() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  const labels = await withRls(user, (tx) => listLabels(tx, workspace.id));
  const manage = canManageLabels(actor);

  return (
    <div className="space-y-6">
      <Link href="/tasks" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> Tasks
      </Link>
      <PageHeader
        title="Labels"
        description={
          manage
            ? "Labels sort tasks across projects, such as Bug, Design or Client. Anyone working on a task can add them; managers keep this list tidy."
            : "Labels sort tasks across projects. Managers, admins and owners keep this list."
        }
      />

      <Card className="max-w-2xl">
        <CardHeader
          title={`${labels.length} ${labels.length === 1 ? "label" : "labels"}`}
          description={manage ? `Up to ${LABELS_PER_WORKSPACE}. Renaming or recolouring updates every task.` : undefined}
        />
        {manage && (
          <div className="border-b border-line p-5">
            <CreateLabelForm />
          </div>
        )}
        {labels.length === 0 ? (
          <EmptyState
            icon={Tags}
            title="No labels yet"
            description={manage ? "Create the first one above." : "Ask a manager to create some."}
            className="py-10"
          />
        ) : (
          <ul className="divide-y divide-line">
            {labels.map((l) => (
              <li key={l.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <LabelChip label={l} className="max-w-full text-xs" />
                  <p className="mt-1 text-xs text-muted">
                    {l.tasks === 0 ? (
                      "Not used yet"
                    ) : (
                      <Link href={`/tasks?view=all&status=all&label=${l.id}`} className="hover:underline">
                        Used on {l.tasks} {l.tasks === 1 ? "task" : "tasks"}
                      </Link>
                    )}
                  </p>
                </div>
                {manage && <LabelRowControls label={l} />}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export default function LabelsPage() {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-8 w-40" /><Skeleton className="h-64 max-w-2xl rounded-xl" /></div>}>
      <Labels />
    </Suspense>
  );
}
