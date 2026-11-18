import { Check, Minus } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ROLE_LABEL } from "@/components/app/nav";
import { Badge, Card, CardHeader, PageHeader, Skeleton } from "@/components/ui/display";
import {
  canCreateProject,
  canDeleteProject,
  canDeleteTask,
  canDeleteWorkspace,
  canInviteMembers,
  canUpdateTask,
  canUpdateWorkspace,
  type Actor,
} from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";

export const metadata: Metadata = { title: "Dashboard · WorkPilot" };

function accessList(actor: Actor) {
  return [
    { label: "View projects, tasks and comments", allowed: true },
    { label: "Create tasks and comment", allowed: true },
    {
      label: canUpdateTask(actor, { assigneeId: null, reporterId: null })
        ? "Edit and assign any task"
        : "Edit tasks assigned to or reported by you",
      allowed: true,
    },
    { label: "Create and edit projects", allowed: canCreateProject(actor) },
    {
      label: "Delete projects and tasks",
      allowed: canDeleteProject(actor) && canDeleteTask(actor),
    },
    { label: "Invite and manage members", allowed: canInviteMembers(actor) },
    { label: "Edit workspace settings", allowed: canUpdateWorkspace(actor) },
    { label: "Delete the workspace", allowed: canDeleteWorkspace(actor) },
  ];
}

async function DashboardContent() {
  // Memoized: the app layout already resolved this for the request.
  const { actor, workspace } = await requireActiveWorkspace();
  const role = ROLE_LABEL[actor.role];

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow={<Badge tone="accent">{role}</Badge>}
        title={workspace.name}
        description="Your workspace overview. Projects and tasks arrive in the next stages."
      />

      <Card className="max-w-lg">
        <CardHeader
          title={`Your access as ${role.toLowerCase()}`}
          description="What your role lets you do in this workspace."
        />
        <ul className="divide-y divide-line">
          {accessList(actor).map((item) => (
            <li key={item.label} className="flex items-center gap-3 px-5 py-3 text-sm">
              <span
                aria-hidden
                className={
                  item.allowed
                    ? "inline-flex size-5 items-center justify-center rounded-full bg-success-soft text-success"
                    : "inline-flex size-5 items-center justify-center rounded-full bg-surface-2 text-subtle"
                }
              >
                {item.allowed ? <Check className="size-3" /> : <Minus className="size-3" />}
              </span>
              <span className={item.allowed ? "text-fg" : "text-subtle"}>
                <span className="sr-only">{item.allowed ? "Allowed: " : "Not allowed: "}</span>
                {item.label}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-72 max-w-lg" />
        </div>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}
