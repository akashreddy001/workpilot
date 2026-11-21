"use client";

import { KeyRound, X } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { Select } from "@/components/ui/field";

import { grantProjectAccessAction, revokeProjectAccessAction, type AccessState } from "../actions";

/**
 * Cross-department access (phase 3): owners and admins give a manager from
 * another department this one project, or take it back. The database checks
 * the same rules and records each change in the history.
 */
export function ProjectAccess({
  projectId,
  grants,
  managers,
}: {
  projectId: string;
  grants: { userId: string; name: string; departmentName: string | null }[];
  /** Managers who don't see this project yet (other departments, not granted). */
  managers: { userId: string; name: string; departmentName: string | null }[];
}) {
  // Show the outcome of whichever action ran last (each keeps its own state).
  const [last, setLast] = useState<"grant" | "revoke" | null>(null);
  const [grantState, grant, granting] = useActionState(async (prev: AccessState, fd: FormData) => {
    setLast("grant");
    return grantProjectAccessAction(prev, fd);
  }, undefined);
  const [revokeState, revoke, revoking] = useActionState(async (prev: AccessState, fd: FormData) => {
    setLast("revoke");
    return revokeProjectAccessAction(prev, fd);
  }, undefined);
  return (
    <div className="space-y-4">
      {grants.length === 0 ? (
        <p className="text-sm text-muted">No managers from other departments have access.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Managers with access">
          {grants.map((g) => (
            <li key={g.userId} className="flex items-center gap-3 px-3 py-2">
              <KeyRound className="size-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm text-fg">
                {g.name}
                {g.departmentName && <span className="text-muted"> · {g.departmentName}</span>}
              </span>
              <form action={revoke}>
                <input type="hidden" name="projectId" value={projectId} />
                <input type="hidden" name="userId" value={g.userId} />
                <Button type="submit" variant="ghost" size="sm" disabled={revoking} aria-label={`Remove ${g.name}'s access`}>
                  <X aria-hidden /> Remove
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {managers.length > 0 ? (
        <form action={grant} className="flex gap-2">
          <input type="hidden" name="projectId" value={projectId} />
          <label htmlFor="access-manager" className="sr-only">Manager</label>
          <Select id="access-manager" name="userId" defaultValue="">
            <option value="" disabled>Choose a manager…</option>
            {managers.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
                {m.departmentName ? ` (${m.departmentName})` : " (no department)"}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="secondary" disabled={granting}>Give access</Button>
        </form>
      ) : (
        <p className="text-xs text-muted">Every manager can already see this project.</p>
      )}
      <ActionMessage state={last === "grant" ? grantState : last === "revoke" ? revokeState : undefined} />
    </div>
  );
}
