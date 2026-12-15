import { Building2 } from "lucide-react";
import type { Metadata } from "next";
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
    <div className="ui-page ui-narrow">
      <PageHeader
        title="Departments"
        back={{ href: "/people", label: "Team" }}
        description={manage ? "Group people by team. Assign departments from each person's profile." : "How people are grouped in this workspace."}
      />

      <Card>
        <CardHeader
          title={`${depts.length} ${depts.length === 1 ? "department" : "departments"}`}
          description={manage ? "Renaming updates everyone's profile. Deleting keeps the people." : undefined}
        />
        {manage && (
          <div className="px-5 pb-5 pt-3 sm:px-6">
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
          <ul className="divide-y divide-line border-t border-line">
            {depts.map((d) =>
              manage ? (
                <li key={d.id}><DepartmentRowControls dept={d} /></li>
              ) : (
                <li key={d.id} className="px-5 py-3 sm:px-6">
                  <p className="text-[15px] font-medium text-fg">{d.name}</p>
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
    <Suspense fallback={<div className="ui-page ui-narrow"><Skeleton className="h-8 w-48" /><Skeleton className="h-72 rounded-[18px]" /></div>}>
      <Departments />
    </Suspense>
  );
}
