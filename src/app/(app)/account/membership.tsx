"use client";

import { ArrowDownToLine, LogOut } from "lucide-react";
import Link from "next/link";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";

import { leaveWorkspaceAction, stepDownAction } from "../people/actions";

/** Non-owners: leave the workspace, confirmed by typing its name. */
export function LeaveWorkspace({ workspaceName }: { workspaceName: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(leaveWorkspaceAction, undefined);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        You&apos;ll lose access to {workspaceName} right away. Your comments and history stay, and tasks assigned to you
        keep you as assignee until someone reassigns them. To come back, you&apos;d need a new invitation.
      </p>
      <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setOpen(true)}>
        <LogOut aria-hidden />
        Leave workspace
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Leave ${workspaceName}?`}
        description="You'll be signed in without a workspace until someone invites you again."
        footer={
          <form action={action} id="leave-workspace" className="contents">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={pending}>
              {pending ? "Leaving…" : "Leave workspace"}
            </Button>
          </form>
        }
      >
        <div className="space-y-3">
          <Field id="confirmName" label={`Type ${workspaceName} to confirm`}>
            <Input
              id="confirmName"
              name="confirmName"
              form="leave-workspace"
              autoComplete="off"
              defaultValue={state?.values?.confirmName ?? ""}
              key={state?.values?.confirmName ?? "empty"}
            />
          </Field>
          <ActionMessage state={state} />
        </div>
      </Dialog>
    </div>
  );
}

/** Owners step down to admin (when another owner exists), confirmed in a dialog. */
function StepDown() {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(stepDownAction, undefined);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <ArrowDownToLine aria-hidden />
        Step down to admin
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Step down to admin?"
        description="You'll keep admin rights (people, projects, settings) but can no longer delete the workspace or manage owners. Only an owner can make you an owner again."
        footer={
          <form action={action} className="contents">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={pending}>
              {pending ? "Stepping down…" : "Step down"}
            </Button>
          </form>
        }
      >
        <ActionMessage state={state} />
      </Dialog>
    </>
  );
}

/** Owners can't leave while they're an owner; explain the handover and offer step-down. */
export function OwnershipHandover({
  otherOwners,
  canStepDown,
}: {
  otherOwners: { userId: string; name: string }[];
  canStepDown: boolean;
}) {
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">
        You&apos;re an owner, so you can&apos;t leave yet: every workspace keeps at least one active owner.
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-fg">
        <li>
          Open{" "}
          <Link href="/people" className="font-medium underline underline-offset-2">
            People
          </Link>
          , choose the person who will take over, and change their role to Owner.
        </li>
        <li>Come back here and step down to admin.</li>
        <li>You can then stay as an admin, or leave from this page.</li>
      </ol>
      {otherOwners.length > 0 ? (
        <p className="text-muted">
          Other owners now:{" "}
          {otherOwners.map((o, i) => (
            <span key={o.userId}>
              {i > 0 && ", "}
              <Link href={`/people/${o.userId}`} className="font-medium text-fg underline underline-offset-2">
                {o.name}
              </Link>
            </span>
          ))}
          .
        </p>
      ) : (
        <p className="text-muted">You&apos;re the only owner right now, so stepping down isn&apos;t available yet.</p>
      )}
      {canStepDown && <StepDown />}
    </div>
  );
}
