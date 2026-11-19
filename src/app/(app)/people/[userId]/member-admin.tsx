"use client";

import { Ban, RotateCcw, UserMinus } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/display";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/field";

import {
  changeRoleAction,
  removeMemberAction,
  setStatusAction,
  updateProfileAction,
} from "../actions";

type Role = "owner" | "admin" | "manager" | "member";
const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", manager: "Manager", member: "Employee" };

export type MemberAdminProps = {
  member: {
    userId: string;
    name: string;
    role: Role;
    status: "active" | "suspended";
    jobTitle: string | null;
    departmentId: string | null;
  };
  departments: { id: string; name: string }[];
  can: { editProfile: boolean; changeRole: boolean; setStatus: boolean; remove: boolean };
  assignableRoles: Role[];
  /** Why role controls are unavailable, when they are (shown as a hint). */
  roleHint?: string;
};

function ProfileForm({ member, departments }: Pick<MemberAdminProps, "member" | "departments">) {
  const [state, action, pending] = useActionState(updateProfileAction, undefined);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="userId" value={member.userId} />
      <Field id="jobTitle" label="Job title">
        <Input id="jobTitle" name="jobTitle" defaultValue={member.jobTitle ?? ""} maxLength={120} placeholder="e.g. Senior Designer" />
      </Field>
      <Field id="departmentId" label="Department" hint={departments.length === 0 ? "No departments yet. Create one under People → Manage departments." : undefined}>
        <Select id="departmentId" name="departmentId" defaultValue={member.departmentId ?? ""} hasHint={departments.length === 0}>
          <option value="">No department</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </Select>
      </Field>
      <ActionMessage state={state} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Saving…" : "Save profile"}
      </Button>
    </form>
  );
}

function RoleForm({ member, assignableRoles }: Pick<MemberAdminProps, "member" | "assignableRoles">) {
  const [state, action, pending] = useActionState(changeRoleAction, undefined);
  // Current role first, then the roles this admin may change it to.
  const options = [member.role, ...assignableRoles.filter((r) => r !== member.role)];
  const [chosen, setChosen] = useState<Role>(member.role);
  const grantingOwner = chosen === "owner" && member.role !== "owner";
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="userId" value={member.userId} />
      <Field id="role" label="Role">
        <Select id="role" name="role" value={chosen} onChange={(e) => setChosen(e.target.value as Role)}>
          {options.map((r) => (
            <option key={r} value={r}>{ROLE_LABEL[r]}</option>
          ))}
        </Select>
      </Field>
      {grantingOwner && (
        <div className="rounded-md border border-warning/40 bg-warning-soft p-3 text-sm text-fg">
          <p>
            Owners have full control, including deleting the workspace and changing other owners, you included.
            Use this to hand over ownership or to share it with someone you trust.
          </p>
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" name="confirmOwner" value="yes" required className="mt-0.5" />
            <span>I understand. Make {member.name} an owner.</span>
          </label>
        </div>
      )}
      <ActionMessage state={state} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Updating…" : "Update role"}
      </Button>
    </form>
  );
}

function StatusControl({ member }: Pick<MemberAdminProps, "member">) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(async (prev: Parameters<typeof setStatusAction>[0], fd: FormData) => {
    const r = await setStatusAction(prev, fd);
    if (r?.ok) setOpen(false);
    return r;
  }, undefined);
  const suspending = member.status === "active";
  return (
    <>
      <ActionMessage state={state} className="mb-3" />
      <Button variant={suspending ? "secondary" : "primary"} onClick={() => setOpen(true)}>
        {suspending ? <Ban aria-hidden /> : <RotateCcw aria-hidden />}
        {suspending ? "Suspend access" : "Reactivate access"}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={suspending ? `Suspend ${member.name}?` : `Reactivate ${member.name}?`}
        description={
          suspending
            ? "They'll immediately lose access to this workspace. Their tasks, comments and history are kept, and you can reactivate them later."
            : "They'll regain access to this workspace with their current role."
        }
        footer={
          <form action={action} className="contents">
            <input type="hidden" name="userId" value={member.userId} />
            <input type="hidden" name="status" value={suspending ? "suspended" : "active"} />
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant={suspending ? "danger" : "primary"} disabled={pending}>
              {pending ? "Saving…" : suspending ? "Suspend" : "Reactivate"}
            </Button>
          </form>
        }
      />
    </>
  );
}

function RemoveControl({ member }: Pick<MemberAdminProps, "member">) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(removeMemberAction, undefined);
  return (
    <>
      <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setOpen(true)}>
        <UserMinus aria-hidden />
        Remove from workspace
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Remove ${member.name}?`}
        description="They'll lose access right away and disappear from the directory. Their comments and history stay, and tasks still assigned to them keep them as assignee until you reassign them. To give them access again, you'd invite them back."
        footer={
          <form action={action} className="contents">
            <input type="hidden" name="userId" value={member.userId} />
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={pending}>
              {pending ? "Removing…" : "Remove"}
            </Button>
          </form>
        }
      >
        <ActionMessage state={state} />
      </Dialog>
    </>
  );
}

export function MemberAdmin({ member, departments, can, assignableRoles, roleHint }: MemberAdminProps) {
  return (
    <div className="space-y-6">
      {can.editProfile && (
        <Card>
          <CardHeader title="Profile" description="Job title and department, visible to the whole workspace." />
          <div className="p-5">
            {/* Keyed on the saved values: React resets forms after submit using the
                OLD defaults, so the form must remount when the saved data changes. */}
            <ProfileForm
              key={`${member.jobTitle ?? ""}|${member.departmentId ?? ""}`}
              member={member}
              departments={departments}
            />
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Access" description="Role and workspace access." />
        <div className="space-y-5 p-5">
          {can.changeRole ? (
            <RoleForm key={member.role} member={member} assignableRoles={assignableRoles} />
          ) : (
            roleHint && <p className="text-sm text-muted">{roleHint}</p>
          )}
          {(can.setStatus || can.remove) && (
            <div className="flex flex-wrap items-start gap-2 border-t border-line pt-5">
              {can.setStatus && <StatusControl member={member} />}
              {can.remove && <RemoveControl member={member} />}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
