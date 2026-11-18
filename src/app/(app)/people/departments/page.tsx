import { ArrowLeft, Building2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Card, CardHeader, EmptyState, PageHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { canManageDepartments } from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listDepartments } from "@/lib/people/queries";

import { CreateDepartmentForm, DepartmentRowControls } from "./department-manager";

export const metadata: Metadata = { title: "Departments · WorkPilot" };

async function Departments() {
  const { user, actor, workspace } = await requireActiveWorkspace();
  const depts = await withRls(user, (tx) => listDepartments(tx, workspace.id));
  const manage = canManageDepartments(actor);

  return (
    <div className="space-y-6">
      <Link href="/people" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> People
      </Link>
      <PageHeader
        title="Departments"
        description={manage ? "Group people by team. Assign departments from each person's profile." : "How people are grouped in this workspace."}
      />

      <Card className="max-w-2xl">
        <CardHeader
          title={`${depts.length} ${depts.length === 1 ? "department" : "departments"}`}
          description={manage ? "Renaming updates everyone's profile. Deleting keeps the people." : undefined}
        />
        {manage && (
          <div className="border-b border-line p-5">
            <CreateDepartmentForm />
          </div>
        )}
        {depts.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="No departments yet"
            description={manage ? "Add your first department above." : "Admins can create departments."}
          />
        ) : (
          <ul className="divide-y divide-line">
            {depts.map((d) =>
              manage ? (
                <li key={d.id}><DepartmentRowControls dept={d} /></li>
              ) : (
                <li key={d.id} className="px-5 py-3">
                  <p className="text-sm font-medium text-fg">{d.name}</p>
                  <p className="text-xs text-muted">{d.memberCount} active {d.memberCount === 1 ? "member" : "members"}</p>
                </li>
              ),
            )}
          </ul>
        )}
      </Card>
    </div>
  );
}

export default function DepartmentsPage() {
  return (
    <Suspense fallback={<div className="space-y-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-72 max-w-2xl rounded-xl" /></div>}>
      <Departments />
    </Suspense>
  );
}
